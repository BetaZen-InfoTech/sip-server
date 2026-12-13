import { randomUUID } from 'node:crypto';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { checkHost, realDns, type DnsTransport, type HostStatus, type HostVerdict, type ResolverSpec } from './dns-check';
import { DOMAIN_ROLES, normalizeDomain, roleOf } from './domain-roles';
import { interfacePublicIpv4, isPublicIpv4 } from './public-ip';

export interface DomainHostDoc {
  _id: string;
  role: string;
  fqdn: string;
  enabled: boolean;
  dns_status: HostStatus | 'unknown';
  /** A certificate may be requested (see HostVerdict.certReady). Absent on hosts checked before 0.4.2. */
  cert_ready?: boolean;
  problems?: string[];
  warnings?: string[];
  last_checked_at?: Date | null;
  updated_at: Date;
}

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

export interface DnsCheckDoc {
  _id: string;
  checked_at: Date;
  expected_ipv4: string;
  results: Array<Pick<HostVerdict, 'fqdn' | 'status' | 'certReady' | 'problems' | 'warnings'> & { role: string; answers: HostVerdict['answers'] }>;
}

/** A certificate may be requested for this host (stored verdict; older records: only a fully verified one). */
export function certReady(h: Pick<DomainHostDoc, 'dns_status' | 'cert_ready'>): boolean {
  return h.dns_status === 'ok' || h.cert_ready === true;
}

export const SETTING_BASE_DOMAIN = 'domains.base';
export const SETTING_PUBLIC_IPV4 = 'network.public_ipv4';

export class DomainError extends Error {
  constructor(
    readonly code: 'invalid_domain' | 'invalid_ip' | 'duplicate_fqdn' | 'not_configured' | 'no_public_ip' | 'busy',
    message: string,
  ) {
    super(message);
  }
}

export interface DomainUpdate {
  baseDomain: string;
  /** null clears an override and returns to auto-detection. */
  publicIpv4?: string | null;
  /** Per-role overrides of the hostname and whether the role is in use. */
  hosts?: Partial<Record<string, { fqdn?: string; enabled?: boolean }>>;
}

export interface RequestMeta {
  ip?: string | null;
  requestId?: string | null;
}

/**
 * Service hostnames and their DNS state (blueprint §6). The base domain and every hostname are
 * owner-set; verification is real DNS, against public resolvers and the zone's own name servers.
 */
