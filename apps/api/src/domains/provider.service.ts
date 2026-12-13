import { randomUUID } from 'node:crypto';
import type { Store } from '../database/mongo';
import type { SecretVault } from '../security/secret-vault';
import type { AuditLog } from '../security/audit-log';
import { DOMAIN_ROLES, normalizeDomain } from './domain-roles';
import type { DomainService, RequestMeta } from './domain.service';
import { CloudflareAdapter } from './providers/cloudflare';
import { cloudflareTransport, powerDnsTransport, validatePowerDnsUrl, type ValidatedUrl } from './providers/http';
import { PowerDnsAdapter } from './providers/powerdns';
import { ProviderError, redact, type ApplyOpResult, type DnsPlan, type DnsProviderAdapter, type HttpTransport, type ProviderKind, type RoleHost, type TestResult } from './providers/types';

export const SETTING_PROVIDER = 'domains.dns_provider';
export const SETTING_PROVIDER_STATUS = 'domains.dns_provider.status';
export const SETTING_PROVIDER_HISTORY = 'domains.dns_provider.history';
export const SECRET_PROVIDER_TOKEN = 'domains.dns_provider.token';
const HISTORY_MAX = 100;

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

interface StoredConfig {
  provider: ProviderKind;
  zone: string | null;
  baseUrl: string | null;
  serverId: string;
  tokenSet: boolean;
}

export interface HistoryEntry {
  id: string;
  at: string;
  actor: string;
  kind: 'config' | 'apply';
  summary: string;
  changes?: Array<{ fqdn: string; type: string; op: string; from: string[]; to: string; ok: boolean }>;
}

export interface ProviderConfigInput {
  provider: ProviderKind;
  zone?: string | null;
  baseUrl?: string | null;
  serverId?: string;
  /** Write-only. Absent keeps the stored token. */
  token?: string;
  clearToken?: boolean;
}

export interface ProviderServiceOptions {
  /** Tests: replace the network. */
  transports?: { cloudflare?: () => HttpTransport; powerdns?: (v: ValidatedUrl) => HttpTransport };
  /** Tests: addresses that count as "this server". */
  localIps?: readonly string[];
}

const DEFAULTS: StoredConfig = { provider: 'manual', zone: null, baseUrl: null, serverId: 'localhost', tokenSet: false };

/**
 * Optional DNS provider integration (blueprint §6). Mode "manual" (the default) does nothing
 * here: the owner creates the records from the zone export. With Cloudflare or PowerDNS the
 * owner can plan and apply the A records of the role hostnames from the panel. The token never
 * leaves the SecretVault: it is not returned, logged or audited.
 */
