import {
  DEFAULT_TTL,
  finishPlan,
  planHost,
  ProviderError,
  redact,
  type ApplyOpResult,
  type CurrentRecord,
  type DnsPlan,
  type DnsProviderAdapter,
  type HttpTransport,
  type PlanOp,
  type RoleHost,
  type TestResult,
} from './types';

interface PdnsRrset {
  name: string;
  type: string;
  ttl?: number;
  records?: Array<{ content: string; disabled?: boolean }>;
}

const dot = (n: string) => (n.endsWith('.') ? n : `${n}.`);

/**
 * PowerDNS Authoritative HTTP API adapter (`/api/v1/servers/{server}/zones/{zone}`). It asks for
 * one name and type at a time (rrset_name / rrset_type), drops anything else it might get back
 * from an older server, and writes only `REPLACE` of the A rrset of a role hostname.
 */
export class PowerDnsAdapter implements DnsProviderAdapter {
  readonly kind = 'powerdns' as const;

  constructor(
    /** Validated origin, e.g. https://pdns.example.net:8081 (see url-policy.ts). */
    private readonly origin: string,
    private readonly serverId: string,
    private readonly apiKey: string,
    private readonly http: HttpTransport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private zoneUrl(zone: string, query = ''): string {
    return `${this.origin}/api/v1/servers/${encodeURIComponent(this.serverId)}/zones/${encodeURIComponent(dot(zone))}${query}`;
  }

  private async call(method: 'GET' | 'PATCH', url: string, body?: unknown): Promise<string> {
    let res;
    try {
      res = await this.http({
        method,
        url,
        headers: { 'X-API-Key': this.apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new ProviderError('provider_error', redact(`PowerDNS is not reachable: ${(err as Error).message}`, this.apiKey));
    }
    if (res.status < 200 || res.status >= 300) {
      let detail = '';
      try {
        const j = JSON.parse(res.body) as { error?: string };
        detail = typeof j.error === 'string' ? j.error : '';
      } catch {
        detail = '';
      }
      const hint = res.status === 401 || res.status === 403 ? ' (check the API key)' : res.status === 404 ? ' (zone or server id not found)' : res.status >= 300 && res.status < 400 ? ' (redirects are not followed; enter the final URL)' : '';
      throw new ProviderError('provider_error', redact(`PowerDNS answered HTTP ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ''}${hint}`, this.apiKey));
    }
    return res.body;
  }

  async test(zone: string): Promise<TestResult> {
    try {
      // rrsets=false: only the zone header, no records leave the server.
      const body = await this.call('GET', this.zoneUrl(zone, '?rrsets=false'));
      const z = JSON.parse(body) as { name?: string; kind?: string };
      if (typeof z.name !== 'string' || z.name.toLowerCase() !== dot(zone).toLowerCase()) throw new ProviderError('provider_error', `PowerDNS did not return zone ${zone}`);
      return { ok: true, message: `API key works and zone ${zone} exists`, zone, details: { kind: z.kind ?? 'unknown' } };
    } catch (err) {
      return { ok: false, message: (err as Error).message, zone, details: {} };
    }
  }

  async list(zone: string, hosts: readonly RoleHost[]): Promise<Map<string, CurrentRecord[]>> {
    const out = new Map<string, CurrentRecord[]>();
    for (const h of hosts) {
      const recs: CurrentRecord[] = [];
      for (const type of ['A', 'AAAA'] as const) {
        const body = await this.call('GET', this.zoneUrl(zone, `?rrset_name=${encodeURIComponent(dot(h.fqdn))}&rrset_type=${type}`));
        let rrsets: PdnsRrset[] = [];
        try {
          rrsets = (JSON.parse(body) as { rrsets?: PdnsRrset[] }).rrsets ?? [];
        } catch {
          throw new ProviderError('provider_error', 'PowerDNS returned an unreadable answer');
        }
        for (const rs of rrsets) {
          if (rs.type !== type || rs.name.toLowerCase() !== dot(h.fqdn).toLowerCase()) continue;
          for (const r of rs.records ?? []) if (!r.disabled) recs.push({ type, content: r.content, ttl: rs.ttl });
        }
      }
      out.set(h.fqdn, recs);
    }
    return out;
  }

  async plan(zone: string, hosts: readonly RoleHost[], ipv4: string): Promise<DnsPlan> {
    const current = await this.list(zone, hosts);
    return finishPlan('powerdns', zone, ipv4, hosts.map((h) => planHost(h, zone, current.get(h.fqdn) ?? [], ipv4, 'rrset')), this.now());
  }

  async apply(plan: DnsPlan, opts: { dryRun: boolean }): Promise<ApplyOpResult[]> {
    const ops = plan.hosts.flatMap((h) => h.ops);
    if (opts.dryRun) return ops.map((op) => ({ op, ok: true }));
    const results: ApplyOpResult[] = [];
    for (const op of ops) {
      try {
        await this.write(plan.zone, op);
        results.push({ op, ok: true });
      } catch (err) {
        results.push({ op, ok: false, error: (err as Error).message });
        break;
      }
    }
    return results;
  }

  private async write(zone: string, op: PlanOp): Promise<void> {
    if (op.type !== 'A') throw new ProviderError('invalid_config', 'PowerDNS changes are limited to the A record set of a role hostname');
    if (!op.fqdn.endsWith(`.${zone}`)) throw new ProviderError('invalid_config', 'record is outside the zone');
    await this.call('PATCH', this.zoneUrl(zone), {
      rrsets: [{ name: dot(op.fqdn), type: 'A', ttl: op.ttl || DEFAULT_TTL, changetype: 'REPLACE', records: [{ content: op.to, disabled: false }] }],
    });
  }
}
