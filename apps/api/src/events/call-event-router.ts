import { toPublicCallView, type CallEventSink, type CallOwnership, type PublicEventType, type UsageRecorder } from '../apps/contracts';
import type { TenantDoc } from '../apps/tenancy.service';
import { correlationOf } from '../bizenly/model';
import type { Store, Tx } from '../database/mongo';
import type { IvrRunDoc } from '../voice/ivr.service';
import type { RingSessionDoc } from '../rtc/ring-model';
import type { CallEventDoc, CallSessionDoc, RecordingDoc } from '../telephony/call-model';
import type { OutboxEventBus } from './event-bus';

interface Mapped {
  type: PublicEventType;
  dedupeKey: string;
  extra?: Record<string, unknown>;
}

const MISSED_REASONS = new Set(['no_answer', 'busy', 'canceled', 'rejected']);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
/** Reasons of a `refused` runtime event that are a policy refusal (not a capacity/cps limit, which is channel.limit.reached). */
const POLICY_REFUSALS = new Set(['rejected', 'fraud_blocked', 'opt_out', 'spend_cap', 'app_disabled', 'kill_switch']);
const AI_FAILED_REASONS = new Set(['provider_error', 'media_lost', 'disclosure_failed', 'disclosure_timeout']);

/**
 * Turns the call runtime's internal events into the public events of the application that owns
 * the call (CLAUDE.md §9). It runs inside the same transaction that stores the runtime event, so
 * an event and its webhook/stream rows commit together or not at all. Events go only to
 * `session.app_id`: a call nobody owns produces nothing.
 *
 * 0.9.0 parity (design D11): call.rejected, ivr.execution.*, ai.session.* are emitted IN ADDITION to the older names.
 * Not emitted: trunk.status.changed, sip.endpoint.registered/unregistered (nothing in the code observes trunk or registration
 * transitions: liveStatus() is a pull on request, no ARI endpoint/contact state events are consumed).
 */
export class CallEventRouter implements CallEventSink {
  constructor(
    private readonly store: Store,
    private readonly bus: OutboxEventBus,
    private readonly usage: UsageRecorder,
  ) {}

  private didOutcome: ((o: { number: string; ok: boolean; cause: string | null; at: Date }) => Promise<void> | void) | null = null;

  /** 0.9.0 DID health: told about every finished call on a number, so a recovery shows at once instead of at the next health tick. */
  useDidOutcomes(fn: (o: { number: string; ok: boolean; cause: string | null; at: Date }) => Promise<void> | void): void {
    this.didOutcome = fn;
  }

