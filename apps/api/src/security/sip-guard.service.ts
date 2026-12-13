import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isCidr } from '../agent/ops';
import type { Store } from '../database/mongo';
import type { JobDoc, JobService, RequestMeta } from '../jobs/job.service';
import type { AuditLog } from './audit-log';
import { BanSettingsInput, DEFAULT_SIPGUARD_SETTINGS, SIPGUARD_SETTING, type SecurityBanDoc, type SipGuardSettings } from './security-model';

/**
 * Failed SIP authentication bans (ADR-62). fail2ban reads Asterisk's security log and bans the source address on the SIP ports only;
 * the jail is written and controlled through the restricted helper (jobs `sipguard.*`), never by the web application itself. The ignore list is
 * every enabled trunk's address (so a carrier is never banned) plus the owner's networks. The `security_bans` collection mirrors the
 * jail for the panel.
 */
export class SipGuardError extends Error {
  override readonly name = 'SipGuardError';
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

const STATUS_MIN_INTERVAL_MS = 30_000;
const JOB_POLL_MS = 400;
const JOB_WAIT_MS = 15_000;
const APPLIED_ID = 'security.sipguard.applied';

export interface JailView {
  on: boolean;
  failed: number;
  banned: string[];
  at: string;
}

export class SipGuardService {
  private lastStatus: { at: number; jail: JailView | null } = { at: 0, jail: null };
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(private readonly d: { store: Store; audit: AuditLog; jobs: JobService; now: () => Date; log: (level: 'warn' | 'error', msg: string) => void }) {}

  private settingsCol() {
    return this.d.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  }
  private bans() {
    return this.d.store.col<SecurityBanDoc>('security_bans');
  }

  // ------------------------------------------------------------------------ settings and the ignore list

  async settings(): Promise<SipGuardSettings> {
    const row = await this.settingsCol().findOne({ _id: SIPGUARD_SETTING });
    return { ...DEFAULT_SIPGUARD_SETTINGS, ...((row?.value as Partial<SipGuardSettings> | undefined) ?? {}) };
  }

  /** Every enabled trunk's signalling networks and IPv4 host: a carrier is never banned. */
  async trunkAddresses(): Promise<string[]> {
    const trunks = await this.d.store.col<{ match_cidrs: string[]; host: string; enabled: boolean }>('sip_trunks').find({ enabled: true }).toArray();
    const out = new Set<string>();
    for (const t of trunks) {
      for (const c of t.match_cidrs) out.add(c);
      if (isIPv4(t.host)) out.add(t.host);
    }
    return [...out].filter((c) => !c.startsWith('127.'));
  }

  async effectiveIgnore(s?: SipGuardSettings): Promise<string[]> {
    const settings = s ?? (await this.settings());
    return [...new Set([...(await this.trunkAddresses()), ...(await this.clientNetworks()), ...settings.ignoreCidrs])].slice(0, 200);
  }

  /** The owner's own SIP client networks (sip.client_networks): one phone with a stale password must not ban an office. */
  async clientNetworks(): Promise<string[]> {
    const row = await this.settingsCol().findOne({ _id: 'sip.client_networks' });
    const v = row?.value;
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string' && isCidr(c) && !c.startsWith('127.')) : [];
  }

  async settingsView() {
    const s = await this.settings();
    return { ...s, effectiveIgnore: await this.effectiveIgnore(s) };
  }

  async updateSettings(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<{ settings: SipGuardSettings; jobId: string }> {
    const input = BanSettingsInput.parse(raw);
    const bad = input.ignoreCidrs.findIndex((c) => !isCidr(c) || c.startsWith('127.'));
    if (bad >= 0) throw new SipGuardError(422, 'validation_failed', 'ignore entries are IPv4 addresses or CIDRs (loopback is always ignored and cannot be listed)', { path: `ignoreCidrs.${bad}` });
    const next: SipGuardSettings = { ...input, ignoreCidrs: [...new Set(input.ignoreCidrs)] };
    const ignore = await this.effectiveIgnore(next);
    // The jail is written first: only a configuration fail2ban accepted is saved as the setting.
    const job = await this.startJob('sipguard.apply', { maxRetry: next.maxRetry, findTimeMin: next.findTimeMin, banTimeMin: next.banTimeMin }, actorId, meta, { ignore });
    await this.settingsCol().updateOne({ _id: SIPGUARD_SETTING }, { $set: { value: next, updated_at: this.d.now(), updated_by: actorId } }, { upsert: true });
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.sipguard.settings_updated', targetType: 'sip_guard', targetId: SIPGUARD_SETTING, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { maxRetry: next.maxRetry, findTimeMin: next.findTimeMin, banTimeMin: next.banTimeMin, ignoreCount: next.ignoreCidrs.length, effectiveIgnoreCount: ignore.length, jobId: job._id } });
    return { settings: next, jobId: job._id };
  }

  /** Registered as an apply listener: trunk addresses may have changed, so the jail's ignore list is rewritten (after the apply job has released the agent). */
  onApplied(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.resyncIgnore().catch((e) => this.d.log('warn', `SIP guard ignore list: ${e instanceof Error ? e.message : String(e)}`));
    }, 4000);
    this.retryTimer.unref();
  }

