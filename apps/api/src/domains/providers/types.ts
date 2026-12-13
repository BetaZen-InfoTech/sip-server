import { createHash } from 'node:crypto';

/** Records the provider adapters manage: A and AAAA of the product's own role hostnames, nothing else. */
export type ManagedType = 'A' | 'AAAA';
export const DEFAULT_TTL = 300;

export type ProviderKind = 'manual' | 'cloudflare' | 'powerdns';

export type ProviderErrorCode = 'not_configured' | 'invalid_config' | 'stale_plan' | 'provider_error' | 'busy' | 'no_base_domain' | 'no_public_ip' | 'unsafe_url';

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A role hostname the product owns. Only these names are ever read or written at the provider. */
export interface RoleHost {
  role: string;
  fqdn: string;
}

export interface CurrentRecord {
  /** Provider record id (Cloudflare); absent for PowerDNS rrsets. */
  id?: string;
  type: ManagedType;
  content: string;
  ttl?: number;
  proxied?: boolean;
}

export interface WantedRecord {
  type: ManagedType;
  content: string;
  ttl: number;
  /** Always false when set: SIP, RTP, TURN and WebRTC cannot go through an HTTP proxy. */
  proxied?: false;
}

export type PlanAction = 'create' | 'update' | 'none' | 'blocked';

/** One change. `recordId` is set for Cloudflare updates; PowerDNS replaces the whole A/AAAA rrset. */
export interface PlanOp {
  op: 'create' | 'update';
  role: string;
  fqdn: string;
  type: ManagedType;
  recordId?: string;
  from: string[];
  to: string;
  ttl: number;
}

export interface HostPlan {
  role: string;
  fqdn: string;
  current: CurrentRecord[];
  wanted: WantedRecord[];
  action: PlanAction;
  /** Why nothing is changed or what the owner must fix by hand. */
  problems: string[];
  notes: string[];
  ops: PlanOp[];
}

export interface DnsPlan {
  provider: ProviderKind;
  zone: string;
  expectedIpv4: string;
  generatedAt: string;
  hosts: HostPlan[];
  /** Hash of everything that apply would do. apply refuses a plan whose hash no longer matches. */
  hash: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
  zone?: string;
  /** Extra non-secret facts (token status, zone id presence, ...). */
  details: Record<string, string | number | boolean>;
}

export interface ApplyOpResult {
  op: PlanOp;
  ok: boolean;
  error?: string;
}

/** The only door to the network for adapters: tests inject a fake; production uses providers/http.ts. */
export interface HttpRequestSpec {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT';
  url: string;
  headers: Record<string, string>;
  body?: string;
}
export interface HttpResult {
  status: number;
  body: string;
}
export type HttpTransport = (req: HttpRequestSpec) => Promise<HttpResult>;

export interface DnsProviderAdapter {
  readonly kind: Exclude<ProviderKind, 'manual'>;
  /** Credentials valid and the zone reachable. Never throws for an expected failure. */
  test(zone: string): Promise<TestResult>;
  /** Current A/AAAA records of exactly these hostnames. */
  list(zone: string, hosts: readonly RoleHost[]): Promise<Map<string, CurrentRecord[]>>;
  /** Read the current state, compare with the wanted address and return the changes. */
  plan(zone: string, hosts: readonly RoleHost[], ipv4: string): Promise<DnsPlan>;
  /** Execute the ops of a plan; with dryRun nothing is sent. Stops at the first failure. */
  apply(plan: DnsPlan, opts: { dryRun: boolean }): Promise<ApplyOpResult[]>;
}

export function isInZone(fqdn: string, zone: string): boolean {
  return fqdn.length > zone.length + 1 && fqdn.endsWith(`.${zone}`);
}

/**
 * Shared, provider independent decision for one hostname. `perRecord` (Cloudflare) updates single
 * records and refuses to guess among several A records; PowerDNS replaces the A rrset as a whole.
 */
