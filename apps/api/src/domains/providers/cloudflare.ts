import {
  finishPlan,
  planHost,
  ProviderError,
  redact,
  type ApplyOpResult,
  type CurrentRecord,
  type DnsPlan,
  type DnsProviderAdapter,
  type HttpTransport,
  type ManagedType,
  type PlanOp,
  type RoleHost,
  type TestResult,
} from './types';

/** The only host this adapter ever talks to. */
export const CLOUDFLARE_HOST = 'api.cloudflare.com';
const API = `https://${CLOUDFLARE_HOST}/client/v4`;

interface CfEnvelope<T> {
  success?: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: T;
}
interface CfZone {
  id: string;
  name: string;
  status?: string;
}
interface CfRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied?: boolean;
  ttl?: number;
}

/**
 * Cloudflare API v4 adapter. Scope: A and AAAA records of the product's role hostnames in one
 * zone. Records are looked up by exact name AND type, so MX, TXT, NS, CNAME, the apex and every
 * other name are never requested, returned, created, changed or deleted. Every write carries
 * `proxied: false`.
 */
export class CloudflareAdapter implements DnsProviderAdapter {
  readonly kind = 'cloudflare' as const;
  private zoneId: string | null = null;

  constructor(
    private readonly token: string,
    private readonly http: HttpTransport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
    let res;
    try {
      res = await this.http({
        method,
        url: `${API}${path}`,
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new ProviderError('provider_error', redact(`Cloudflare is not reachable: ${(err as Error).message}`, this.token));
    }
    let env: CfEnvelope<T> | null = null;
    try {
      env = JSON.parse(res.body) as CfEnvelope<T>;
    } catch {
      env = null;
    }
    if (res.status < 200 || res.status >= 300 || !env || env.success !== true) {
      const detail = env?.errors?.map((e) => e.message).filter(Boolean).join('; ') || (res.status >= 300 && res.status < 400 ? 'unexpected redirect (not followed)' : 'no details');
      const hint = res.status === 401 || res.status === 403 ? ' (check the token and that it has Zone > DNS > Edit on this zone)' : '';
      throw new ProviderError('provider_error', redact(`Cloudflare answered HTTP ${res.status}: ${detail.slice(0, 300)}${hint}`, this.token));
    }
    return env.result as T;
  }

  private async zone(name: string): Promise<CfZone> {
    const found = await this.call<CfZone[]>('GET', `/zones?name=${encodeURIComponent(name)}&per_page=5`);
    const z = (found ?? []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!z) throw new ProviderError('provider_error', `zone ${name} was not found with this token (the token must be allowed to see exactly that zone)`);
    this.zoneId = z.id;
    return z;
  }

  async test(zone: string): Promise<TestResult> {
    const details: Record<string, string | number | boolean> = {};
    try {
      try {
        const v = await this.call<{ status?: string }>('GET', '/user/tokens/verify');
        details.tokenStatus = v?.status ?? 'unknown';
      } catch {
        // Account-owned tokens use another verify endpoint; the zone lookup below is the real test.
        details.tokenStatus = 'not verifiable here';
      }
      const z = await this.zone(zone);
      details.zoneStatus = z.status ?? 'unknown';
      return { ok: true, message: `Token works and zone ${zone} is reachable`, zone, details };
    } catch (err) {
      return { ok: false, message: (err as Error).message, zone, details };
    }
  }

  async list(zone: string, hosts: readonly RoleHost[]): Promise<Map<string, CurrentRecord[]>> {
    const zoneId = this.zoneId ?? (await this.zone(zone)).id;
    const out = new Map<string, CurrentRecord[]>();
    for (const h of hosts) {
      const recs: CurrentRecord[] = [];
      for (const type of ['A', 'AAAA'] as const) {
        const rows = await this.call<CfRecord[]>('GET', `/zones/${zoneId}/dns_records?name=${encodeURIComponent(h.fqdn)}&type=${type}&per_page=100`);
        for (const r of rows ?? []) {
          // Defence in depth: whatever the API returns, keep only the exact name and type asked for.
          if (r.type !== type || r.name.toLowerCase() !== h.fqdn.toLowerCase()) continue;
          recs.push({ id: r.id, type, content: r.content, ttl: r.ttl, proxied: r.proxied === true });
        }
      }
      out.set(h.fqdn, recs);
    }
    return out;
  }

  async plan(zone: string, hosts: readonly RoleHost[], ipv4: string): Promise<DnsPlan> {
    const current = await this.list(zone, hosts);
    return finishPlan('cloudflare', zone, ipv4, hosts.map((h) => planHost(h, zone, current.get(h.fqdn) ?? [], ipv4, 'perRecord')), this.now());
  }

  async apply(plan: DnsPlan, opts: { dryRun: boolean }): Promise<ApplyOpResult[]> {
    const ops = plan.hosts.flatMap((h) => h.ops);
    const results: ApplyOpResult[] = [];
    if (opts.dryRun) return ops.map((op) => ({ op, ok: true }));
    const zoneId = this.zoneId ?? (await this.zone(plan.zone)).id;
    for (const op of ops) {
      try {
        await this.write(zoneId, plan.zone, op);
        results.push({ op, ok: true });
      } catch (err) {
        results.push({ op, ok: false, error: (err as Error).message });
        break;
      }
    }
    return results;
  }

  private async write(zoneId: string, zone: string, op: PlanOp): Promise<void> {
    if ((op.type as ManagedType) !== 'A' && op.type !== 'AAAA') throw new ProviderError('invalid_config', 'only A and AAAA records can be written');
    if (!op.fqdn.endsWith(`.${zone}`)) throw new ProviderError('invalid_config', 'record is outside the zone');
    if (op.op === 'create') {
      await this.call('POST', `/zones/${zoneId}/dns_records`, { type: op.type, name: op.fqdn, content: op.to, ttl: op.ttl, proxied: false });
    } else {
      if (!op.recordId || !/^[a-f0-9]{32}$/i.test(op.recordId)) throw new ProviderError('invalid_config', 'record id missing or malformed');
      await this.call('PATCH', `/zones/${zoneId}/dns_records/${op.recordId}`, { content: op.to, ttl: op.ttl, proxied: false });
    }
  }
}
