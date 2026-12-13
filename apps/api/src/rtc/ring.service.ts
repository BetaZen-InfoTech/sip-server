import { createHash, randomBytes } from 'node:crypto';
import type { ApplicationDoc, RequestMeta } from '../apps/application.service';
import { afterCursor, decodeCursor, encodeCursor, type Page } from '../apps/paging';
import type { PolicyService } from '../apps/policy.service';
import { TenancyError, type TenancyService, type VoiceAccountDoc } from '../apps/tenancy.service';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { eventView, isFinal, type CallEventDoc, type CallSessionDoc } from '../telephony/call-model';
import type { EndpointDoc } from '../telephony/sip.service';
import { RtcError, type IceGrant, type PushSender, type PushTarget, type RtcProvider } from './contracts';
import type { DeviceService } from './device.service';
import {
  AnswerCallInput,
  DELIBERATE_CAUSES,
  MAX_REJOINS,
  RejectCallInput,
  isRingActive,
  publicRingView,
  ringSessionView,
  type RingCoordinator,
  type RingEndCause,
  type RingOutcome,
  type RingPolicySnapshot,
  type RingSessionDoc,
  type RingSessionView,
  type RingState,
} from './ring-model';

/** The part of CallRuntime that the ring service calls (kept narrow so tests can use the real one or a fake). */
export interface RingRuntime {
  isConnected(): boolean;
  hasLiveSession(sid: string): boolean;
  ringClaimed(sid: string, c: { voiceAccountId: string; deviceId: string | null; joinExpiresAt: Date }): Promise<void>;
  ringRejected(sid: string, reason: 'busy' | 'declined', outcome: 'fallback' | 'missed'): Promise<void>;
  rejoinIssued(sid: string, joinExpiresAt: Date): Promise<void>;
}

export const JOIN_HEADER_NAME = 'X-BZ-Join';
export const JOIN_EXTENSION_NAME = 'bzjoin';

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** bzj_ + 32 random bytes in base64url (43 characters). Only its sha256 is stored. */
export const newJoinToken = (): string => `bzj_${randomBytes(32).toString('base64url')}`;
export const hashJoinToken = sha256;

const notFound = (what: string) => new TenancyError(404, 'not_found', `${what} not found`);
const SWEEP_AFTER_MS = 30_000;

export interface MediaSession {
  callId: string;
  state: 'claimed' | 'connected' | 'reconnecting';
  join: { token: string; header: 'X-BZ-Join'; extension: 'bzjoin'; expiresAt: string };
  sip: { wssUrl: string | null; domain: string; username: string; extension: string; certificateTrusted: boolean };
  iceServers: IceGrant['iceServers'];
  iceTransportPolicy: 'all' | 'relay';
  credentialsExpireAt: string;
  /** Phase 13: single-use WebSocket ticket; connect to `wsTicket.url`. Absent when WebRTC is not available. */
  wsTicket?: { ticket: string; url: string; expiresAt: string; ttlSeconds: number };
}

/** Issues WebSocket tickets (WsTicketService). */
export interface RingTicketIssuer {
  issue(sub: { kind: 'voice_account'; appId: string; voiceAccountId: string }, o: { boundIp: string | null }): Promise<{ ticket: string; url: string; expiresAt: string; ttlSeconds: number }>;
}

/**
 * Ring sessions (RTC-02): the atomic first-answer claim, one-time join tokens, timeouts, fallback and
 * reconnection. Every transition is a conditional update on `{ _id, state: <expected> }`, so a claim
 * racing a timeout, a cancel or another claim has exactly one winner.
 */
export class RingService implements RingCoordinator {
  constructor(
    private readonly deps: {
      store: Store;
      audit: AuditLog;
      now: () => Date;
      tenancy: TenancyService;
      policies: PolicyService;
      devices: DeviceService;
      rtc: RtcProvider;
      push: PushSender;
      runtime: () => RingRuntime;
      log?: (level: 'warn' | 'error', msg: string) => void;
    },
  ) {}