  /** Re-applies the jail when the ignore list differs from the one last applied. Skipped when no jail was ever applied by the panel (installer defaults stay). */
  async resyncIgnore(): Promise<boolean> {
    const s = await this.settings();
    const ignore = (await this.effectiveIgnore(s)).sort();
    const applied = (await this.settingsCol().findOne({ _id: APPLIED_ID }))?.value as { ignore: string[] } | undefined;
    if (JSON.stringify(applied?.ignore ?? []) === JSON.stringify(ignore)) return false;
    if (!applied && ignore.length === 0) return false;
    try {
      await this.d.jobs.start('sipguard.apply', { maxRetry: s.maxRetry, findTimeMin: s.findTimeMin, banTimeMin: s.banTimeMin }, 'system', {}, { ignore }).then(async (job) => {
        await this.settingsCol().updateOne({ _id: APPLIED_ID }, { $set: { value: { ignore, jobId: job._id }, updated_at: this.d.now(), updated_by: 'system' } }, { upsert: true });
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'busy') {
        this.onApplied(); // try again later
        return false;
      }
      throw err;
    }
    return true;
  }

  // ------------------------------------------------------------------------ jobs

  private async startJob(op: 'sipguard.apply', params: unknown, actorId: string, meta: RequestMeta, payload: unknown): Promise<JobDoc> {
    try {
      const job = await this.d.jobs.start(op, params, actorId, meta, payload);
      const ignore = (payload as { ignore?: string[] }).ignore ?? [];
      await this.settingsCol().updateOne({ _id: APPLIED_ID }, { $set: { value: { ignore: [...ignore].sort(), jobId: job._id }, updated_at: this.d.now(), updated_by: actorId } }, { upsert: true });
      return job;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'busy') throw new SipGuardError(409, 'busy', 'another privileged job is running; wait for it to finish');
      if (code === 'invalid_params') throw new SipGuardError(422, 'validation_failed', (err as Error).message);
      throw err;
    }
  }

  private async waitJob(id: string): Promise<JobDoc | null> {
    const until = Date.now() + JOB_WAIT_MS;
    for (;;) {
      const j = await this.d.jobs.get(id);
      if (j && (j.status === 'succeeded' || j.status === 'failed')) return j;
      if (Date.now() > until) return j ?? null;
      await new Promise((r) => setTimeout(r, JOB_POLL_MS));
    }
  }

