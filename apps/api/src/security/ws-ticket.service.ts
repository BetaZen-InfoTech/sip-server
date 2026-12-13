import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { ApplicationDoc } from '../apps/application.service';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import { RtcError, type WssInfo } from '../rtc/contracts';
import type { EndpointDoc } from '../telephony/sip.service';
import type { AuditLog } from './audit-log';
import { clientKey } from './login-throttle';
import { DEFAULT_WS_TICKET_SETTINGS, WS_TICKET_SETTING, WsTicketSettingsInput, type SecurityBanDoc, type WsTicketSettings } from './security-model';

/**
 * Single-use WebSocket tickets for /rtc/ws (ADR-59). nginx asks `GET /ws-auth` (auth_request) before it upgrades a
 * connection; the answer is decided here from a ticket the API issued to an authorised client a moment ago. Without it, anyone on
 * the internet could open the WebSocket and try SIP digest credentials against Asterisk.
 *
 * A ticket is 32 random bytes (`bzw_` + base64url), kept only as its sha256, valid for `ttlSeconds` (default 60) and consumed by one
 * atomic update, so two parallel upgrades with the same ticket can never both succeed. It is never logged, audited or stored by
 * idempotency. The subject (owner endpoint or voice account) is re-read from the database on every use: a disabled account, a disabled
 * application or a suspended endpoint stops working at once.
 */
export const WS_TICKET_RE = /^bzw_[A-Za-z0-9_-]{43}$/;

export interface WsTicketView {
  ticket: string;
  url: string;
  expiresAt: string;
  ttlSeconds: number;
}
export type WsSubject = { kind: 'owner_endpoint'; endpointId: string } | { kind: 'voice_account'; appId: string; voiceAccountId: string };

export interface WsTicketDoc {
  _id: string; // sha256 hex of the ticket
  subject_kind: 'owner_endpoint' | 'voice_account';
  subject_id: string;
  endpoint_username: string;
  app_id: string | null;
  bound_ip: string | null;
  issued_at: Date;
  expires_at: Date;
  used_at: Date | null;
  used_ip: string | null;
}

export interface WsAuthCounters {
  ok: number;
  denied401: number;
  denied403: number;
  unticketed: number;
  lockedIps: number;
}

interface VoiceAccountRow {
  _id: string;
  app_id: string;
  tenant_id: string;
  endpoint_id: string;
  desired_enabled: boolean;
  state: string;
}

const FAIL_WINDOW_MS = 5 * 60_000;
const FAIL_LIMIT = 10;
const LOCK_MS = 15 * 60_000;
const MAX_KEYS = 20_000;
const SETTINGS_CACHE_MS = 5_000;
/** Tickets one voice account or owner endpoint may be issued per minute (reconnects need one each). */
const SUBJECT_BURST_PER_MINUTE = 6;
const HOUR_MS = 3_600_000;

export const sha256hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
export const newWsTicket = () => `bzw_${randomBytes(32).toString('base64url')}`;

interface Deps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  /** Where clients connect (the public wss:// URL of /rtc/ws), null when no address is known. */
  wss: () => Promise<WssInfo | null>;
  /** ok = the tenant of the application may be used (throws otherwise). */
  tenantUsable: (app: ApplicationDoc, tenantId: string) => Promise<unknown>;
}

export class WsTicketService {
  private readonly failures = new Map<string, { at: number[]; lockedUntil: number }>();
  private readonly c: WsAuthCounters = { ok: 0, denied401: 0, denied403: 0, unticketed: 0, lockedIps: 0 };
  private settingsCache: { at: number; value: WsTicketSettings } | null = null;

  constructor(private readonly d: Deps) {}

  private tickets() {
    return this.d.store.col<WsTicketDoc>('rtc_ws_tickets');
  }
  private settingsCol() {
    return this.d.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  }

  counters(): WsAuthCounters {
    return { ...this.c, lockedIps: this.lockedNow() };
  }

  private lockedNow(): number {
    const t = this.d.now().getTime();
    let n = 0;
    for (const f of this.failures.values()) if (f.lockedUntil > t) n++;
    return n;
  }

  // ------------------------------------------------------------------------ settings

