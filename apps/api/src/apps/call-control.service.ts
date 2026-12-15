import type { AiModuleImpl } from '../ai/ai.module';
import { AiError } from '../ai/errors';
import { ApiError } from '../http/http-support';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import {
  CALL_ERROR_STATUS,
  CallError,
  isFinal,
  recordingView,
  type CallLegDoc,
  type CallSessionDoc,
  type CallState,
  type RecordingDoc,
} from '../telephony/call-model';
import type { CdrIngestor } from '../telephony/cdr-ingest';
import type { CallRuntime } from '../telephony/call-runtime';
import type { RecordingService } from '../telephony/recording.service';
import type { RequestMeta, ApplicationDoc } from './application.service';
import type { OwnedSessionFields } from './contracts';
import { afterCursor, decodeCursor, encodeCursor } from './paging';
import type { CapacityGate } from '../bizenly/ports';
import { TenancyError, type TenancyService, type VoiceAccountDoc } from './tenancy.service';

/**
 * Common call control, recordings and call data for applications (/v1, every application kind).
 *
 * The call runtime does not know about applications: its commands take any session id. This service is the
 * only door an application gets to them, and for EVERY operation it
 *   1. loads the call by {_id, app_id} (another application's call is a 404, never "forbidden"),
 *   2. applies the token binding scope (tenants, and the voice account of a voice-account-bound token),
 *   3. translates voice accounts to legs / endpoints only inside the same application (and the same tenant
 *      unless the owner's entitlement allows calls between workstations),
 *   4. validates the call state and what the call type can do (capability_not_supported otherwise),
 *   5. calls the runtime with actorType 'application' (the runtime writes the audit row of the command), and
 *   6. maps CallError through CALL_ERROR_STATUS.
 * Refusals that are not an authentication problem are audited as `denied` so the owner can see attempts.
 */

export interface CallControlScope {
  /** null = the whole application. */
  tenantIds: string[] | null;
  /** Voice-account-bound token: only calls of (or claimed by) this voice account. */
  voiceAccountId: string | null;
}

export interface CallControlContext {
  app: ApplicationDoc;
  scope: CallControlScope;
  meta: RequestMeta;
}

type Runtime = Pick<
  CallRuntime,
  'hold' | 'mute' | 'dtmf' | 'transfer' | 'transferAttended' | 'transferComplete' | 'transferCancel' | 'park' | 'retrieve' | 'merge' | 'addParticipant' | 'removeParticipant' | 'recordingCommand'
>;
type Recordings = Pick<RecordingService, 'get' | 'grantPlayback' | 'openAudio'>;

export interface CallControlDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  runtime: () => Runtime;
  recordings: () => Recordings;
  tenancy: () => Pick<TenancyService, 'getAccountDoc' | 'isAccountUsable' | 'endpointOf'>;
  cdr: () => Pick<CdrIngestor, 'forSession'>;
  ai: () => Pick<AiModuleImpl, 'policies' | 'transcripts'>;
  /** Looks an application up by id (the audio route has no bearer token). */
  application: (id: string) => Promise<ApplicationDoc | null>;
  /** Workstation conference-leg limit (spec 13). Absent: legs are not limited. */
  capacityGate?: () => Pick<CapacityGate, 'admitConference' | 'attachConferenceLeg' | 'releaseConferenceLeg' | 'releaseConferenceLegOf'>;
}

type Session = CallSessionDoc & OwnedSessionFields;
type LegSelector = { legId?: string; voiceAccountId?: string };

const ESTABLISHED: readonly CallState[] = ['active', 'held', 'conference'];
const TALKING: readonly CallState[] = ['answered', 'active', 'held', 'transferring', 'conference'];
const EARLY: readonly CallState[] = ['created', 'routing', 'ringing', 'answered'];

const notFound = (what = 'call') => new ApiError(404, 'not_found', `${what} not found`);
const unsupported = (message: string) => new ApiError(422, 'capability_not_supported', message);

/** The fields of a call event that are safe to show an application. */
const EVENT_DATA_KEYS = new Set(['reason', 'count', 'attended', 'implicit', 'replaced', 'heldLeg', 'from', 'legs', 'timeoutSeconds', 'ringback', 'action', 'cause', 'voiceAccountId', 'deviceId', 'recordingId', 'expiresAt']);