export class DnsProviderService {
  private busy = false;

  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly domains: DomainService,
    private readonly now: () => Date,
    private readonly opts: ProviderServiceOptions = {},
  ) {}

  private settings() {
    return this.store.col<SettingDoc>('server_settings');
  }

  private async config(): Promise<StoredConfig> {
    const s = await this.settings().findOne({ _id: SETTING_PROVIDER });
    return { ...DEFAULTS, ...((s?.value as Partial<StoredConfig> | undefined) ?? {}) };
  }

  private async setting<T>(id: string): Promise<T | null> {
    return ((await this.settings().findOne({ _id: id }))?.value as T | undefined) ?? null;
  }

  private async put(id: string, value: unknown, actor: string): Promise<void> {
    await this.settings().updateOne({ _id: id }, { $set: { value, updated_at: this.now(), updated_by: actor } }, { upsert: true });
  }

  private async pushHistory(entry: Omit<HistoryEntry, 'id' | 'at'>): Promise<void> {
    const list = (await this.setting<HistoryEntry[]>(SETTING_PROVIDER_HISTORY)) ?? [];
    list.push({ id: randomUUID(), at: this.now().toISOString(), ...entry });
    await this.put(SETTING_PROVIDER_HISTORY, list.slice(-HISTORY_MAX), entry.actor);
  }

  async view() {
    const [c, base, status, history] = await Promise.all([
      this.config(),
      this.domains.baseDomain(),
      this.setting<{ lastTest?: unknown; lastApply?: unknown }>(SETTING_PROVIDER_STATUS),
      this.setting<HistoryEntry[]>(SETTING_PROVIDER_HISTORY),
    ]);
    return {
      provider: c.provider,
      configured: c.provider !== 'manual' && c.tokenSet,
      zone: c.zone ?? base,
      zoneIsDefault: !c.zone,
      baseUrl: c.baseUrl,
      serverId: c.serverId,
      tokenConfigured: c.tokenSet,
      lastTest: status?.lastTest ?? null,
      lastApply: status?.lastApply ?? null,
      history: [...(history ?? [])].reverse(),
    };
  }

  async update(input: ProviderConfigInput, actorId: string, meta: RequestMeta = {}) {
    const prev = await this.config();
    const next: StoredConfig = { ...prev, provider: input.provider };
    if (input.zone !== undefined) {
      if (input.zone === null || input.zone === '') next.zone = null;
      else {
        const z = normalizeDomain(input.zone);
        if (!z) throw new ProviderError('invalid_config', 'zone is not a valid DNS name (example: betazeninfotech.com)');
        next.zone = z;
      }
    }
    if (input.serverId !== undefined) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(input.serverId)) throw new ProviderError('invalid_config', 'server id may contain letters, digits, dot, dash and underscore');
      next.serverId = input.serverId;
    }
    if (input.provider === 'powerdns') {
      const url = input.baseUrl ?? prev.baseUrl;
      if (!url) throw new ProviderError('invalid_config', 'PowerDNS needs the API base URL');
      next.baseUrl = validatePowerDnsUrl(url, this.opts.localIps).origin;
    } else if (input.baseUrl !== undefined) {
      next.baseUrl = input.baseUrl ? validatePowerDnsUrl(input.baseUrl, this.opts.localIps).origin : null;
    }
    if (input.token !== undefined && input.clearToken) throw new ProviderError('invalid_config', 'send either a new token or clearToken, not both');
    // A stored token belongs to one provider and endpoint: switching either drops it, so it can never be sent somewhere else.
    const endpointChanged = prev.tokenSet && input.token === undefined && (prev.provider !== next.provider || (prev.baseUrl ?? null) !== (next.baseUrl ?? null));
    if (endpointChanged) input = { ...input, clearToken: true };
    const tokenChanged = input.token !== undefined || input.clearToken === true;
    if (input.token !== undefined && !/^[\x21-\x7e]{8,512}$/.test(input.token)) throw new ProviderError('invalid_config', 'the token must be 8-512 visible characters without spaces');
    if (tokenChanged) next.tokenSet = input.token !== undefined;
    if (input.provider !== 'manual' && !(next.zone ?? (await this.domains.baseDomain()))) {
      throw new ProviderError('no_base_domain', 'save the base domain first (or enter the zone)');
    }

    const summary = `provider ${prev.provider} -> ${next.provider}${next.zone ? `, zone ${next.zone}` : ''}${tokenChanged ? (input.token !== undefined ? ', token replaced' : ', token removed') : ''}`;
    await this.store.transaction(async (tx) => {
      if (input.token !== undefined) await this.vault.put(SECRET_PROVIDER_TOKEN, 'DNS provider API token (Cloudflare token or PowerDNS API key)', input.token, tx);
      else if (input.clearToken) await this.vault.delete(SECRET_PROVIDER_TOKEN, tx);
      await this.settings().updateOne({ _id: SETTING_PROVIDER }, { $set: { value: next, updated_at: this.now(), updated_by: actorId } }, { upsert: true, session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'domains.provider_updated',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'dns_provider',
          targetId: next.provider,
          details: { provider: next.provider, zone: next.zone, baseUrl: next.baseUrl, serverId: next.serverId, credentialChanged: tokenChanged },
        },
        tx,
      );
    });
    await this.pushHistory({ actor: actorId, kind: 'config', summary });
    return this.view();
  }

  private async token(): Promise<string> {
    const t = await this.vault.getByName(SECRET_PROVIDER_TOKEN);
    if (!t) throw new ProviderError('not_configured', 'no provider token is stored; enter one first');
    return t;
  }

  private async adapter(): Promise<{ adapter: DnsProviderAdapter; zone: string; secret: string }> {
    const c = await this.config();
    if (c.provider === 'manual') throw new ProviderError('not_configured', 'DNS provider mode is manual; choose Cloudflare or PowerDNS and enter a token first');
    if (!c.tokenSet) throw new ProviderError('not_configured', 'no provider token is stored; enter one first');
    const zone = c.zone ?? (await this.domains.baseDomain());
    if (!zone) throw new ProviderError('no_base_domain', 'save the base domain first');
    const secret = await this.token();
    if (c.provider === 'cloudflare') {
      return { adapter: new CloudflareAdapter(secret, (this.opts.transports?.cloudflare ?? cloudflareTransport)(), this.now), zone, secret };
    }
    if (!c.baseUrl) throw new ProviderError('not_configured', 'PowerDNS needs the API base URL');
    // Re-validated on every use: the stored URL is never trusted blindly.
    const v = validatePowerDnsUrl(c.baseUrl, this.opts.localIps);
    return { adapter: new PowerDnsAdapter(v.origin, c.serverId, secret, (this.opts.transports?.powerdns ?? powerDnsTransport)(v), this.now), zone, secret };
  }

  async test(actorId: string, meta: RequestMeta = {}): Promise<TestResult & { at: string }> {
    const { adapter, zone } = await this.adapter();
    const r = await adapter.test(zone);
    const at = this.now().toISOString();
    const prev = (await this.setting<Record<string, unknown>>(SETTING_PROVIDER_STATUS)) ?? {};
    await this.put(SETTING_PROVIDER_STATUS, { ...prev, lastTest: { at, ok: r.ok, message: r.message } }, actorId);
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: 'domains.provider_tested',
      result: r.ok ? 'success' : 'failure',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'dns_provider',
      targetId: adapter.kind,
      details: { zone, ok: r.ok, message: r.message },
    });
    return { ...r, at };
  }

  private async roleHosts(): Promise<{ hosts: RoleHost[]; ip: string }> {
    const [docs, ip] = await Promise.all([this.domains.allHosts(), this.domains.publicIpv4()]);
    const order = new Map(DOMAIN_ROLES.map((r, i) => [r.role, i]));
    const hosts = docs.filter((d) => d.enabled).sort((a, b) => (order.get(a.role) ?? 99) - (order.get(b.role) ?? 99)).map((d) => ({ role: d.role, fqdn: d.fqdn }));
    if (!hosts.length) throw new ProviderError('no_base_domain', 'save the base domain first');
    if (!ip.effective) throw new ProviderError('no_public_ip', "this server's public IPv4 is unknown; enter it manually in Domains");
    return { hosts, ip: ip.effective };
  }

  async plan(): Promise<DnsPlan> {
    const { adapter, zone, secret } = await this.adapter();
    const { hosts, ip } = await this.roleHosts();
    try {
      return await adapter.plan(zone, hosts, ip);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError('provider_error', redact((err as Error).message, secret));
    }
  }

  /** Executes exactly the plan whose hash the owner confirmed; refuses it if reality moved on. */
  async apply(expectedHash: string, actorId: string, meta: RequestMeta = {}): Promise<{ hash: string; results: Array<{ fqdn: string; type: string; op: string; from: string[]; to: string; ok: boolean; error?: string }>; changed: number; failed: number }> {
    if (this.busy) throw new ProviderError('busy', 'another DNS change is running');
    this.busy = true;
    try {
      const { adapter, zone, secret } = await this.adapter();
      const fresh = await this.plan();
      if (fresh.hash !== expectedHash) throw new ProviderError('stale_plan', 'the records at the provider or the wanted records changed since this plan was made; review a new plan');
      let results: ApplyOpResult[];
      try {
        results = await adapter.apply(fresh, { dryRun: false });
      } catch (err) {
        results = [];
        await this.audit.append({ actorType: 'owner', actorId, action: 'domains.dns_apply_failed', result: 'failure', ip: meta.ip, requestId: meta.requestId, targetType: 'dns_provider', targetId: adapter.kind, details: { zone, error: redact((err as Error).message, secret) } });
        throw new ProviderError('provider_error', redact((err as Error).message, secret));
      }
      for (const r of results) {
        await this.audit.append({
          actorType: 'owner',
          actorId,
          action: 'domains.dns_record_changed',
          result: r.ok ? 'success' : 'failure',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'dns_record',
          targetId: r.op.fqdn,
          details: { provider: adapter.kind, zone, role: r.op.role, type: r.op.type, op: r.op.op, from: r.op.from, to: r.op.to, ttl: r.op.ttl, proxied: false, ...(r.error ? { error: redact(r.error, secret) } : {}) },
        });
      }
      const mapped = results.map((r) => ({ fqdn: r.op.fqdn, type: r.op.type, op: r.op.op, from: r.op.from, to: r.op.to, ok: r.ok, ...(r.error ? { error: redact(r.error, secret) } : {}) }));
      const failed = mapped.filter((m) => !m.ok).length;
      const total = fresh.hosts.flatMap((h) => h.ops).length;
      const at = this.now().toISOString();
      const prev = (await this.setting<Record<string, unknown>>(SETTING_PROVIDER_STATUS)) ?? {};
      await this.put(SETTING_PROVIDER_STATUS, { ...prev, lastApply: { at, ok: failed === 0, changed: mapped.length - failed, planned: total } }, actorId);
      await this.pushHistory({
        actor: actorId,
        kind: 'apply',
        summary: `${adapter.kind} ${zone}: ${mapped.length - failed} of ${total} change(s) applied${failed ? `, ${failed} failed` : ''}`,
        changes: mapped.map(({ fqdn, type, op, from, to, ok }) => ({ fqdn, type, op, from, to, ok })),
      });
      return { hash: fresh.hash, results: mapped, changed: mapped.length - failed, failed };
    } finally {
      this.busy = false;
    }
  }
}