  /** Pure mapping (exported through the class for tests). */
  map(session: CallSessionDoc, event: CallEventDoc): Mapped[] {
    const sid = session._id;
    const seqKey = `${sid}:${event.seq}`;
    const legId = event.leg_id;
    switch (event.type) {
      case 'created':
        return session.direction === 'inbound' ? [{ type: 'call.incoming', dedupeKey: `${sid}:incoming` }] : [{ type: 'call.created', dedupeKey: `${sid}:created` }];
      case 'ringing': {
        // A ring session (Phase 9): the call is offered to devices instead of ringing a SIP contact.
        if (event.data.ring === true) {
          const ring = {
            mode: 'claim',
            expiresAt: str(event.data.ringExpiresAt),
            targetVoiceAccountId: str(event.data.targetVoiceAccountId),
            answerPath: `/v1/calls/${sid}/answer`,
          };
          return [{ type: 'call.ringing', dedupeKey: `${sid}:ringing`, extra: { ring } }];
        }
        return [{ type: 'call.ringing', dedupeKey: `${sid}:ringing` }];
      }
      case 'ring_offered': {
        // A handover or IVR transfer offers a call that is already running to a voice account (AI-07): each offer is its own event.
        const ring = { mode: 'claim', expiresAt: str(event.data.ringExpiresAt), targetVoiceAccountId: str(event.data.targetVoiceAccountId), answerPath: `/v1/calls/${sid}/answer`, handover: true };
        return [{ type: 'call.ringing', dedupeKey: `${sid}:ringing:${event.seq}`, extra: { ring } }];
      }
      case 'voicemail_ready':
        return [{ type: 'voicemail.ready', dedupeKey: seqKey, extra: { voicemail: { recordingId: str(event.data.recordingId), durationSeconds: typeof event.data.durationSec === 'number' ? event.data.durationSec : 0, flowId: str(event.data.flowId), node: str(event.data.node) } } }];
      case 'callback_requested':
        return [{ type: 'callback.requested', dedupeKey: seqKey, extra: { callback: { id: str(event.data.callbackId), flowId: str(event.data.flowId), node: str(event.data.node), number: str(event.data.number), dueAt: str(event.data.dueAt) } } }];
      case 'ring_claimed':
        return [{ type: 'call.claimed', dedupeKey: `${sid}:claimed:${event.seq}`, extra: { claim: { voiceAccountId: str(event.data.voiceAccountId), deviceId: str(event.data.deviceId), joinExpiresAt: str(event.data.joinExpiresAt) } } }];
      case 'ring_cancelled': {
        const reason = str(event.data.reason) ?? 'call_ended';
        const by = str(event.data.voiceAccountId);
        return [
          {
            type: 'call.ring_cancelled',
            dedupeKey: event.data.handover === true ? `${sid}:ring_cancelled:${event.seq}` : `${sid}:ring_cancelled`,
            extra: { ring: { reason, answeredBy: by ? { voiceAccountId: by, deviceId: str(event.data.deviceId) } : null, fallback: str(event.data.fallback) } },
          },
        ];
      }
      case 'agent_lost':
        return [{ type: 'call.reconnecting', dedupeKey: `${sid}:reconnecting:${event.seq}`, extra: { reconnect: { deadline: str(event.data.reconnectUntil) } } }];
      case 'agent_rejoined':
        return [{ type: 'call.reconnected', dedupeKey: `${sid}:reconnected:${event.seq}`, extra: { claim: { voiceAccountId: str(event.data.voiceAccountId), deviceId: str(event.data.deviceId) } } }];
      case 'answered':
        return [{ type: 'call.answered', dedupeKey: `${sid}:answered`, ...(event.data.claim === true ? { extra: { claim: { voiceAccountId: str(event.data.voiceAccountId), deviceId: str(event.data.deviceId) } } } : {}) }];
      case 'hold':
        return [{ type: 'call.held', dedupeKey: seqKey, extra: { legId } }];
      case 'unhold':
        return [{ type: 'call.resumed', dedupeKey: seqKey, extra: { legId } }];
      case 'transfer_done':
        return [{ type: 'call.transferred', dedupeKey: seqKey, extra: { legId, attended: event.data.attended === true } }];
      // CALL-03: an attended transfer starts (the other party is on hold) and a transfer that did not happen (blind or attended).
      case 'consult_started':
        return [{ type: 'call.consult_started', dedupeKey: seqKey, extra: { legId, target: str(event.data.target) } }];
      case 'transfer_failed':
        return [{ type: 'call.transfer_failed', dedupeKey: seqKey, extra: { legId, reason: str(event.data.reason), attended: event.data.attended === true } }];
      case 'parked':
        return [{ type: 'call.parked', dedupeKey: seqKey, extra: { legId, park: { expiresAt: str(event.data.expiresAt) } } }];
      case 'park_retrieved':
        return [{ type: 'call.park_retrieved', dedupeKey: seqKey, extra: { legId, ringback: event.data.ringback === true } }];
      case 'park_timeout':
        return [{ type: 'call.park_timeout', dedupeKey: seqKey, extra: { action: str(event.data.action) } }];
      case 'merged':
      case 'merged_into':
        return [{ type: 'call.merged', dedupeKey: seqKey }]; // mergedWith is added by onCallEvent (needs a lookup)
      case 'participant_joined':
        return [{ type: 'conference.participant.joined', dedupeKey: seqKey, extra: { legId } }];
      case 'leg_ended': {
        const leg = session.legs.find((l) => l.channel_id === legId);
        return leg?.role === 'participant' ? [{ type: 'conference.participant.left', dedupeKey: seqKey, extra: { legId } }] : [];
      }
      case 'recording_started':
        return [{ type: 'recording.started', dedupeKey: seqKey, extra: { recordingId: typeof event.data.recordingId === 'string' ? event.data.recordingId : null } }];
      case 'recording_finished':
        return [{ type: 'recording.completed', dedupeKey: seqKey }]; // recordingId and duration are added by onCallEvent (needs a lookup)
      case 'ended': {
        const reason = session.end_reason;
        if (session.answered_at && reason === 'normal') return [{ type: 'call.completed', dedupeKey: `${sid}:final` }];
        const rejected: Mapped[] = !session.answered_at && reason === 'rejected' ? [{ type: 'call.rejected', dedupeKey: `${sid}:rejected`, extra: { reason } }] : [];
        if (!session.answered_at && session.direction === 'inbound' && reason && MISSED_REASONS.has(reason)) return [{ type: 'call.missed', dedupeKey: `${sid}:final` }, ...rejected];
        return [{ type: 'call.failed', dedupeKey: `${sid}:final` }, ...rejected];
      }
      case 'refused': {
        const reason = typeof event.data.reason === 'string' ? event.data.reason : null;
        const out: Mapped[] = [{ type: 'call.failed', dedupeKey: `${sid}:final`, extra: { reason } }];
        if (reason !== null && POLICY_REFUSALS.has(reason)) out.push({ type: 'call.rejected', dedupeKey: `${sid}:rejected`, extra: { reason } });
        if (reason === 'capacity' || reason === 'cps_limit') out.push({ type: 'channel.limit.reached', dedupeKey: `${sid}:limit`, extra: { limit: reason === 'capacity' ? 'capacity' : 'cps' } });
        return out;
      }
      // Phase 10: AI, translation and transcripts. Transcript text is never part of an event.
      case 'ivr_started':
        return [{ type: 'ivr.execution.started', dedupeKey: seqKey, extra: { ivr: { flowId: str(event.data.flowId), version: typeof event.data.version === 'number' ? event.data.version : null, entryDid: session.did ?? null } } }];
      case 'ivr_ended':
        return [{ type: 'ivr.execution.completed', dedupeKey: seqKey, extra: { ivr: { outcome: str(event.data.outcome), entryDid: session.did ?? null } } }]; // flowId, version and durationMs are added by onCallEvent (needs the run row)
      case 'ai_started': {
        const ai = { aiSessionId: event.data.aiSessionId ?? null, agentId: event.data.agentId ?? null, agentVersion: event.data.agentVersion ?? null, origin: event.data.origin ?? null };
        return [
          { type: 'ai.started', dedupeKey: seqKey, extra: ai },
          { type: 'ai.session.started', dedupeKey: `${seqKey}:session`, extra: ai },
        ];
      }
      case 'ai_ended': {
        const reason = str(event.data.endReason);
        const failed = reason !== null && AI_FAILED_REASONS.has(reason);
        const extra = {
          aiSessionId: event.data.aiSessionId ?? null,
          endReason: event.data.endReason ?? null,
          handover: event.data.handoverTargetKind ? { targetKind: event.data.handoverTargetKind, result: event.data.handoverResult ?? null } : null,
          usage: { audioInMs: event.data.audioInMs ?? 0, audioOutMs: event.data.audioOutMs ?? 0 },
        };
        return [
          { type: 'ai.completed', dedupeKey: seqKey, extra },
          { type: failed ? 'ai.session.failed' : 'ai.session.completed', dedupeKey: `${seqKey}:session`, extra },
        ];
      }
      case 'translation_started':
        return [{ type: 'translation.started', dedupeKey: seqKey, extra: { translationSessionId: event.data.translationSessionId ?? null, languages: { agent: event.data.agentLanguage ?? null, party: event.data.partyLanguage ?? null } } }];
      case 'translation_ended':
        return [{ type: 'translation.completed', dedupeKey: seqKey, extra: { translationSessionId: event.data.translationSessionId ?? null, endReason: event.data.endReason ?? null } }];
      case 'transcript_ready':
        return [{ type: 'transcript.ready', dedupeKey: seqKey, extra: { transcriptId: event.data.transcriptId ?? null, source: event.data.source ?? null, aiGenerated: true, segmentCount: event.data.segmentCount ?? 0 } }];
      case 'summary_ready':
        return [{ type: 'summary.ready', dedupeKey: seqKey, extra: { summaryId: event.data.summaryId ?? null, transcriptId: event.data.transcriptId ?? null, aiGenerated: true } }];
      default:
        return [];
    }
  }