export function planHost(host: RoleHost, zone: string, current: CurrentRecord[], ipv4: string, mode: 'perRecord' | 'rrset'): HostPlan {
  const wanted: WantedRecord[] = [{ type: 'A', content: ipv4, ttl: DEFAULT_TTL, proxied: false }];
  const plan: HostPlan = { role: host.role, fqdn: host.fqdn, current, wanted, action: 'none', problems: [], notes: [], ops: [] };
  if (!isInZone(host.fqdn, zone)) {
    plan.action = 'blocked';
    plan.problems.push(`${host.fqdn} is not below the zone ${zone} (or is the zone apex); it is left alone`);
    return plan;
  }
  const as = current.filter((r) => r.type === 'A');
  const aaaas = current.filter((r) => r.type === 'AAAA');
  for (const r of current) {
    if (r.proxied === true) plan.problems.push(`${r.type} ${r.content} is proxied (orange cloud); SIP, RTP, TURN and WebRTC need "DNS only"`);
  }
  if (aaaas.length) plan.notes.push(`${aaaas.length} AAAA record(s) exist and are kept; make sure the server really answers on that IPv6 address`);

  if (mode === 'rrset') {
    const same = as.length === 1 && as[0]!.content === ipv4;
    if (!as.length) plan.ops.push({ op: 'create', role: host.role, fqdn: host.fqdn, type: 'A', from: [], to: ipv4, ttl: DEFAULT_TTL });
    else if (!same) {
      plan.ops.push({ op: 'update', role: host.role, fqdn: host.fqdn, type: 'A', from: as.map((r) => r.content), to: ipv4, ttl: DEFAULT_TTL });
      if (as.length > 1) plan.notes.push(`the A record set (${as.length} addresses) is replaced by the single address ${ipv4}`);
    }
  } else {
    const exact = as.find((r) => r.content === ipv4);
    if (!as.length) plan.ops.push({ op: 'create', role: host.role, fqdn: host.fqdn, type: 'A', from: [], to: ipv4, ttl: DEFAULT_TTL });
    else if (exact) {
      if (exact.proxied === true) plan.ops.push({ op: 'update', role: host.role, fqdn: host.fqdn, type: 'A', recordId: exact.id, from: [exact.content], to: ipv4, ttl: exact.ttl ?? DEFAULT_TTL });
      if (as.length > 1) plan.notes.push('additional A records exist at this name; they are not touched, delete them by hand if they are wrong');
    } else if (as.length === 1) {
      plan.ops.push({ op: 'update', role: host.role, fqdn: host.fqdn, type: 'A', recordId: as[0]!.id, from: [as[0]!.content], to: ipv4, ttl: as[0]!.ttl ?? DEFAULT_TTL });
    } else {
      plan.action = 'blocked';
      plan.problems.push(`${as.length} A records exist and none is ${ipv4}; delete the wrong ones at the provider, then plan again`);
      return plan;
    }
    // A proxied AAAA is repaired in place (same address, proxy switched off).
    for (const r of aaaas) {
      if (r.proxied === true) plan.ops.push({ op: 'update', role: host.role, fqdn: host.fqdn, type: 'AAAA', recordId: r.id, from: [r.content], to: r.content, ttl: r.ttl ?? DEFAULT_TTL });
    }
  }
  plan.action = plan.ops.length ? (plan.ops.some((o) => o.op === 'update') ? 'update' : 'create') : 'none';
  return plan;
}

/** Stable hash over everything apply would send. */
export function hashPlan(p: Pick<DnsPlan, 'provider' | 'zone' | 'expectedIpv4'> & { hosts: Array<Pick<HostPlan, 'role' | 'fqdn' | 'ops'>> }): string {
  const canon = JSON.stringify({
    provider: p.provider,
    zone: p.zone,
    ip: p.expectedIpv4,
    ops: p.hosts.flatMap((h) => h.ops).map((o) => [o.op, o.role, o.fqdn, o.type, o.recordId ?? '', [...o.from].sort(), o.to, o.ttl]),
  });
  return createHash('sha256').update(canon).digest('hex');
}

export function finishPlan(provider: ProviderKind, zone: string, ipv4: string, hosts: HostPlan[], now: Date): DnsPlan {
  const base = { provider, zone, expectedIpv4: ipv4, generatedAt: now.toISOString(), hosts };
  return { ...base, hash: hashPlan(base) };
}

/** Removes a secret from any text that is about to be stored or shown. */
export function redact(text: string, secret: string | null | undefined): string {
  if (!secret) return text;
  return text.split(secret).join('[redacted]');
}