  /** Reads the jail through the helper (at most once per 30 s) and reconciles `security_bans`. Returns null when the agent could not be asked. */
  async refresh(force = false): Promise<JailView | null> {
    const t = Date.now();
    if (!force && t - this.lastStatus.at < STATUS_MIN_INTERVAL_MS) return this.lastStatus.jail;
    this.lastStatus = { at: t, jail: this.lastStatus.jail };
    let jail: JailView | null = null;
    try {
      const started = await this.d.jobs.start('sipguard.status', {}, 'system');
      const job = await this.waitJob(started._id);
      if (job?.status === 'succeeded') {
        const lines = job.output.filter((o) => o.s === 'stdout').map((o) => o.l);
        const get = (k: string) => lines.find((l) => l.startsWith(`[${k}]`))?.slice(k.length + 2).trim() ?? '';
        const banned = get('banned').split(/\s+/).filter((x) => isIPv4(x)).slice(0, 1000);
        jail = { on: get('jail') === 'on', failed: Number(get('failed')) || 0, banned, at: this.d.now().toISOString() };
        await this.reconcile(jail);
      }
    } catch (err) {
      if ((err as { code?: string }).code !== 'busy') this.d.log('warn', `SIP guard status: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.lastStatus = { at: t, jail: jail ?? this.lastStatus.jail };
    return this.lastStatus.jail;
  }

  private async reconcile(jail: JailView): Promise<void> {
    const now = this.d.now();
    const active = await this.bans().find({ state: 'active', source: { $in: ['fail2ban', 'manual'] } }).toArray();
    const have = new Set(active.map((b) => b.ip));
    const wanted = new Set(jail.banned);
    for (const ip of wanted) {
      if (have.has(ip)) continue;
      await this.bans().insertOne({ _id: randomUUID(), ip, source: 'fail2ban', state: 'active', banned_at: now, until: null, released_at: null, reason: 'repeated failed SIP authentication', by: 'fail2ban' });
    }
    for (const b of active) {
      // A manual ban is given a minute to show up in the jail before its absence means "released".
      if (!wanted.has(b.ip) && now.getTime() - b.banned_at.getTime() > 60_000) await this.bans().updateOne({ _id: b._id, state: 'active' }, { $set: { state: 'released', released_at: now } });
    }
    // Lockouts of the WebSocket ticket check end by themselves.
    await this.bans().updateMany({ state: 'active', source: 'ws_auth', until: { $lte: now } }, { $set: { state: 'released', released_at: now } });
  }

  // ------------------------------------------------------------------------ manual ban / unban

  async ban(ip: string, reason: string, actorId: string, meta: RequestMeta = {}): Promise<{ jobId: string }> {
    this.assertIp(ip);
    const ignore = await this.effectiveIgnore();
    if (ignore.some((c) => inCidr(ip, c))) throw new SipGuardError(422, 'validation_failed', 'this address is in the ignore list (a carrier or one of your networks) and cannot be banned', { path: 'ip' });
    const job = await this.runBanJob('ban', ip, actorId, meta);
    const now = this.d.now();
    if (!(await this.bans().findOne({ ip, state: 'active', source: { $in: ['fail2ban', 'manual'] } }))) {
      await this.bans().insertOne({ _id: randomUUID(), ip, source: 'manual', state: 'active', banned_at: now, until: null, released_at: null, reason, by: actorId });
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.ban.created', targetType: 'ip', targetId: ip, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { reason, jobId: job._id } });
    return { jobId: job._id };
  }

  async unban(ip: string, actorId: string, meta: RequestMeta = {}): Promise<{ jobId: string }> {
    this.assertIp(ip);
    const job = await this.runBanJob('unban', ip, actorId, meta);
    await this.bans().updateMany({ ip, state: 'active' }, { $set: { state: 'released', released_at: this.d.now() } });
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.ban.released', targetType: 'ip', targetId: ip, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { jobId: job._id } });
    return { jobId: job._id };
  }

  private assertIp(ip: string): void {
    if (!isIPv4(ip) || ip.startsWith('127.') || ip.startsWith('0.') || ip === '255.255.255.255') throw new SipGuardError(422, 'validation_failed', 'a public or private IPv4 address is required (loopback cannot be banned)', { path: 'ip' });
  }

  private async runBanJob(action: 'ban' | 'unban', ip: string, actorId: string, meta: RequestMeta): Promise<JobDoc> {
    try {
      return await this.d.jobs.start('sipguard.ban', { action, ip }, actorId, meta);
    } catch (err) {
      if ((err as { code?: string }).code === 'busy') throw new SipGuardError(409, 'busy', 'another privileged job is running; wait for it to finish');
      throw err;
    }
  }

  async page(q: { state?: 'active' | 'released'; source?: 'fail2ban' | 'manual' | 'ws_auth'; cursor?: string; limit: number }) {
    const filter: Record<string, unknown> = {};
    if (q.state) filter.state = q.state;
    if (q.source) filter.source = q.source;
    if (q.cursor) {
      const [t, id] = q.cursor.split('_');
      const at = new Date(Number(t));
      if (Number.isFinite(at.getTime()) && id) filter.$or = [{ banned_at: { $lt: at } }, { banned_at: at, _id: { $lt: id } }];
    }
    const rows = await this.bans().find(filter, { sort: { banned_at: -1, _id: -1 }, limit: q.limit + 1 }).toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return {
      items: slice.map((b) => ({ id: b._id, ip: b.ip, source: b.source, state: b.state, bannedAt: b.banned_at.toISOString(), until: b.until?.toISOString() ?? null, releasedAt: b.released_at?.toISOString() ?? null, reason: b.reason, by: b.by })),
      nextCursor: more && last ? `${last.banned_at.getTime()}_${last._id}` : null,
    };
  }

  async activeCount(): Promise<number> {
    return this.bans().countDocuments({ state: 'active' });
  }

  jailSnapshot(): JailView | null {
    return this.lastStatus.jail;
  }
}

/** IPv4 membership in an address or CIDR. */
export function inCidr(ip: string, cidr: string): boolean {
  const [net, bits = '32'] = cidr.split('/');
  const n = Number(bits);
  const toInt = (a: string) => a.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);
  if (!net || !isIPv4(net) || !isIPv4(ip) || !Number.isInteger(n)) return false;
  const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return ((toInt(ip) & mask) >>> 0) === ((toInt(net) & mask) >>> 0);
}