export class DomainService {
  private verifying = false;
  private detectedCache: { at: number; ips: string[] } | null = null;

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly dns: DnsTransport = realDns,
    private readonly opts: { resolvers?: readonly ResolverSpec[]; interfaceIps?: () => string[] } = {},
  ) {}

  private settings() {
    return this.store.col<SettingDoc>('server_settings');
  }
  private hosts() {
    return this.store.col<DomainHostDoc>('domain_hosts');
  }

  async baseDomain(): Promise<string | null> {
    const s = await this.settings().findOne({ _id: SETTING_BASE_DOMAIN });
    return typeof s?.value === 'string' ? s.value : null;
  }

  /**
   * This server's public IPv4: interface addresses first (a public IP bound locally is authoritative),
   * then what OpenDNS reports as our source address (servers behind 1:1 NAT). Cached for 10 minutes.
   */
  async detectPublicIpv4(): Promise<string[]> {
    // A failed detection is retried after 30 s, a successful one is kept for 10 minutes.
    const ttl = this.detectedCache?.ips.length ? 600_000 : 30_000;
    if (this.detectedCache && Date.now() - this.detectedCache.at < ttl) return this.detectedCache.ips;
    let ips: string[];
    try {
      ips = (this.opts.interfaceIps ?? interfacePublicIpv4)();
    } catch {
      ips = [];
    }
    if (!ips.length) {
      try {
        ips = (await this.dns.query('208.67.222.222', 'myip.opendns.com', 'A')).filter(isPublicIpv4);
      } catch {
        ips = [];
      }
    }
    this.detectedCache = { at: Date.now(), ips };
    return ips;
  }

  async publicIpv4(): Promise<{ detected: string[]; override: string | null; effective: string | null }> {
    const [detected, s] = await Promise.all([this.detectPublicIpv4(), this.settings().findOne({ _id: SETTING_PUBLIC_IPV4 })]);
    const override = typeof s?.value === 'string' ? s.value : null;
    return { detected, override, effective: override ?? detected[0] ?? null };
  }

  /** Every role, with its stored hostname (or the suggested one under the base domain). */
  async overview() {
    const [base, ip, docs, last] = await Promise.all([
      this.baseDomain(),
      this.publicIpv4(),
      this.hosts().find({}).toArray(),
      this.store.col<DnsCheckDoc>('dns_checks').findOne({}, { sort: { checked_at: -1 }, projection: { checked_at: 1 } }),
    ]);
    const byRole = new Map(docs.map((d) => [d._id, d]));
    return {
      baseDomain: base,
      publicIpv4: ip,
      lastCheckedAt: last ? last.checked_at.toISOString() : null,
      hosts: DOMAIN_ROLES.map((r) => {
        const d = byRole.get(r.role);
        return {
          role: r.role,
          prefix: r.prefix,
          title: r.title,
          purpose: r.purpose,
          ports: r.ports,
          required: r.required,
          fqdn: d?.fqdn ?? (base ? `${r.prefix}.${base}` : null),
          configured: Boolean(d),
          enabled: d?.enabled ?? r.required,
          dnsStatus: d?.dns_status ?? 'unknown',
          certReady: d ? certReady(d) : false,
          problems: d?.problems ?? [],
          warnings: d?.warnings ?? [],
          lastCheckedAt: d?.last_checked_at ? d.last_checked_at.toISOString() : null,
        };
      }),
    };
  }

  /** Saves the base domain, optional public IP override and hostnames (critical: step-up in the controller). */
  async update(input: DomainUpdate, actorId: string, meta: RequestMeta = {}) {
    const base = normalizeDomain(input.baseDomain);
    if (!base) throw new DomainError('invalid_domain', 'base domain is not a valid DNS name (example: betazeninfotech.com)');
    if (input.publicIpv4 !== undefined && input.publicIpv4 !== null && !isPublicIpv4(input.publicIpv4)) {
      throw new DomainError('invalid_ip', 'public IP must be a public IPv4 address');
    }
    for (const role of Object.keys(input.hosts ?? {})) {
      if (!roleOf(role)) throw new DomainError('invalid_domain', `unknown role ${role}`);
    }
    const now = this.now();
    await this.store.transaction(async (tx) => {
    const existing = new Map((await this.hosts().find({}, { session: tx }).toArray()).map((d) => [d._id, d]));
    const prevBaseValue = (await this.settings().findOne({ _id: SETTING_BASE_DOMAIN }, { session: tx }))?.value;
    const previousBase = typeof prevBaseValue === 'string' ? prevBaseValue : null;
    const planned = DOMAIN_ROLES.map((r) => {
      const o = input.hosts?.[r.role] ?? {};
      const prev = existing.get(r.role);
      // A hostname that followed the old base domain follows the new one; custom names are kept.
      const followed = prev && previousBase && prev.fqdn === `${r.prefix}.${previousBase}`;
      const raw = o.fqdn ?? (prev && !followed ? prev.fqdn : `${r.prefix}.${base}`);
      const fqdn = normalizeDomain(raw);
      if (!fqdn) throw new DomainError('invalid_domain', `${r.role}: ${raw} is not a valid hostname`);
      return { role: r.role, fqdn, enabled: o.enabled ?? prev?.enabled ?? r.required, changed: prev?.fqdn !== fqdn };
    });
    const seen = new Set<string>();
    for (const p of planned) {
      if (seen.has(p.fqdn)) throw new DomainError('duplicate_fqdn', `${p.fqdn} is used for more than one role`);
      seen.add(p.fqdn);
    }
    // A different server address makes every earlier DNS verdict meaningless.
    const prevIp = (await this.settings().findOne({ _id: SETTING_PUBLIC_IPV4 }, { session: tx }))?.value ?? null;
    const nextIp = input.publicIpv4 === null ? null : (input.publicIpv4 ?? prevIp);
    const ipChanged = nextIp !== prevIp;
      await this.settings().updateOne(
        { _id: SETTING_BASE_DOMAIN },
        { $set: { value: base, updated_at: now, updated_by: actorId } },
        { upsert: true, session: tx },
      );
      if (input.publicIpv4 === null) await this.settings().deleteOne({ _id: SETTING_PUBLIC_IPV4 }, { session: tx });
      else if (input.publicIpv4) {
        await this.settings().updateOne(
          { _id: SETTING_PUBLIC_IPV4 },
          { $set: { value: input.publicIpv4, updated_at: now, updated_by: actorId } },
          { upsert: true, session: tx },
        );
      }
      // Free every fqdn first so swapping names between roles never trips the unique index.
      await this.hosts().deleteMany({}, { session: tx });
      await this.hosts().insertMany(
        planned.map((p) => {
          const prev = existing.get(p.role);
          const reset = p.changed || ipChanged || !prev;
          return {
            _id: p.role,
            role: p.role,
            fqdn: p.fqdn,
            enabled: p.enabled,
            dns_status: reset ? ('unknown' as const) : prev.dns_status,
            cert_ready: reset ? false : (prev.cert_ready ?? prev.dns_status === 'ok'),
            problems: reset ? [] : (prev.problems ?? []),
            warnings: reset ? [] : (prev.warnings ?? []),
            last_checked_at: reset ? null : (prev.last_checked_at ?? null),
            updated_at: now,
          };
        }),
        { session: tx },
      );
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'domains.updated',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'domain',
          targetId: base,
          details: {
            baseDomain: base,
            previousBaseDomain: previousBase,
            publicIpv4Override: input.publicIpv4 === undefined ? 'unchanged' : input.publicIpv4,
            hosts: planned.map((p) => `${p.role}=${p.fqdn}${p.enabled ? '' : ' (disabled)'}`),
          },
        },
        tx,
      );
    });
    this.detectedCache = null;
    return this.overview();
  }

  /** Real DNS check of every enabled hostname; results are stored and audited. */
  async verify(actorId: string, meta: RequestMeta = {}) {
    const docs = await this.hosts().find({ enabled: true }).toArray();
    if (!docs.length) throw new DomainError('not_configured', 'save the base domain first');
    const { effective } = await this.publicIpv4();
    if (!effective) throw new DomainError('no_public_ip', 'this server\'s public IPv4 could not be detected; enter it manually');
    if (this.verifying) throw new DomainError('busy', 'a DNS check is already running');
    this.verifying = true;
    try {
      const verdicts = await Promise.all(docs.map((d) => checkHost(d.fqdn, effective, this.dns, { resolvers: this.opts.resolvers }).then((v) => ({ role: d.role, v }))));
      const now = this.now();
      const check: DnsCheckDoc = {
        _id: randomUUID(),
        checked_at: now,
        expected_ipv4: effective,
        results: verdicts.map(({ role, v }) => ({ role, fqdn: v.fqdn, status: v.status, certReady: v.certReady, problems: v.problems, warnings: v.warnings, answers: v.answers })),
      };
      await this.store.col<DnsCheckDoc>('dns_checks').insertOne(check);
      for (const { role, v } of verdicts) {
        // Only if the name did not change while the check ran.
        await this.hosts().updateOne(
          { _id: role, fqdn: v.fqdn },
          { $set: { dns_status: v.status, cert_ready: v.certReady, problems: v.problems, warnings: v.warnings, last_checked_at: now } },
        );
      }
      const summary = Object.fromEntries(verdicts.map(({ role, v }) => [role, v.status]));
      await this.audit.append({
        actorType: 'owner',
        actorId,
        action: 'domains.dns_verified',
        result: verdicts.every(({ v }) => v.status === 'ok') ? 'success' : 'failure',
        ip: meta.ip,
        requestId: meta.requestId,
        targetType: 'dns_check',
        targetId: check._id,
        details: { expectedIpv4: effective, summary },
      });
      return {
        checkedAt: now.toISOString(),
        expectedIpv4: effective,
        results: check.results,
      };
    } finally {
      this.verifying = false;
    }
  }

  /** Hostnames a certificate can be requested for (DNS verified, or authoritative servers already correct). */
  async verifiedHosts(): Promise<DomainHostDoc[]> {
    return (await this.hosts().find({ enabled: true }).toArray()).filter(certReady);
  }

  async allHosts(): Promise<DomainHostDoc[]> {
    return this.hosts().find({}).toArray();
  }

  /** The records the owner must create, as a BIND zone fragment, CSV or JSON. */
  async zoneExport(format: 'bind' | 'csv' | 'json') {
    const [base, ip, docs] = await Promise.all([this.baseDomain(), this.publicIpv4(), this.hosts().find({ enabled: true }).toArray()]);
    if (!base || !docs.length) throw new DomainError('not_configured', 'save the base domain first');
    if (!ip.effective) throw new DomainError('no_public_ip', 'public IPv4 unknown; enter it manually');
    const order = new Map(DOMAIN_ROLES.map((r, i) => [r.role, i]));
    const records = docs
      .sort((a, b) => (order.get(a.role) ?? 99) - (order.get(b.role) ?? 99))
      .map((d) => ({ name: d.fqdn, type: 'A' as const, value: ip.effective!, ttl: 300, proxied: false, role: d.role }));
    if (format === 'json') return { contentType: 'application/json', body: JSON.stringify({ zone: base, records }, null, 2) };
    if (format === 'csv') {
      return { contentType: 'text/csv', body: ['name,type,value,ttl,proxied', ...records.map((r) => `${r.name},${r.type},${r.value},${r.ttl},false`)].join('\n') + '\n' };
    }
    const width = Math.max(...records.map((r) => r.name.length + 1));
    const lines = [
      `; BetaZen SIP Controller - DNS records for ${base}`,
      '; Import into your DNS provider. On Cloudflare keep every record "DNS only" (grey cloud).',
      ...records.map((r) => `${`${r.name}.`.padEnd(width)}  ${r.ttl}  IN  A  ${r.value}  ; ${r.role}`),
    ];
    return { contentType: 'text/plain', body: lines.join('\n') + '\n' };
  }
}