  private tickets: RingTicketIssuer | null = null;
  useTickets(t: RingTicketIssuer): void {
    this.tickets = t;
  }

  private rings() {
    return this.deps.store.col<RingSessionDoc>('ring_sessions');
  }
  private sessions() {
    return this.deps.store.col<CallSessionDoc>('call_sessions');
  }
  private warn(msg: string) {
    this.deps.log?.('warn', msg);
  }

  // ------------------------------------------------------------------------ runtime coordinator

  async planIncoming(doc: CallSessionDoc, calleeUsername: string): Promise<RingPolicySnapshot | null> {
    try {
      if (!doc.app_id) return null;
      const target = await this.targetOf(doc.app_id, calleeUsername);
      if (!target || target.va.incoming_mode !== 'claim' || !target.va.desired_enabled) return null;
      if (!(await this.deps.tenancy.isAccountUsable(target.va))) return null;
      const { ring } = await this.deps.policies.get(doc.app_id);
      if (!ring.enabled) return null;
      return { ringTimeoutSec: ring.ringTimeoutSec, joinTimeoutSec: ring.joinTimeoutSec, reconnectSec: ring.reconnectSec, fallback: ring.fallback, directPush: ring.directPush, pushTargets: ring.pushTargets };
    } catch (err) {
      this.warn(`ring planning failed for ${doc._id}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private async targetOf(appId: string, username: string): Promise<{ va: VoiceAccountDoc; ep: EndpointDoc } | null> {
    const ep = await this.deps.store.col<EndpointDoc>('sip_endpoints').findOne({ username });
    if (!ep || ep.app_id !== appId) return null;
    const va = await this.deps.store.col<VoiceAccountDoc>('voice_accounts').findOne({ endpoint_id: ep._id, app_id: appId });
    return va ? { va, ep } : null;
  }

  async open(doc: CallSessionDoc, policy: RingPolicySnapshot, targetUsername?: string, o: { replaceConnected?: boolean } = {}): Promise<{ expiresAt: Date; targetVoiceAccountId: string }> {
    const username = targetUsername ?? doc.endpoint_usernames[0] ?? '';
    const target = doc.app_id ? await this.targetOf(doc.app_id, username) : null;
    if (!doc.app_id || !target) throw new Error('the ring target is not a voice account of the call owner');
    const now = this.deps.now();
    const row: RingSessionDoc = {
      _id: doc._id,
      app_id: doc.app_id,
      tenant_id: target.va.tenant_id, // the callee's tenant, not the caller's: claims and pushes are scoped to it
      target_voice_account_id: target.va._id,
      from: doc.from,
      did: doc.did,
      state: 'ringing',
      end_cause: null,
      policy: { ring_timeout_s: policy.ringTimeoutSec, join_timeout_s: policy.joinTimeoutSec, reconnect_s: policy.reconnectSec, fallback: policy.fallback, direct_push: policy.directPush, push_targets: policy.pushTargets },
      offered_at: now,
      expires_at: new Date(now.getTime() + policy.ringTimeoutSec * 1000),
      claim: null,
      join: null,
      connected_at: null,
      reconnect_deadline: null,
      reconnects: 0,
      push: { sent: 0, failed: 0, cancel_sent: 0 },
      ended_at: null,
      version: 1,
      created_at: now,
      updated_at: now,
    };
    try {
      await this.rings().insertOne(row);
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      const existing = await this.rings().findOne({ _id: doc._id });
      // A handover may offer the same call again after an earlier offer ended unanswered: the finished row is replaced.
      // A managed call whose earlier agent left (row still 'connected') may offer again as well, when the runtime says that
      // agent is no longer on the call (their rejoin token and reconnect window belong to the row). A 'reconnecting' row is
      // never replaced: the call runtime holds the call on music with a reconnect timer that only the rejoin or its deadline may end.
      if (targetUsername && existing && (!isRingActive(existing.state) || (existing.state === 'connected' && o.replaceConnected === true))) {
        const swapped = await this.rings().replaceOne({ _id: doc._id, state: existing.state, version: existing.version }, row);
        if (swapped.modifiedCount === 1) {
          if (policy.directPush) void this.pushIncoming(row).catch((e) => this.warn(`direct push for ${row._id}: ${String(e)}`));
          return { expiresAt: row.expires_at, targetVoiceAccountId: row.target_voice_account_id };
        }
      }
      return { expiresAt: existing?.expires_at ?? row.expires_at, targetVoiceAccountId: existing?.target_voice_account_id ?? row.target_voice_account_id };
    }
    if (policy.directPush) void this.pushIncoming(row).catch((e) => this.warn(`direct push for ${row._id}: ${String(e)}`));
    return { expiresAt: row.expires_at, targetVoiceAccountId: row.target_voice_account_id };
  }

  /** Optional direct push (owner-provided FCM/APNs credentials). Never required for a call to ring. */
  private async pushIncoming(row: RingSessionDoc): Promise<void> {
    const targets = await this.deps.devices.targetsFor(row.app_id, row.tenant_id, row.target_voice_account_id, row.policy.push_targets);
    if (!targets.length) return;
    const results = await this.deps.push.send(
      row.app_id,
      targets,
      { type: 'bz.incoming_call', callId: row._id, applicationId: row.app_id, tenantId: row.tenant_id, voiceAccountId: row.target_voice_account_id, from: row.from, did: row.did, expiresAt: row.expires_at.toISOString() },
      row.policy.ring_timeout_s,
    );
    for (const r of results) await this.deps.devices.markPushResult(r).catch(() => undefined);
    const sent = results.filter((r) => r.ok).length;
    await this.rings().updateOne({ _id: row._id }, { $inc: { 'push.sent': sent, 'push.failed': results.length - sent } });
    // The offer may have ended while this push was on its way (its own cancel push then went out first): cancel again.
    const now = await this.rings().findOne({ _id: row._id });
    if (!now || sent === 0) return;
    // A replacement is told apart by its offer time only: the version also moves on every claim, expiry or end of this offer.
    if (now.offered_at.getTime() !== row.offered_at.getTime()) {
      // A handover re-offer replaced the row (same _id) while this push was on its way: the devices that got the stale
      // incoming push are cancelled; the new offer is left alone, and a device it also targets keeps ringing for it.
      const keep = new Set((await this.deps.devices.targetsFor(now.app_id, now.tenant_id, now.target_voice_account_id, now.policy.push_targets).catch(() => [])).map((t) => t.deviceId));
      const stale = targets.filter((t) => !keep.has(t.deviceId));
      if (stale.length) await this.pushCancel(row, 'superseded', null, stale);
      return;
    }
    if (now.state !== 'ringing') await this.pushCancel(now, now.end_cause ?? (now.claim ? 'answered_elsewhere' : 'call_ended'), now.claim?.device_id ?? null);
  }

  private async pushCancel(row: RingSessionDoc, reason: string, exceptDeviceId: string | null = null, only?: PushTarget[]): Promise<void> {
    if (!row.policy.direct_push) return;
    try {
      const targets = (only ?? (await this.deps.devices.targetsFor(row.app_id, row.tenant_id, row.target_voice_account_id, row.policy.push_targets))).filter((t) => t.deviceId !== exceptDeviceId);
      if (!targets.length) return;
      const results = await this.deps.push.send(row.app_id, targets, { type: 'bz.call_cancelled', callId: row._id, applicationId: row.app_id, reason }, 30);
      for (const r of results) await this.deps.devices.markPushResult(r).catch(() => undefined);
      await this.rings().updateOne({ _id: row._id }, { $inc: { 'push.cancel_sent': results.filter((r) => r.ok).length } });
    } catch (err) {
      this.warn(`cancel push for ${row._id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** ringing -> fallback | missed. Exactly one caller wins. */
  private async endUnanswered(sid: string, from: RingState, cause: RingEndCause): Promise<RingOutcome> {
    const row = await this.rings().findOne({ _id: sid });
    if (!row || row.state !== from) return 'noop';
    if (from === 'claimed' && row.join?.used) return 'noop';
    const fallback = row.policy.fallback === 'sip';
    const now = this.deps.now();
    const won = await this.rings().findOneAndUpdate(
      { _id: sid, state: from },
      { $set: { state: fallback ? 'fallback' : 'missed', end_cause: cause, ...(fallback ? {} : { ended_at: now }), updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (!won) return 'noop';
    void this.pushCancel(won, cause === 'timeout' ? 'timeout' : cause);
    return fallback ? 'fallback' : 'missed';
  }

  expire(sid: string): Promise<RingOutcome> {
    return this.endUnanswered(sid, 'ringing', 'timeout');
  }

  joinExpired(sid: string): Promise<RingOutcome> {
    return this.endUnanswered(sid, 'claimed', 'join_timeout');
  }

  async consumeJoin(username: string, tokenHash: string): Promise<{ sessionId: string; mode: 'first' | 'rejoin'; voiceAccountId: string; deviceId: string | null } | null> {
    const row = await this.rings().findOne({ 'join.token_hash': tokenHash });
    const now = this.deps.now();
    if (!row || !row.claim || !row.join || row.join.used || row.join.expires_at.getTime() <= now.getTime()) return null;
    if (row.state !== 'claimed' && row.state !== 'connected' && row.state !== 'reconnecting') return null;
    const va = await this.deps.store.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: row.claim.voice_account_id, app_id: row.app_id });
    if (!va || !va.desired_enabled) return null;
    const ep = await this.deps.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: va.endpoint_id });
    if (!ep || ep.username !== username || !ep.enabled) return null;
    if (!(await this.deps.tenancy.isAccountUsable(va))) return null;
    if (row.claim.device_id) {
      const d = await this.deps.store.col<{ _id: string; state: string }>('devices').findOne({ _id: row.claim.device_id, app_id: row.app_id });
      if (!d || d.state !== 'active') return null;
    }
    return { sessionId: row._id, mode: row.state === 'claimed' ? 'first' : 'rejoin', voiceAccountId: va._id, deviceId: row.claim.device_id };
  }

  async connected(sid: string, _legId: string, tokenHash: string): Promise<boolean> {
    const now = this.deps.now();
    const before = await this.rings().findOneAndUpdate(
      { _id: sid, 'join.token_hash': tokenHash, 'join.used': false, 'join.expires_at': { $gt: now }, state: { $in: ['claimed', 'connected', 'reconnecting'] } },
      { $set: { state: 'connected', 'join.used': true, 'join.used_at': now, reconnect_deadline: null, updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'before' },
    );
    if (!before) return false;
    if (before.connected_at === null) await this.rings().updateOne({ _id: sid }, { $set: { connected_at: now } });
    else await this.rings().updateOne({ _id: sid }, { $inc: { reconnects: 1 } });
    return true;
  }

  /**
   * The device dropped its join INVITE before the call was touched: a first join goes back to `claimed` with its token
   * usable again, so a retry inside the join window still connects. Returns the join deadline, or null (nothing restored).
   */
  async joinRetry(sid: string, tokenHash: string): Promise<Date | null> {
    const now = this.deps.now();
    const won = await this.rings().findOneAndUpdate(
      { _id: sid, 'join.token_hash': tokenHash, 'join.used': true, state: 'connected', reconnects: 0, 'join.expires_at': { $gt: now } },
      { $set: { state: 'claimed', 'join.used': false, 'join.used_at': null, connected_at: null, updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    return won?.join?.expires_at ?? null;
  }

  async legLost(sid: string, cause: number | null): Promise<{ reconnectUntil: Date } | null> {
    if (cause !== null && DELIBERATE_CAUSES.includes(cause)) return null;
    const row = await this.rings().findOne({ _id: sid });
    if (!row || row.state !== 'connected' || row.policy.reconnect_s <= 0) return null;
    const now = this.deps.now();
    const until = new Date(now.getTime() + row.policy.reconnect_s * 1000);
    const won = await this.rings().findOneAndUpdate({ _id: sid, state: 'connected' }, { $set: { state: 'reconnecting', reconnect_deadline: until, updated_at: now }, $inc: { version: 1 } }, { returnDocument: 'after' });
    return won ? { reconnectUntil: until } : null;
  }

  async reconnectExpired(sid: string): Promise<boolean> {
    const now = this.deps.now();
    const won = await this.rings().findOneAndUpdate(
      { _id: sid, state: 'reconnecting' },
      { $set: { state: 'completed', end_cause: 'agent_lost', ended_at: now, updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    return won !== null;
  }

  async callEnded(doc: CallSessionDoc): Promise<void> {
    const row = await this.rings().findOne({ _id: doc._id });
    if (!row || !(isRingActive(row.state) || row.state === 'fallback')) return;
    const unanswered = row.state === 'ringing' || row.state === 'claimed';
    const state: RingState = row.state === 'fallback' ? (doc.answered_at ? 'completed' : 'failed') : unanswered ? (doc.end_reason === 'canceled' ? 'cancelled' : 'failed') : 'completed';
    const lost = doc.end_reason === 'runtime_lost' || doc.end_reason === 'asterisk_restart';
    const cause: RingEndCause = unanswered ? (doc.end_reason === 'canceled' ? 'caller_hangup' : doc.hangup_text === 'setup failed' ? 'setup_failed' : 'runtime_lost') : lost ? 'runtime_lost' : 'call_ended';
    const now = this.deps.now();
    const won = await this.rings().findOneAndUpdate(
      { _id: doc._id, state: row.state },
      { $set: { state, end_cause: cause, ended_at: now, updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (won && unanswered) void this.pushCancel(won, state === 'cancelled' ? 'caller_hangup' : 'call_ended', won.claim?.device_id ?? null);
  }

  async live(): Promise<Array<{ sessionId: string; state: 'ringing' | 'claimed' | 'reconnecting'; deadline: Date }>> {
    const rows = await this.rings().find({ state: { $in: ['ringing', 'claimed', 'reconnecting'] } }).toArray();
    const out: Array<{ sessionId: string; state: 'ringing' | 'claimed' | 'reconnecting'; deadline: Date }> = [];
    for (const r of rows) {
      const deadline = r.state === 'ringing' ? r.expires_at : r.state === 'claimed' ? r.join?.expires_at : r.reconnect_deadline;
      if (deadline) out.push({ sessionId: r._id, state: r.state as 'ringing' | 'claimed' | 'reconnecting', deadline });
    }
    return out;
  }

  async sweep(): Promise<void> {
    const cutoff = new Date(this.deps.now().getTime() - SWEEP_AFTER_MS);
    const rows = await this.rings().find({ state: { $in: ['ringing', 'claimed', 'connected', 'reconnecting', 'fallback'] }, updated_at: { $lt: cutoff } }, { limit: 200 }).toArray();
    for (const r of rows) {
      const s = await this.sessions().findOne({ _id: r._id });
      if (s && !isFinal(s.state)) continue;
      const now = this.deps.now();
      await this.rings().updateOne(
        { _id: r._id, state: r.state },
        { $set: { state: r.state === 'connected' || r.state === 'reconnecting' || r.state === 'fallback' ? 'completed' : 'failed', end_cause: 'runtime_lost', ended_at: now, updated_at: now }, $inc: { version: 1 } },
      );
    }
  }

  // ------------------------------------------------------------------------ application API

  /** The call and its ring row of this application; a foreign or unknown call is a 404. */
  private async ownedCall(app: ApplicationDoc, callId: string): Promise<{ session: CallSessionDoc; ring: RingSessionDoc | null }> {
    const session = await this.sessions().findOne({ _id: callId, app_id: app._id });
    if (!session) throw notFound('call');
    return { session, ring: await this.rings().findOne({ _id: callId, app_id: app._id }) };
  }

  private requireRuntime(callId: string, ring: RingSessionDoc): RingRuntime {
    const rt = this.deps.runtime();
    if (!rt.isConnected()) throw new TenancyError(503, 'runtime_unavailable', 'the call runtime is not connected to Asterisk');
    if (!rt.hasLiveSession(callId)) throw this.inactive(ring);
    return rt;
  }

  private inactive(ring: RingSessionDoc | null): TenancyError {
    return new TenancyError(409, 'ring_not_active', 'this call is not ringing for an answer any more', { state: ring?.state ?? null, endCause: ring?.end_cause ?? null });
  }

  private lost(ring: RingSessionDoc): TenancyError {
    if (ring.state === 'claimed' || ring.state === 'connected' || ring.state === 'reconnecting') {
      return new TenancyError(409, 'already_answered', 'another device already answered this call', {
        state: ring.state,
        answeredBy: ring.claim ? { voiceAccountId: ring.claim.voice_account_id, deviceId: ring.claim.device_id } : null,
      });
    }
    return this.inactive(ring);
  }

  /** The claimant must be an application voice account that may take this call (and its device, when given). */
  private async eligible(app: ApplicationDoc, session: CallSessionDoc, input: AnswerCallInput, ring: RingSessionDoc | null = null): Promise<{ va: VoiceAccountDoc; ep: EndpointDoc }> {
    const { tenancy, devices } = this.deps;
    const va = await tenancy.getAccountDoc(app._id, input.voiceAccountId); // foreign id: 404
    await tenancy.usableTenant(app, va.tenant_id);
    if (!va.desired_enabled) throw new TenancyError(409, 'voice_account_disabled', 'the voice account is disabled');
    if (va.state !== 'active') throw new TenancyError(409, 'voice_account_not_ready', 'the voice account is not active yet; the owner has to apply the SIP configuration');
    const callTenant = ring?.tenant_id ?? session.tenant_id;
    if (callTenant && va.tenant_id !== callTenant) throw new TenancyError(403, 'not_eligible', 'this voice account belongs to another tenant than the call');
    if (input.deviceId) {
      const d = await devices.getDoc(app._id, input.deviceId); // foreign id: 404
      if (d.state === 'revoked') throw new TenancyError(409, 'device_revoked', 'this device was revoked');
      if (d.voice_account_id !== va._id) throw new TenancyError(403, 'not_eligible', 'this device does not belong to the voice account');
    }
    const ep = await tenancy.endpointOf(va);
    if (!ep) throw notFound('endpoint');
    return { va, ep };
  }

  private async media(app: ApplicationDoc, callId: string, state: MediaSession['state'], va: VoiceAccountDoc, ep: EndpointDoc, token: string, joinExpiresAt: Date): Promise<MediaSession> {
    const { rtc, tenancy } = this.deps;
    let grant: IceGrant | null = null;
    let wss: Awaited<ReturnType<RtcProvider['wss']>> = null;
    try {
      if (await rtc.enabled()) {
        grant = await rtc.issue({ kind: 'voice_account', id: va._id }, { appId: app._id });
        wss = await rtc.wss();
      }
    } catch (err) {
      if (!(err instanceof RtcError)) throw err; // WebRTC went away between the two calls: plain SIP join still works
      grant = null;
      wss = null;
    }
    const domain = wss?.domain ?? (await tenancy.connectionDetails()).domain ?? '';
    let wsTicket: MediaSession['wsTicket'];
    if (wss && this.tickets) {
      try {
        wsTicket = await this.tickets.issue({ kind: 'voice_account', appId: app._id, voiceAccountId: va._id }, { boundIp: null });
      } catch (err) {
        if (!(err instanceof RtcError)) throw err; // the ticket policy refused: the device sees no ticket and the connection is refused, never silently allowed
      }
    }
    return {
      callId,
      state,
      join: { token, header: JOIN_HEADER_NAME, extension: JOIN_EXTENSION_NAME, expiresAt: joinExpiresAt.toISOString() },
      sip: { wssUrl: wss?.url ?? null, domain, username: ep.username, extension: ep.extension, certificateTrusted: wss?.certificateTrusted ?? false },
      iceServers: grant?.iceServers ?? [],
      iceTransportPolicy: grant?.iceTransportPolicy ?? 'all',
      credentialsExpireAt: grant?.expiresAt ?? joinExpiresAt.toISOString(),
      ...(wsTicket ? { wsTicket } : {}),
    };
  }

  /** The first answer wins: one atomic update; a repeat by the same claimant gets a fresh token. */
  async claim(app: ApplicationDoc, callId: string, raw: unknown, meta: RequestMeta = {}): Promise<MediaSession> {
    const input = AnswerCallInput.parse(raw);
    const { session, ring } = await this.ownedCall(app, callId);
    if (!ring) throw this.inactive(null);
    const { va, ep } = await this.eligible(app, session, input, ring);
    const rt = this.requireRuntime(callId, ring);
    const now = this.deps.now();
    const token = newJoinToken();
    const hash = sha256(token);
    const deviceId = input.deviceId ?? null;
    const joinExpires = new Date(now.getTime() + ring.policy.join_timeout_s * 1000);

    const won = await this.rings().findOneAndUpdate(
      { _id: callId, app_id: app._id, state: 'ringing', expires_at: { $gt: now } },
      {
        $set: {
          state: 'claimed',
          claim: { voice_account_id: va._id, device_id: deviceId, claimed_at: now, attempt: 1 },
          join: { token_hash: hash, expires_at: joinExpires, used: false, used_at: null },
          updated_at: now,
        },
        $inc: { version: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!won) {
      // Same claimant asking again while the join is still unused: a new token, the old one stops working.
      const again = await this.rings().findOneAndUpdate(
        { _id: callId, app_id: app._id, state: 'claimed', 'claim.voice_account_id': va._id, 'claim.device_id': deviceId, 'join.used': false, 'join.expires_at': { $gt: now } },
        { $set: { 'join.token_hash': hash, updated_at: now }, $inc: { version: 1, 'claim.attempt': 1 } },
        { returnDocument: 'after' },
      );
      if (again) return this.media(app, callId, 'claimed', va, ep, token, again.join!.expires_at);
      throw this.lost((await this.rings().findOne({ _id: callId, app_id: app._id })) ?? ring);
    }
    try {
      await rt.ringClaimed(callId, { voiceAccountId: va._id, deviceId, joinExpiresAt: joinExpires });
    } catch (err) {
      await this.rings().updateOne({ _id: callId, state: 'claimed', 'join.token_hash': hash }, { $set: { state: 'ringing', claim: null, join: null, updated_at: this.deps.now() } });
      if (err instanceof TenancyError) throw err;
      const code = (err as { code?: string }).code;
      if (code === 'call_state_changed' || code === 'not_found') throw this.inactive(await this.rings().findOne({ _id: callId }));
      throw new TenancyError(503, 'runtime_unavailable', 'the call runtime could not take the answer');
    }
    await this.deps.audit.append({ actorType: 'application', actorId: app._id, action: 'calls.answer.claimed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'call', targetId: callId, details: { voiceAccountId: va._id, deviceId, attempt: 1 } });
    if (deviceId) await this.deps.store.col('devices').updateOne({ _id: deviceId as never, app_id: app._id }, { $set: { last_seen_at: now } });
    void this.pushCancel(won, 'answered_elsewhere', deviceId);
    return this.media(app, callId, 'claimed', va, ep, token, joinExpires);
  }

  /** The application declines the offer: ringing -> fallback | missed. */
  async reject(app: ApplicationDoc, callId: string, raw: unknown, meta: RequestMeta = {}): Promise<void> {
    const input = RejectCallInput.parse(raw);
    const { ring } = await this.ownedCall(app, callId);
    if (!ring) throw this.inactive(null);
    const rt = this.requireRuntime(callId, ring);
    const fallback = ring.policy.fallback === 'sip';
    const now = this.deps.now();
    const won = await this.rings().findOneAndUpdate(
      { _id: callId, app_id: app._id, state: 'ringing' },
      { $set: { state: fallback ? 'fallback' : 'missed', end_cause: 'rejected', ...(fallback ? {} : { ended_at: now }), updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (!won) throw this.lost((await this.rings().findOne({ _id: callId, app_id: app._id })) ?? ring);
    await rt.ringRejected(callId, input.reason, fallback ? 'fallback' : 'missed');
    await this.deps.audit.append({ actorType: 'application', actorId: app._id, action: 'calls.reject', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'call', targetId: callId, details: { reason: input.reason, fallback } });
    void this.pushCancel(won, 'rejected');
  }

  /** The connected agent (or the one whose connection dropped) asks for a new join token. */
  async rejoin(app: ApplicationDoc, callId: string, raw: unknown, meta: RequestMeta = {}): Promise<MediaSession> {
    const input = AnswerCallInput.parse(raw);
    const { session, ring } = await this.ownedCall(app, callId);
    if (!ring) throw this.inactive(null);
    const { va, ep } = await this.eligible(app, session, input, ring);
    const rt = this.requireRuntime(callId, ring);
    if (ring.state !== 'connected' && ring.state !== 'reconnecting') throw this.lost(ring);
    if (!ring.claim || ring.claim.voice_account_id !== va._id) throw new TenancyError(403, 'not_eligible', 'only the voice account that answered this call can rejoin it');
    if (ring.reconnects >= MAX_REJOINS) throw new TenancyError(409, 'conflict', `a call can be rejoined at most ${MAX_REJOINS} times`);
    const now = this.deps.now();
    if (ring.state === 'reconnecting' && ring.reconnect_deadline && ring.reconnect_deadline.getTime() <= now.getTime()) throw this.inactive(ring);
    let expires = new Date(now.getTime() + ring.policy.join_timeout_s * 1000);
    if (ring.state === 'reconnecting' && ring.reconnect_deadline && ring.reconnect_deadline.getTime() < expires.getTime()) expires = ring.reconnect_deadline;
    const token = newJoinToken();
    const won = await this.rings().findOneAndUpdate(
      { _id: callId, app_id: app._id, state: ring.state, 'claim.voice_account_id': va._id },
      { $set: { join: { token_hash: sha256(token), expires_at: expires, used: false, used_at: null }, 'claim.device_id': input.deviceId ?? ring.claim.device_id, updated_at: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (!won) throw this.lost((await this.rings().findOne({ _id: callId, app_id: app._id })) ?? ring);
    try {
      await rt.rejoinIssued(callId, expires);
    } catch (err) {
      if (err instanceof TenancyError) throw err;
      throw this.inactive(await this.rings().findOne({ _id: callId }));
    }
    await this.deps.audit.append({ actorType: 'application', actorId: app._id, action: 'calls.rejoin', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'call', targetId: callId, details: { voiceAccountId: va._id, deviceId: input.deviceId ?? null } });
    return this.media(app, callId, won.state as 'connected' | 'reconnecting', va, ep, token, expires);
  }

  async getForApp(app: ApplicationDoc, callId: string) {
    const { ring } = await this.ownedCall(app, callId);
    if (!ring) throw notFound('ring session');
    return publicRingView(ring);
  }

  // ------------------------------------------------------------------------ owner panel

  async pageAdmin(q: { appId?: string; state?: RingState; limit: number; cursor?: string }): Promise<Page<RingSessionView>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new TenancyError(422, 'validation_failed', 'invalid cursor', { fields: [{ path: 'cursor', message: 'invalid cursor' }] });
    const rows = await this.rings()
      .find({ ...(q.appId ? { app_id: q.appId } : {}), ...(q.state ? { state: q.state } : {}), ...afterCursor('created_at', cur, -1) }, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return { items: slice.map(ringSessionView), nextCursor: more && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async getAdmin(id: string): Promise<{ ring: RingSessionView; events: ReturnType<typeof eventView>[] }> {
    const row = await this.rings().findOne({ _id: id });
    if (!row) throw notFound('ring session');
    const events = await this.deps.store.col<CallEventDoc>('call_events').find({ session_id: id }, { sort: { seq: 1 }, limit: 500 }).toArray();
    return { ring: ringSessionView(row), events: events.map(eventView) };
  }
}