  async settings(): Promise<WsTicketSettings> {
    const t = this.d.now().getTime();
    if (this.settingsCache && t - this.settingsCache.at < SETTINGS_CACHE_MS) return this.settingsCache.value;
    const row = await this.settingsCol().findOne({ _id: WS_TICKET_SETTING });
    const value = { ...DEFAULT_WS_TICKET_SETTINGS, ...((row?.value as Partial<WsTicketSettings> | undefined) ?? {}) };
    this.settingsCache = { at: t, value };
    return value;
  }

  async updateSettings(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<WsTicketSettings> {
    const input = WsTicketSettingsInput.parse(raw);
    if (input.mode === 'monitor' && input.monitorHours === undefined) {
      throw new RtcError(422, 'validation_failed', 'monitor mode needs monitorHours (1-168): it ends by itself', { path: 'monitorHours' });
    }
    const before = await this.settings();
    const now = this.d.now();
    const next: WsTicketSettings = {
      mode: input.mode,
      monitorUntil: input.mode === 'monitor' ? new Date(now.getTime() + input.monitorHours! * HOUR_MS).toISOString() : null,
      ttlSeconds: input.ttlSeconds ?? before.ttlSeconds,
      perAppPerHour: input.perAppPerHour ?? before.perAppPerHour,
      ownerPerHour: input.ownerPerHour ?? before.ownerPerHour,
    };
    await this.settingsCol().updateOne({ _id: WS_TICKET_SETTING }, { $set: { value: next, updated_at: now, updated_by: actorId } }, { upsert: true });
    this.settingsCache = null;
    await this.d.audit.append({
      actorType: 'owner',
      actorId,
      action: 'rtc.ws_ticket.settings_updated',
      targetType: 'rtc_ws_ticket',
      targetId: WS_TICKET_SETTING,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { before: { mode: before.mode, ttlSeconds: before.ttlSeconds }, after: { mode: next.mode, monitorUntil: next.monitorUntil, ttlSeconds: next.ttlSeconds, perAppPerHour: next.perAppPerHour, ownerPerHour: next.ownerPerHour } },
    });
    return next;
  }

  /** The mode in force now: a monitor window that has passed behaves as enforce (no write needed). */
  private modeNow(s: WsTicketSettings): 'enforce' | 'monitor' {
    if (s.mode !== 'monitor') return 'enforce';
    const until = s.monitorUntil ? Date.parse(s.monitorUntil) : NaN;
    return Number.isFinite(until) && until > this.d.now().getTime() ? 'monitor' : 'enforce';
  }

  async view() {
    const s = await this.settings();
    return { ...s, effectiveMode: this.modeNow(s), counters: this.counters() };
  }

  // ------------------------------------------------------------------------ issuing

  /** Loads and checks the subject; the same rule is applied again at upgrade time. */
  private async subject(sub: WsSubject): Promise<{ ok: true; endpoint: EndpointDoc; appId: string | null; subjectId: string } | { ok: false; reason: string }> {
    const eps = this.d.store.col<EndpointDoc>('sip_endpoints');
    if (sub.kind === 'owner_endpoint') {
      const ep = await eps.findOne({ _id: sub.endpointId });
      if (!ep) return { ok: false, reason: 'endpoint not found' };
      if (!ep.enabled) return { ok: false, reason: 'endpoint disabled' };
      if (ep.webrtc !== true) return { ok: false, reason: 'webrtc not enabled' };
      if (ep.app_id) return { ok: false, reason: 'application endpoint' };
      return { ok: true, endpoint: ep, appId: null, subjectId: ep._id };
    }
    const va = await this.d.store.col<VoiceAccountRow>('voice_accounts').findOne({ _id: sub.voiceAccountId, app_id: sub.appId });
    if (!va) return { ok: false, reason: 'voice account not found' };
    if (!va.desired_enabled) return { ok: false, reason: 'voice account disabled' };
    if (va.state !== 'active') return { ok: false, reason: 'voice account not active' };
    const app = await this.d.store.col<ApplicationDoc>('applications').findOne({ _id: va.app_id });
    if (!app || app.status !== 'active') return { ok: false, reason: 'application not active' };
    try {
      await this.d.tenantUsable(app, va.tenant_id);
    } catch {
      return { ok: false, reason: 'tenant not usable' };
    }
    const ep = await eps.findOne({ _id: va.endpoint_id });
    if (!ep || !ep.enabled) return { ok: false, reason: 'endpoint disabled' };
    if (ep.webrtc !== true) return { ok: false, reason: 'webrtc not enabled' };
    return { ok: true, endpoint: ep, appId: va.app_id, subjectId: va._id };
  }

  async issue(sub: WsSubject, o: { boundIp: string | null }): Promise<WsTicketView> {
    const s = await this.settings();
    const now = this.d.now();
    const wss = await this.d.wss();
    if (!wss) throw new RtcError(503, 'webrtc_unavailable', 'no public address or hostname is known for WebRTC signalling');
    const subj = await this.subject(sub);
    if (!subj.ok) throw new RtcError(sub.kind === 'owner_endpoint' && subj.reason === 'endpoint not found' ? 404 : 422, sub.kind === 'owner_endpoint' && subj.reason === 'endpoint not found' ? 'not_found' : 'validation_failed', `no WebSocket ticket can be issued: ${subj.reason}`);
    // Issuance cap per application (and for the owner) in a rolling hour.
    const since = new Date(now.getTime() - HOUR_MS);
    const issued = await this.tickets().countDocuments({ app_id: subj.appId, issued_at: { $gte: since } });
    const cap = subj.appId ? s.perAppPerHour : s.ownerPerHour;
    if (issued >= cap) throw new RtcError(429, 'rate_limited', 'too many WebSocket tickets were issued in the last hour', { retryAfter: 60 });
    // One identity needs one connection at a time: a burst cap per subject stops a single voice account from hoarding the shared connection slots.
    const burst = await this.tickets().countDocuments({ subject_id: subj.subjectId, issued_at: { $gte: new Date(now.getTime() - 60_000) } });
    if (burst >= SUBJECT_BURST_PER_MINUTE) throw new RtcError(429, 'rate_limited', 'too many WebSocket tickets for this account in the last minute', { retryAfter: 30 });
    const ticket = newWsTicket();
    const expires = new Date(now.getTime() + s.ttlSeconds * 1000);
    await this.tickets().insertOne({
      _id: sha256hex(ticket),
      subject_kind: sub.kind,
      subject_id: subj.subjectId,
      endpoint_username: subj.endpoint.username,
      app_id: subj.appId,
      bound_ip: o.boundIp,
      issued_at: now,
      expires_at: expires,
      used_at: null,
      used_ip: null,
    });
    return { ticket, url: `${wss.url}?bzt=${ticket}`, expiresAt: expires.toISOString(), ttlSeconds: s.ttlSeconds };
  }

  /** Deletes unused tickets of a subject that was disabled or removed (an open WebSocket is not cut: see SECURITY.md). */
  async revokeFor(f: { appId?: string; voiceAccountId?: string; endpointId?: string }): Promise<number> {
    const or: Record<string, unknown>[] = [];
    if (f.appId) or.push({ app_id: f.appId });
    if (f.voiceAccountId) or.push({ subject_id: f.voiceAccountId });
    if (f.endpointId) {
      or.push({ subject_id: f.endpointId });
      const ep = await this.d.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: f.endpointId });
      if (ep) or.push({ endpoint_username: ep.username });
    }
    if (!or.length) return 0;
    const r = await this.tickets().deleteMany({ used_at: null, $or: or });
    return r.deletedCount ?? 0;
  }

  // ------------------------------------------------------------------------ the nginx auth_request decision

  private noteFailure(ip: string): void {
    const key = clientKey(ip);
    const t = this.d.now().getTime();
    let f = this.failures.get(key);
    if (!f) {
      if (this.failures.size >= MAX_KEYS) {
        const oldest = this.failures.keys().next().value;
        if (oldest !== undefined) this.failures.delete(oldest);
      }
      f = { at: [], lockedUntil: 0 };
      this.failures.set(key, f);
    }
    f.at = f.at.filter((x) => t - x < FAIL_WINDOW_MS);
    f.at.push(t);
    if (f.at.length >= FAIL_LIMIT && f.lockedUntil <= t) {
      f.lockedUntil = t + LOCK_MS;
      f.at = [];
      const p = this.recordLockout(ip, key, new Date(f.lockedUntil)).finally(() => this.pendingBookkeeping.delete(p));
      this.pendingBookkeeping.add(p);
    }
  }

  private readonly pendingBookkeeping = new Set<Promise<void>>();

  /** Resolves when the lockout bookkeeping started so far (ban row, audit entry) has been written. */
  async flush(): Promise<void> {
    await Promise.all([...this.pendingBookkeeping]);
  }

  private async recordLockout(ip: string, key: string, until: Date): Promise<void> {
    try {
      const now = this.d.now();
      const ban: SecurityBanDoc = { _id: randomUUID(), ip: key, source: 'ws_auth', state: 'active', banned_at: now, until, released_at: null, reason: 'too many refused WebSocket tickets', by: 'system' };
      await this.d.store.col<SecurityBanDoc>('security_bans').insertOne(ban);
      await this.d.audit.append({ actorType: 'system', action: 'rtc.ws_auth.locked', targetType: 'ip', targetId: key, result: 'denied', ip, details: { until: until.toISOString(), failures: FAIL_LIMIT } });
    } catch {
      /* bookkeeping only: the in-memory lock is what counts */
    }
  }

  private isLocked(ip: string): boolean {
    const f = this.failures.get(clientKey(ip));
    return !!f && f.lockedUntil > this.d.now().getTime();
  }

  /** Decision for one upgrade request: 204 let it through, 401 no valid ticket, 403 refused (locked address or subject not allowed). */
  async authorize(h: { originalUri: string | undefined; clientIp: string | undefined }): Promise<204 | 401 | 403> {
    const done = (code: 204 | 401 | 403): 204 | 401 | 403 => {
      if (code === 204) this.c.ok++;
      else if (code === 401) this.c.denied401++;
      else this.c.denied403++;
      return code;
    };
    const ip = h.clientIp && isIP(h.clientIp) ? h.clientIp : undefined;
    if (!ip) return done(403);
    // The lock only sheds load from an address that keeps sending bad requests: a fresh valid ticket (256 random bits) still passes,
    // so one bad client behind a shared NAT address cannot block everybody else.
    const locked = this.isLocked(ip);

    let ticket: string | undefined;
    try {
      ticket = new URL(h.originalUri ?? '', 'http://x').searchParams.getAll('bzt')[0];
    } catch {
      ticket = undefined;
    }
    const settings = await this.settings();
    if (locked && (!ticket || !WS_TICKET_RE.test(ticket))) return done(403);
    if (!ticket) {
      if (this.modeNow(settings) === 'monitor') {
        this.c.unticketed++;
        this.c.ok++;
        return 204;
      }
      this.noteFailure(ip);
      return done(401);
    }
    if (!WS_TICKET_RE.test(ticket)) {
      this.noteFailure(ip);
      return done(401);
    }
    const now = this.d.now();
    // A presenter from another address must not burn a ticket that is bound to one address.
    const peek = await this.tickets().findOne({ _id: sha256hex(ticket), used_at: null, expires_at: { $gt: now } }, { projection: { bound_ip: 1 } });
    if (peek?.bound_ip && clientKey(peek.bound_ip) !== clientKey(ip)) {
      if (locked) return done(403);
      this.noteFailure(ip);
      return done(401);
    }
    const doc = await this.tickets().findOneAndUpdate({ _id: sha256hex(ticket), used_at: null, expires_at: { $gt: now } }, { $set: { used_at: now, used_ip: ip } }, { returnDocument: 'before' });
    if (!doc) {
      if (locked) return done(403);
      this.noteFailure(ip);
      return done(401);
    }
    if (doc.bound_ip && clientKey(doc.bound_ip) !== clientKey(ip)) {
      if (locked) return done(403);
      this.noteFailure(ip);
      return done(401);
    }
    const sub: WsSubject = doc.subject_kind === 'owner_endpoint' ? { kind: 'owner_endpoint', endpointId: doc.subject_id } : { kind: 'voice_account', appId: doc.app_id ?? '', voiceAccountId: doc.subject_id };
    let verdict: Awaited<ReturnType<WsTicketService['subject']>>;
    try {
      verdict = await this.subject(sub);
    } catch {
      return done(403);
    }
    return done(verdict.ok ? 204 : 403);
  }
}