  async onCallEvent(session: CallSessionDoc, event: CallEventDoc, tx: Tx): Promise<void> {
    const appId = session.app_id;
    if (!appId) return;
    const own: CallOwnership = { appId, tenantId: session.tenant_id ?? null, voiceAccountId: session.voice_account_id ?? null, metadata: session.app_metadata ?? null };
    const mapped = this.map(session, event);
    let fresh = false;
    if (mapped.length > 0) {
      // 0.9.0: optional envelope fields. workstation/agency come from the call's tenant, correlationId from the call metadata (data only, never ownership).
      const tenant = own.tenantId ? await this.store.col<TenantDoc>('tenants').findOne({ _id: own.tenantId, app_id: appId }, { session: tx, projection: { workstation_id: 1, agency_id: 1 } }) : null;
      const workstationId = tenant?.workstation_id ?? null;
      const agencyId = workstationId ? (tenant?.agency_id ?? null) : null;
      const correlationId = correlationOf(session.app_metadata);
      const view = toPublicCallView(session) as unknown as Record<string, unknown>;
      for (const m of mapped) {
        const extra = { ...(m.extra ?? {}) };
        if (m.type === 'call.merged') extra.mergedWith = await this.sameAppSession(appId, String(event.type === 'merged' ? event.data.from : event.data.target), tx);
        if (event.type === 'ended') {
          // The outcome of the ring session (written just before this event) travels with the final event.
          const ring = await this.store.col<RingSessionDoc>('ring_sessions').findOne({ _id: session._id }, { session: tx, projection: { state: 1, end_cause: 1 } });
          if (ring) extra.ring = { state: ring.state, endCause: ring.end_cause };
        }
        if (m.type === 'ivr.execution.completed') {
          const run = await this.store.col<IvrRunDoc>('ivr_runs').findOne({ _id: session._id }, { session: tx });
          const ivr = { ...(extra.ivr as Record<string, unknown>), flowId: run?.flow_id ?? null, version: run?.version ?? null, durationMs: run?.started_at && run.ended_at ? Math.max(0, run.ended_at.getTime() - run.started_at.getTime()) : null };
          extra.ivr = ivr;
        }
        if (m.type === 'recording.completed') {
          const rec = await this.store.col<RecordingDoc>('recordings').findOne({ name: String(event.data.name ?? ''), session_id: session._id }, { session: tx });
          extra.recordingId = rec?._id ?? null;
          extra.durationSeconds = rec?.duration_s ?? null;
        }
        const published = await this.bus.publishInTx({ appId, tenantId: own.tenantId, type: m.type, data: { ...view, ...extra }, occurredAt: event.at, dedupeKey: m.dedupeKey, sessionId: session._id, workstationId, agencyId, correlationId }, tx);
        if (published) fresh = true;
      }
    }
    // A merged-away session ends without an "ended" event; it is still one finished call for usage.
    // Counted only when this event was newly published, so a replayed final event cannot count twice.
    if (fresh && (event.type === 'ended' || event.type === 'refused' || event.type === 'merged_into')) await this.usage.recordCallFinal(own, session, tx);
  }

  afterCommit(session: CallSessionDoc): void {
    if (this.didOutcome && session.did && session.answered_at && session.ended_at) {
      // After the commit, fire and forget: a failure never reaches the call. Only a successful call acts (recovery).
      const fn = this.didOutcome;
      const out = { number: session.did, ok: true, cause: session.hangup_cause === null ? null : String(session.hangup_cause), at: session.answered_at };
      void Promise.resolve()
        .then(() => fn(out))
        .catch(() => undefined);
    }
    if (session.app_id) this.bus.nudge(session.app_id);
  }

  /** The other session's id, only when it belongs to the same application (never leak another app's call id). */
  private async sameAppSession(appId: string, id: string, tx: Tx): Promise<string | null> {
    const row = await this.store.col<CallSessionDoc>('call_sessions').findOne({ _id: id, app_id: appId }, { session: tx, projection: { _id: 1 } });
    return row ? row._id : null;
  }
}