/** Domain errors as API errors; anything else is rethrown untouched (a 500 that is logged). */
export function asApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof CallError) return new ApiError(CALL_ERROR_STATUS[err.code], err.code, err.message);
  if (err instanceof TenancyError) return new ApiError(err.status, err.code, err.message, err.extra);
  if (err instanceof AiError) return new ApiError(err.status, err.code, err.message, err.details ?? {});
  throw err;
}
export function toApiError(err: unknown): never {
  throw asApiError(err);
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export class CallControlService {
  constructor(private readonly d: CallControlDeps) {}

  // ------------------------------------------------------------------------ ownership

  private sessions() {
    return this.d.store.col<Session>('call_sessions');
  }

  private async cross(appId: string): Promise<boolean> {
    const row = await this.d.store.col('app_entitlements').findOne({ _id: appId } as never, { projection: { allow_cross_workstation_internal_calls: 1 } });
    return (row as { allow_cross_workstation_internal_calls?: boolean } | null)?.allow_cross_workstation_internal_calls === true;
  }

  /** The call is inside what the token may touch. Pure data check; `claimed` = the voice account that claimed the ring offer. */
  private async inScope(c: CallControlContext, row: { _id: string; tenant_id?: string | null; voice_account_id?: string | null }): Promise<boolean> {
    const t = c.scope.tenantIds;
    if (t && !(row.tenant_id && t.includes(row.tenant_id))) return false;
    const va = c.scope.voiceAccountId;
    if (va && row.voice_account_id !== va) {
      // A call offered to a tenant may have been claimed by this voice account.
      const ring = await this.d.store.col('ring_sessions').findOne({ _id: row._id, app_id: c.app._id, 'claim.voice_account_id': va } as never, { projection: { _id: 1 } });
      if (!ring && !(await this.isParty(c.app._id, va, row))) return false;
    }
    return true;
  }

  /** The PJSIP username behind a voice account of the application (null when it has none). */
  private async usernameOf(appId: string, voiceAccountId: string): Promise<string | null> {
    const acct = await this.d.store.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: voiceAccountId, app_id: appId } as never, { projection: { endpoint_id: 1 } });
    if (!acct) return null;
    const ep = await this.d.store.col<{ _id: string; username: string }>('sip_endpoints').findOne({ _id: acct.endpoint_id } as never, { projection: { username: 1 } });
    return ep?.username ?? null;
  }

  /** The voice account's phone is a party of the call (the callee of an internal call, a participant, a transfer target). */
  private async isParty(appId: string, voiceAccountId: string, row: object): Promise<boolean> {
    const names = (row as { endpoint_usernames?: string[] }).endpoint_usernames;
    if (!names?.length) return false;
    const u = await this.usernameOf(appId, voiceAccountId);
    return u !== null && names.includes(u);
  }

  /** The call of this application (and binding); a call that only exists as a request is "not started yet" (409). */
  private async load(c: CallControlContext, id: string): Promise<Session> {
    const doc = await this.sessions().findOne({ _id: id, app_id: c.app._id } as never);
    if (doc) {
      if (!(await this.inScope(c, doc))) throw notFound();
      return doc;
    }
    const req = await this.d.store.col<{ _id: string; app_id: string; tenant_id: string | null; voice_account_id: string; state: string }>('call_requests').findOne({ _id: id, app_id: c.app._id } as never);
    if (req && (await this.inScope(c, req))) throw new ApiError(409, 'call_state_changed', 'the call has not started yet');
    throw notFound();
  }

  private async denied(c: CallControlContext, action: string, callId: string, reason: string): Promise<void> {
    await this.d.audit
      .append({ actorType: 'application', actorId: c.app._id, action, targetType: 'call', targetId: callId, result: 'denied', ip: c.meta.ip, requestId: c.meta.requestId, details: { reason } })
      .catch(() => undefined);
  }

  /**
   * Loads the call, checks the state and the call type, then runs `fn` (runtime errors become API errors).
   * `whatsapp: false` = the operation does not exist on WhatsApp calls (Meta's calling API has no such command).
   */
  private async run<T>(c: CallControlContext, id: string, op: string, cfg: { states: readonly CallState[]; whatsapp?: boolean }, fn: (doc: Session) => Promise<T>): Promise<T> {
    const doc = await this.load(c, id);
    if (isFinal(doc.state)) throw new ApiError(409, 'call_state_changed', 'the call has already ended');
    if (cfg.whatsapp === false && doc.channel === 'whatsapp') {
      await this.denied(c, `api.call_${op}`, id, 'whatsapp_call');
      throw unsupported('this operation is not available on WhatsApp calls');
    }
    if (!cfg.states.includes(doc.state)) throw new ApiError(409, 'call_state_changed', `the call is ${doc.state}; this operation needs it to be ${cfg.states.join(', ')}`);
    try {
      return await fn(doc);
    } catch (err) {
      return toApiError(err);
    }
  }

  // ------------------------------------------------------------------------ legs and targets

  private async voiceAccountOfLeg(app: ApplicationDoc, doc: Session, leg: CallLegDoc): Promise<VoiceAccountDoc | null> {
    if (leg.kind !== 'endpoint') return null;
    const eps = this.d.store.col<{ _id: string; username: string; extension: string; app_id?: string | null }>('sip_endpoints');
    let ep: { _id: string } | null = null;
    const username = leg.endpoint ?? (leg.role === 'caller' && doc.direction === 'outbound' ? (doc.endpoint_usernames[0] ?? null) : null);
    if (username) ep = await eps.findOne({ username, app_id: app._id } as never, { projection: { _id: 1 } });
    else if (leg.number) ep = await eps.findOne({ extension: leg.number, app_id: app._id } as never, { projection: { _id: 1 } });
    if (!ep) return null;
    return this.d.store.col<VoiceAccountDoc>('voice_accounts').findOne({ endpoint_id: ep._id, app_id: app._id } as never);
  }

  /** The leg a selector names, within this call. A leg that is not part of the call does not exist for the caller. */
  private async resolveLeg(c: CallControlContext, doc: Session, sel: LegSelector): Promise<CallLegDoc> {
    if ((sel.legId === undefined) === (sel.voiceAccountId === undefined)) throw new ApiError(422, 'validation_failed', 'send exactly one of legId and voiceAccountId');
    if (sel.legId !== undefined) {
      const leg = doc.legs.find((l) => l.channel_id === sel.legId);
      if (!leg) throw notFound('leg');
      return leg;
    }
    for (const leg of doc.legs.filter((l) => l.state !== 'gone')) {
      const va = await this.voiceAccountOfLeg(c.app, doc, leg);
      if (va && va._id === sel.voiceAccountId) return leg;
    }
    throw notFound('leg');
  }

  /**
   * An internal voice account that may become a party of this call: same application, inside the token's binding,
   * the same workstation as the call unless the owner allows calls between workstations, and able to ring.
   */
  private async target(c: CallControlContext, doc: Session, voiceAccountId: string, action: string): Promise<{ account: VoiceAccountDoc; endpointId: string }> {
    let account: VoiceAccountDoc;
    try {
      account = await this.d.tenancy().getAccountDoc(c.app._id, voiceAccountId);
    } catch (err) {
      return toApiError(err);
    }
    if (c.scope.tenantIds && !c.scope.tenantIds.includes(account.tenant_id)) throw notFound('voice account');
    if (account.tenant_id !== (doc.tenant_id ?? null) && !(await this.cross(c.app._id))) {
      await this.denied(c, `api.call_${action}`, doc._id, 'target_other_workstation');
      throw new ApiError(403, 'destination_not_allowed', 'the target voice account belongs to another workstation');
    }
    if (!(await this.d.tenancy().isAccountUsable(account))) throw new ApiError(409, 'voice_account_not_ready', 'the target voice account cannot take calls now');
    const ep = await this.d.tenancy().endpointOf(account);
    if (!ep) throw new ApiError(409, 'voice_account_not_ready', 'the target voice account has no endpoint');
    return { account, endpointId: ep._id };
  }

  // ------------------------------------------------------------------------ commands on a call

  async hold(c: CallControlContext, id: string, sel: LegSelector, on: boolean): Promise<{ ok: true }> {
    return this.run(c, id, on ? 'hold' : 'resume', { states: ESTABLISHED }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, sel);
      await this.d.runtime().hold(id, leg.channel_id, on, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async mute(c: CallControlContext, id: string, sel: LegSelector, on: boolean): Promise<{ ok: true }> {
    return this.run(c, id, on ? 'mute' : 'unmute', { states: TALKING }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, sel);
      await this.d.runtime().mute(id, leg.channel_id, on, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async dtmf(c: CallControlContext, id: string, sel: LegSelector, digits: string): Promise<{ ok: true }> {
    return this.run(c, id, 'dtmf', { states: TALKING, whatsapp: false }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, sel);
      await this.d.runtime().dtmf(id, leg.channel_id, digits, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  /** Playing audio into a human call is not something the runtime can do safely; IVR and AI own prompt playback. */
  async play(c: CallControlContext, id: string): Promise<never> {
    const doc = await this.load(c, id);
    await this.denied(c, 'api.call_play', doc._id, 'capability_not_supported');
    throw unsupported('playing audio into a call is not supported; use an IVR flow or an AI agent for prompts');
  }

  async transfer(c: CallControlContext, id: string, sel: LegSelector, targetVoiceAccountId: string): Promise<{ ok: true }> {
    return this.run(c, id, 'transfer', { states: ESTABLISHED, whatsapp: false }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, sel);
      const t = await this.target(c, doc, targetVoiceAccountId, 'transfer');
      await this.d.runtime().transfer(id, { legId: leg.channel_id, targetEndpointId: t.endpointId }, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async transferAttended(c: CallControlContext, id: string, sel: LegSelector, targetVoiceAccountId: string): Promise<{ ok: true }> {
    return this.run(c, id, 'transfer_attended', { states: ['active'], whatsapp: false }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, sel);
      const t = await this.target(c, doc, targetVoiceAccountId, 'transfer_attended');
      await this.d.runtime().transferAttended(id, { legId: leg.channel_id, targetEndpointId: t.endpointId }, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async transferComplete(c: CallControlContext, id: string): Promise<{ ok: true }> {
    return this.run(c, id, 'transfer_complete', { states: ['transferring'], whatsapp: false }, async (doc) => {
      if (!doc.consult) throw new ApiError(409, 'call_state_changed', 'there is no attended transfer in progress');
      await this.d.runtime().transferComplete(id, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async transferCancel(c: CallControlContext, id: string): Promise<{ ok: true }> {
    return this.run(c, id, 'transfer_cancel', { states: ['transferring'], whatsapp: false }, async (doc) => {
      if (!doc.consult) throw new ApiError(409, 'call_state_changed', 'there is no attended transfer in progress');
      await this.d.runtime().transferCancel(id, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  /** Forward = blind transfer of the answering party of an inbound call. A call that still rings cannot be forwarded by the runtime. */
  async forward(c: CallControlContext, id: string, targetVoiceAccountId: string): Promise<{ ok: true }> {
    const doc = await this.load(c, id);
    if (isFinal(doc.state)) throw new ApiError(409, 'call_state_changed', 'the call has already ended');
    if (doc.channel === 'whatsapp' || doc.direction !== 'inbound' || EARLY.includes(doc.state)) {
      await this.denied(c, 'api.call_forward', id, 'capability_not_supported');
      throw unsupported(
        doc.channel === 'whatsapp'
          ? 'this operation is not available on WhatsApp calls'
          : doc.direction !== 'inbound'
            ? 'only inbound calls can be forwarded'
            : 'forwarding a call that is still ringing is not supported; forward it once it is established, or route the number',
      );
    }
    return this.run(c, id, 'forward', { states: ESTABLISHED, whatsapp: false }, async (live) => {
      const callee = live.legs.find((l) => l.state === 'up' && l.kind === 'endpoint' && l.role === 'callee');
      if (!callee) throw new ApiError(409, 'call_state_changed', 'nobody has answered this call on an internal phone');
      const t = await this.target(c, live, targetVoiceAccountId, 'forward');
      await this.d.runtime().transfer(id, { legId: callee.channel_id, targetEndpointId: t.endpointId }, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async park(c: CallControlContext, id: string, sel: LegSelector, timeoutSeconds?: number): Promise<{ ok: true }> {
    return this.run(c, id, 'park', { states: ['active'], whatsapp: false }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, sel);
      await this.d.runtime().park(id, { legId: leg.channel_id, ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}) }, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async retrieve(c: CallControlContext, id: string, targetVoiceAccountId: string): Promise<{ ok: true }> {
    return this.run(c, id, 'park_retrieve', { states: ESTABLISHED, whatsapp: false }, async (doc) => {
      if (!doc.park) throw new ApiError(409, 'call_state_changed', 'this call is not parked');
      const t = await this.target(c, doc, targetVoiceAccountId, 'park_retrieve');
      await this.d.runtime().retrieve(id, { targetEndpointId: t.endpointId }, c.app._id, c.meta, 'application');
      return { ok: true as const };
    });
  }

  async merge(c: CallControlContext, id: string, otherCallId: string): Promise<{ ok: true }> {
    if (id === otherCallId) throw new ApiError(422, 'validation_failed', 'a call cannot be merged with itself');
    return this.run(c, id, 'merge', { states: ESTABLISHED, whatsapp: false }, async (a) => {
      const b = await this.load(c, otherCallId); // the other call must be this application's and inside the binding too
      if (isFinal(b.state)) throw new ApiError(409, 'call_state_changed', 'the other call has already ended');
      if (b.channel === 'whatsapp') throw unsupported('this operation is not available on WhatsApp calls');
      if ((a.tenant_id ?? null) !== (b.tenant_id ?? null) && !(await this.cross(c.app._id))) {
        await this.denied(c, 'api.call_merge', id, 'other_workstation');
        throw new ApiError(403, 'destination_not_allowed', 'the calls belong to different workstations');
      }
      // every party of the other call becomes a conference leg of this one: all admitted before anything is merged
      const gate = this.d.capacityGate?.();
      const held: Array<{ token: string; legId: string }> = [];
      const undo = async () => {
        for (const h of held) await gate?.releaseConferenceLeg(a._id, h.token).catch(() => undefined);
      };
      if (gate) {
        for (const l of b.legs.filter((x) => x.state !== 'gone')) {
          let r;
          try {
            r = await gate.admitConference({ sessionId: a._id, appId: c.app._id, tenantId: a.tenant_id ?? null });
          } catch (err) {
            await undo();
            throw err;
          }
          if (!r.ok) {
            await undo();
            throw new TenancyError(429, 'concurrency_limit', r.reason, { quota: r.limit });
          }
          if (r.token) held.push({ token: r.token, legId: l.channel_id });
        }
      }
      try {
        await this.d.runtime().merge(id, otherCallId, c.app._id, c.meta, 'application');
      } catch (err) {
        await undo();
        throw err;
      }
      for (const h of held) await gate?.attachConferenceLeg(a._id, h.token, h.legId).catch(() => undefined);
      return { ok: true as const };
    });
  }

  /** One conference leg slot of the workstation, before anybody rings. Refused with 429 concurrency_limit (quota conference_legs). */
  private async admitLeg(c: CallControlContext, doc: Session): Promise<string | null> {
    const gate = this.d.capacityGate?.();
    if (!gate) return null;
    // Same failure policy as the call gate in the runtime: an infrastructure error of the gate never blocks call control (fail open);
    // only a real refusal (the limit is reached) does.
    const r = await gate.admitConference({ sessionId: doc._id, appId: c.app._id, tenantId: doc.tenant_id ?? null }).catch(() => null);
    if (!r) return null;
    if (!r.ok) throw new TenancyError(429, 'concurrency_limit', r.reason, { quota: r.limit });
    return r.token ?? null;
  }

  private async releaseLeg(doc: Session, token: string | null): Promise<void> {
    if (token) await this.d.capacityGate?.().releaseConferenceLeg(doc._id, token).catch(() => undefined);
  }

  private async addOne(c: CallControlContext, doc: Session, endpointId: string): Promise<string | null> {
    const token = await this.admitLeg(c, doc);
    try {
      const before = new Set(doc.legs.map((l) => l.channel_id));
      await this.d.runtime().addParticipant(doc._id, endpointId, c.app._id, c.meta, 'application');
      const fresh = await this.sessions().findOne({ _id: doc._id, app_id: c.app._id } as never, { projection: { legs: 1 } });
      const legId = fresh?.legs.find((l) => !before.has(l.channel_id) && l.role === 'participant')?.channel_id ?? null;
      if (token && legId) await this.d.capacityGate?.().attachConferenceLeg(doc._id, token, legId);
      return legId;
    } catch (err) {
      await this.releaseLeg(doc, token);
      throw err;
    }
  }

  async addParticipant(c: CallControlContext, id: string, targetVoiceAccountId: string): Promise<{ ok: true; legId: string | null }> {
    return this.run(c, id, 'participant_add', { states: ESTABLISHED, whatsapp: false }, async (doc) => {
      const t = await this.target(c, doc, targetVoiceAccountId, 'participant_add');
      return { ok: true as const, legId: await this.addOne(c, doc, t.endpointId) };
    });
  }

  async createConference(c: CallControlContext, id: string, targetVoiceAccountIds: string[]) {
    if (new Set(targetVoiceAccountIds).size !== targetVoiceAccountIds.length) throw new ApiError(422, 'validation_failed', 'a voice account is listed twice');
    return this.run(c, id, 'conference', { states: ESTABLISHED, whatsapp: false }, async (doc) => {
      const targets: Array<{ voiceAccountId: string; endpointId: string }> = [];
      for (const v of targetVoiceAccountIds) targets.push({ voiceAccountId: v, endpointId: (await this.target(c, doc, v, 'conference')).endpointId }); // refuse the whole request before anybody rings
      const added: Array<{ voiceAccountId: string; legId: string | null }> = [];
      const failed: Array<{ voiceAccountId: string; code: string; message: string }> = [];
      for (const t of targets) {
        try {
          added.push({ voiceAccountId: t.voiceAccountId, legId: await this.addOne(c, doc, t.endpointId) });
        } catch (err) {
          const api = asApiError(err);
          if (!added.length) throw api; // nothing happened: a plain error answer
          failed.push({ voiceAccountId: t.voiceAccountId, code: api.code, message: api.message });
          break;
        }
      }
      return { ok: true as const, callId: id, added, failed };
    });
  }

  async removeParticipant(c: CallControlContext, id: string, legId: string): Promise<{ ok: true }> {
    return this.run(c, id, 'participant_remove', { states: TALKING }, async (doc) => {
      const leg = await this.resolveLeg(c, doc, { legId });
      await this.d.runtime().removeParticipant(id, leg.channel_id, c.app._id, c.meta, 'application');
      await this.d.capacityGate?.().releaseConferenceLegOf(id, leg.channel_id).catch(() => undefined);
      return { ok: true as const };
    });
  }

  // ------------------------------------------------------------------------ call data

  async participants(c: CallControlContext, id: string) {
    const doc = await this.load(c, id);
    const items = [];
    for (const l of doc.legs) {
      const va = l.state === 'gone' ? null : await this.voiceAccountOfLeg(c.app, doc, l);
      items.push({
        legId: l.channel_id,
        role: l.role,
        kind: l.kind === 'endpoint' ? ('voice_account' as const) : ('external' as const),
        state: l.state,
        held: l.held,
        muted: l.muted,
        voiceAccountId: va?._id ?? null,
        number: l.number,
        joinedAt: iso(l.joined_at),
        leftAt: iso(l.left_at),
      });
    }
    return { callId: doc._id, state: doc.state, conference: doc.state === 'conference' || doc.legs.filter((l) => l.state !== 'gone').length > 2, items };
  }

  async events(c: CallControlContext, id: string, q: { cursor?: string; limit: number }) {
    const doc = await this.load(c, id);
    const after = q.cursor === undefined ? 0 : Number(q.cursor);
    if (!Number.isInteger(after) || after < 0) throw new ApiError(422, 'validation_failed', 'invalid cursor', { fields: [{ path: 'cursor', message: 'invalid cursor' }] });
    const rows = await this.d.store
      .col<{ seq: number; at: Date; type: string; leg_id: string | null; data: Record<string, string | number | boolean | null> }>('call_events')
      .find({ session_id: doc._id, seq: { $gt: after } } as never, { sort: { seq: 1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    return {
      callId: doc._id,
      items: page.map((e) => ({
        seq: e.seq,
        at: e.at.toISOString(),
        type: e.type,
        legId: e.leg_id,
        data: Object.fromEntries(Object.entries(e.data ?? {}).filter(([k]) => EVENT_DATA_KEYS.has(k))),
      })),
      nextCursor: rows.length > q.limit ? String(page[page.length - 1]!.seq) : null,
    };
  }

  async cdr(c: CallControlContext, id: string) {
    const doc = await this.load(c, id);
    const records = await this.d.cdr().forSession(doc._id);
    return {
      callId: doc._id,
      state: doc.state,
      direction: doc.direction,
      from: doc.from,
      to: doc.to,
      did: doc.did,
      startedAt: doc.created_at.toISOString(),
      answeredAt: iso(doc.answered_at),
      endedAt: iso(doc.ended_at),
      talkSeconds: doc.talk_seconds,
      endReason: doc.end_reason,
      hangupCause: doc.hangup_cause,
      records: records.map((r) => ({ start: r.start, answer: r.answer, end: r.end, durationSeconds: r.durationSeconds, billSeconds: r.billSeconds, disposition: r.disposition, source: r.src, destination: r.dst, callerId: r.callerId })),
    };
  }

  async quality(c: CallControlContext, id: string) {
    const doc = await this.load(c, id);
    type Q = { channel_id: string; samples: number; poor: boolean; last: { at: Date; jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null } | null; worst: { jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null } | null };
    const rows = await this.d.store.col<Q>('call_quality').find({ session_id: doc._id } as never, { limit: 50 }).toArray();
    const sec = (a: Date | null, b: Date | null) => (a && b ? Math.max(0, Math.round(((b.getTime() - a.getTime()) / 1000) * 10) / 10) : null);
    return {
      callId: doc._id,
      timings: { setupSeconds: sec(doc.created_at, doc.ringing_at ?? doc.answered_at), ringSeconds: sec(doc.ringing_at, doc.answered_at), talkSeconds: doc.talk_seconds },
      mediaQuality: rows.length ? ('measured' as const) : ('not_measured' as const),
      legs: rows.map((r) => ({
        legId: r.channel_id,
        samples: r.samples,
        poor: r.poor,
        last: r.last ? { at: r.last.at.toISOString(), jitterMs: r.last.jitter_ms, lossPercent: r.last.loss_pct, rttMs: r.last.rtt_ms } : null,
        worst: r.worst ? { jitterMs: r.worst.jitter_ms, lossPercent: r.worst.loss_pct, rttMs: r.worst.rtt_ms } : null,
      })),
    };
  }

  async summary(c: CallControlContext, id: string) {
    const doc = await this.load(c, id);
    try {
      const ai = this.d.ai();
      const pol = await ai.policies.get(c.app._id);
      if (!pol.transcriptsAccess) throw new ApiError(403, 'insufficient_scope', 'the owner has not enabled transcript access for this application');
      const list = await ai.transcripts.listForCall(doc._id, { appId: c.app._id });
      const t = [...list].reverse().find((x) => x.state === 'complete') ?? list[list.length - 1];
      if (!t) throw new ApiError(409, 'transcript_not_available', 'the call has no transcript');
      const full = await ai.transcripts.get(t.id, { appId: c.app._id, segments: false });
      if (!full.summary) throw new ApiError(409, 'transcript_not_available', 'the call has no summary yet');
      await ai.transcripts.audited(full.id, { type: 'application', id: c.app._id }, c.meta);
      return { callId: doc._id, transcriptId: full.id, aiGenerated: true as const, label: full.summary.label, language: full.summary.language, text: full.summary.text, createdAt: full.summary.createdAt };
    } catch (err) {
      return toApiError(err);
    }
  }

  // ------------------------------------------------------------------------ recordings of a live call

  async recording(c: CallControlContext, id: string, action: 'start' | 'pause' | 'resume' | 'stop') {
    return this.run(c, id, `recording_${action}`, { states: action === 'start' ? ESTABLISHED : TALKING }, async () => {
      const rec = (await this.d.runtime().recordingCommand(id, action, c.app._id, c.meta, 'application')) as RecordingDoc | null;
      return { ok: true as const, recording: rec ? { id: rec._id, state: rec.state } : null };
    });
  }

  // ------------------------------------------------------------------------ stored recordings

  private appView(r: RecordingDoc) {
    const v = recordingView(r);
    return {
      id: v.id,
      callId: v.sessionId,
      state: v.state,
      format: v.format,
      startedAt: v.startedAt,
      endedAt: v.endedAt,
      durationSeconds: v.durationSeconds,
      sizeBytes: v.sizeBytes,
      sha256: v.sha256,
      consent: v.consent,
      retentionUntil: v.retentionUntil,
      startedBy: v.startedBy === 'policy' ? ('policy' as const) : ('api' as const),
      track: v.track ?? null,
    };
  }

  /** The recording and its call, only when the call belongs to the application and the binding. Anything else is a 404. */
  private async ownRecording(c: CallControlContext, id: string): Promise<{ rec: RecordingDoc; session: Session }> {
    let rec: RecordingDoc;
    try {
      rec = await this.d.recordings().get(id);
    } catch {
      throw notFound('recording');
    }
    const session = await this.sessions().findOne({ _id: rec.session_id, app_id: c.app._id } as never);
    if (!session || !(await this.inScope(c, session))) throw notFound('recording');
    return { rec, session };
  }

  async getRecording(c: CallControlContext, id: string) {
    return this.appView((await this.ownRecording(c, id)).rec);
  }

  async listRecordings(c: CallControlContext, q: { cursor?: string; limit: number; callId?: string; tenantId?: string; voiceAccountId?: string; from?: string; to?: string; state?: string }) {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new ApiError(422, 'validation_failed', 'invalid cursor', { fields: [{ path: 'cursor', message: 'invalid cursor' }] });
    const own: Record<string, unknown> = { 's.app_id': c.app._id };
    if (c.scope.tenantIds) own['s.tenant_id'] = { $in: c.scope.tenantIds };
    if (q.tenantId) own['s.tenant_id'] = c.scope.tenantIds ? (c.scope.tenantIds.includes(q.tenantId) ? q.tenantId : '\u0000') : q.tenantId;
    if (c.scope.voiceAccountId) {
      // a voice-account-bound token sees the recordings of calls of its voice account and of calls its phone took part in
      const u = await this.usernameOf(c.app._id, c.scope.voiceAccountId);
      own.$or = [{ 's.voice_account_id': c.scope.voiceAccountId }, ...(u ? [{ 's.endpoint_usernames': u }] : [])];
    }
    if (q.voiceAccountId) {
      if (c.scope.voiceAccountId && q.voiceAccountId !== c.scope.voiceAccountId) own['s.voice_account_id'] = '\u0000';
      else if (!c.scope.voiceAccountId) own['s.voice_account_id'] = q.voiceAccountId;
    }
    const started: Record<string, Date> = {};
    if (q.from) started.$gte = new Date(q.from);
    if (q.to) started.$lte = new Date(q.to);
    const first: Record<string, unknown> = {
      ...(q.callId ? { session_id: q.callId } : {}),
      ...(q.state ? { state: q.state } : {}),
      ...(Object.keys(started).length ? { started_at: started } : {}),
    };
    const after = afterCursor('started_at', cur, -1);
    const pipeline: Record<string, unknown>[] = [
      { $match: Object.keys(after).length ? { $and: [first, after] } : first },
      { $sort: { started_at: -1, _id: -1 } },
      { $lookup: { from: 'call_sessions', localField: 'session_id', foreignField: '_id', as: 's' } },
      { $unwind: '$s' },
      { $match: own },
      { $limit: q.limit + 1 },
      { $project: { s: 0 } },
    ];
    const rows = await this.d.store.col<RecordingDoc>('recordings').aggregate<RecordingDoc>(pipeline as never).toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map((r) => this.appView(r)), nextCursor: rows.length > q.limit && last ? encodeCursor(last.started_at, last._id) : null };
  }

  /** The key every grant of this recording is bound to: the application and the workstation of its call. */
  private grantKey(session: Session): string {
    return `app:${session.app_id}:${session.tenant_id ?? '-'}`;
  }

  async access(c: CallControlContext, id: string) {
    const { rec, session } = await this.ownRecording(c, id);
    if (rec.state === 'deleted' || rec.deleted_at) throw notFound('recording');
    try {
      const g = await this.d.recordings().grantPlayback(rec._id, this.grantKey(session), c.app._id, c.meta, 'application');
      const token = new URL(g.url, 'http://x').searchParams.get('t');
      if (!token) throw new ApiError(500, 'internal_error', 'could not build the access URL');
      const expires = new Date(g.expiresAt);
      return { url: `/v1/recordings/${rec._id}/audio?t=${token}`, expiresAt: g.expiresAt, expiresInSeconds: Math.max(0, Math.round((expires.getTime() - this.d.now().getTime()) / 1000)), method: 'GET' as const };
    } catch (err) {
      return toApiError(err);
    }
  }

  /**
   * The audio behind an access URL. The token is bound to the application and workstation the recording's call has NOW,
   * so a recording that moved or whose application was disabled stops working at once.
   */
  async openAudio(recordingId: string, token: string, download: boolean, meta: RequestMeta, range: Parameters<Recordings['openAudio']>[6]) {
    let rec: RecordingDoc;
    try {
      rec = await this.d.recordings().get(recordingId);
    } catch {
      throw notFound('recording');
    }
    const session = await this.sessions().findOne({ _id: rec.session_id } as never);
    const app = session?.app_id ? await this.d.application(session.app_id) : null;
    if (!session || !app || app.status !== 'active') throw notFound('recording');
    try {
      return await this.d.recordings().openAudio(recordingId, token, this.grantKey(session), app._id, download, meta, range, 'application');
    } catch (err) {
      return toApiError(err);
    }
  }
}
