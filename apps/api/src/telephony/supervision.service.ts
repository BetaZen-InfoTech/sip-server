import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import { isDuplicateKey } from '../database/mongo';
import type { RequestMeta } from '../auth/owner-auth.service';
import { ApiError } from '../http/http-support';
import type { AuditLog } from '../security/audit-log';
import { getSetting, p15col, putSetting } from '../security/p15-security';
import { CALL_ERROR_STATUS, CallError } from './call-model';
import type { CallRuntime } from './call-runtime';
import type { SupervisionHandle, SupervisionHook } from './supervision-contracts';

/**
 * Call supervision: listen, whisper, barge (CALL-06, ADR-82).
 * listen  = ARI snoop (spy both, whisper none) + supervisor in an aux bridge; nothing reaches the call.
 * whisper = snoop with whisper out on the agent leg; the other party does not hear it.
 * barge   = the supervisor joins the main bridge (and so the recording).
 * Off by default; needs an owner acknowledgement; owner endpoints only; application calls refused
 * unless the policy allows them; the monitoring notice prompt fails closed; nothing is published to applications.
 */

export type SupervisionMode = 'listen' | 'whisper' | 'barge';
export const SUPERVISION_SETTING = 'calls.supervision';
export const ACK_VERSION = 'supervision-v1';
export const ACK_TEXT =
  'I confirm that call monitoring is used only on calls on this infrastructure, that the people being monitored have been informed, ' +
  'that I have checked the local law on call monitoring and recording, and that a monitoring notice prompt is played where required.';
export const SUPERVISION_LIMITS = { maxConcurrent: 3, maxDurationMs: 4 * 3_600_000, maxEndpoints: 10 } as const;

export interface SupervisionPolicy {
  enabled: boolean;
  allowedModes: SupervisionMode[];
  supervisorEndpointIds: string[];
  notice: 'none' | 'prompt';
  noticePromptSha256: string | null;
  allowApplicationCalls: boolean;
  acknowledgement: { version: 'supervision-v1'; acceptedAt: string; acceptedBy: string } | null;
}

export interface SupervisionSessionView {
  id: string;
  callId: string;
  mode: SupervisionMode;
  state: 'dialing' | 'active' | 'ended' | 'failed';
  supervisorEndpointId: string;
  targetLegId: string | null;
  noticePlayed: boolean;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  endReason: string | null;
}

type EndReason = 'stopped' | 'call_ended' | 'no_answer' | 'supervisor_hangup' | 'runtime_lost' | 'failed';

interface SessionDoc {
  _id: string;
  call_session_id: string;
  mode: SupervisionMode;
  supervisor_endpoint_id: string;
  state: 'dialing' | 'active' | 'ended' | 'failed';
  notice: 'none' | 'prompt';
  started_at: Date;
  created_by: string;
  node_id: string;
  target_leg_id?: string | null;
  snoop_channel_id?: string | null;
  supervisor_channel_id?: string | null;
  aux_bridge_id?: string | null;
  answered_at?: Date | null;
  ended_at?: Date | null;
  end_reason?: EndReason | null;
  notice_played?: boolean;
  mode_history?: { at: Date; mode: SupervisionMode; by: string }[];
  active?: true;
}

const DEFAULT_POLICY: SupervisionPolicy = { enabled: false, allowedModes: ['listen', 'whisper', 'barge'], supervisorEndpointIds: [], notice: 'prompt', noticePromptSha256: null, allowApplicationCalls: false, acknowledgement: null };

const PolicyInput = z
  .object({
    enabled: z.boolean(),
    allowedModes: z.array(z.enum(['listen', 'whisper', 'barge'])).min(1).max(3),
    supervisorEndpointIds: z.array(z.string().regex(/^[0-9a-f-]{36}$/i)).max(SUPERVISION_LIMITS.maxEndpoints),
    notice: z.enum(['none', 'prompt']),
    noticePromptSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    allowApplicationCalls: z.boolean(),
    // The owner confirms the fixed text; who and when are recorded by the server.
    acknowledgement: z.object({ version: z.literal(ACK_VERSION) }).passthrough().nullable().optional(),
  })
  .strict();

export interface SupervisionDeps {
  store: Store;
  audit: AuditLog;
  runtime: CallRuntime;
  now: () => Date;
  nodeId: string;
  log: (l: 'warn' | 'error', m: string) => void;
  dialTimeoutSec?: number;
}

interface Live {
  id: string;
  callId: string;
  supervisorChannel: string;
  snoopChannel: string | null;
  auxBridge: string | null;
  mode: SupervisionMode;
  targetLeg: string | null;
  timer: NodeJS.Timeout | null;
  dialTimer: NodeJS.Timeout | null;
  noticeMedia: string | null;
}

/** The agent's leg: an endpoint leg that is up, preferring the one that is not the originating party (internal calls). */
export function agentLegOf(info: { partyChannelId: string; legs: { id: string; state: string; endpoint: string | null }[] }): string | null {
  const eps = info.legs.filter((l) => l.state === 'up' && l.endpoint);
  return (eps.find((l) => l.id !== info.partyChannelId) ?? eps[0])?.id ?? null;
}

function guard(err: unknown): never {
  if (err instanceof CallError) throw new ApiError(CALL_ERROR_STATUS[err.code], err.code, err.message);
  throw err;
}

export class SupervisionService implements SupervisionHook {
  private readonly live = new Map<string, Live>(); // by call session id
  private recovered = false;

  constructor(private readonly d: SupervisionDeps) {}

  private col() {
    return p15col<SessionDoc>(this.d.store, 'supervision_sessions');
  }

  // ------------------------------------------------------------------ policy

  async policy(): Promise<SupervisionPolicy> {
    return { ...DEFAULT_POLICY, ...((await getSetting<Partial<SupervisionPolicy>>(this.d.store, SUPERVISION_SETTING)) ?? {}) };
  }

  async updatePolicy(raw: unknown, actorId: string, meta: RequestMeta): Promise<SupervisionPolicy> {
    const p = PolicyInput.parse(raw ?? {});
    const prev = await this.policy();
    let acknowledgement = prev.acknowledgement;
    if (p.acknowledgement) acknowledgement = prev.acknowledgement ?? { version: ACK_VERSION, acceptedAt: this.d.now().toISOString(), acceptedBy: actorId };
    if (p.enabled && !acknowledgement) throw new ApiError(422, 'validation_failed', 'the supervision acknowledgement must be accepted before enabling', { fields: [{ path: 'acknowledgement', message: ACK_TEXT }] });
    const endpoints = await this.d.store.col<{ _id: string; app_id?: string | null }>('sip_endpoints').find({ _id: { $in: p.supervisorEndpointIds } } as never).toArray();
    if (endpoints.length !== new Set(p.supervisorEndpointIds).size) throw new ApiError(422, 'supervisor_endpoint_not_allowed', 'an endpoint does not exist');
    if (endpoints.some((e) => e.app_id)) throw new ApiError(422, 'supervisor_endpoint_not_allowed', 'only owner endpoints (not application voice accounts) can supervise');
    if (p.notice === 'prompt') {
      if (!p.noticePromptSha256) throw new ApiError(422, 'notice_prompt_missing', 'choose the notice prompt (or set the notice to none)');
      if (!(await this.promptExists(p.noticePromptSha256))) throw new ApiError(422, 'notice_prompt_missing', 'that prompt does not exist');
    }
    const next: SupervisionPolicy = {
      enabled: p.enabled,
      allowedModes: [...new Set(p.allowedModes)],
      supervisorEndpointIds: [...new Set(p.supervisorEndpointIds)],
      notice: p.notice,
      noticePromptSha256: p.notice === 'prompt' ? p.noticePromptSha256 : null,
      allowApplicationCalls: p.allowApplicationCalls,
      acknowledgement,
    };
    await putSetting(this.d.store, SUPERVISION_SETTING, next, actorId, this.d.now());
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'supervision.policy.updated', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { enabled: next.enabled, modes: next.allowedModes, endpoints: next.supervisorEndpointIds.length, notice: next.notice, allowApplicationCalls: next.allowApplicationCalls } });
    return next;
  }

  private async promptExists(sha: string): Promise<boolean> {
    return (await this.d.store.col('voice_prompts').countDocuments({ sha256: sha } as never)) > 0;
  }

  // ------------------------------------------------------------------ views

  private view(s: SessionDoc): SupervisionSessionView {
    return {
      id: s._id,
      callId: s.call_session_id,
      mode: s.mode,
      state: s.state,
      supervisorEndpointId: s.supervisor_endpoint_id,
      targetLegId: s.target_leg_id ?? null,
      noticePlayed: s.notice_played ?? false,
      startedAt: new Date(s.started_at).toISOString(),
      answeredAt: s.answered_at ? new Date(s.answered_at).toISOString() : null,
      endedAt: s.ended_at ? new Date(s.ended_at).toISOString() : null,
      endReason: s.end_reason ?? null,
    };
  }

  async list(q: { callId?: string; cursor?: string; limit: number }): Promise<{ items: SupervisionSessionView[]; nextCursor: string | null }> {
    await this.recover();
    const n = Math.min(Math.max(1, Math.trunc(q.limit) || 25), 100);
    const filter: Record<string, unknown> = {};
    if (q.callId) filter.call_session_id = q.callId;
    if (q.cursor) {
      const m = /^(\d{10,16})_([0-9a-f-]{36})$/.exec(q.cursor);
      if (!m) throw new ApiError(422, 'validation_failed', 'invalid cursor');
      const at = new Date(Number(m[1]));
      filter.$or = [{ started_at: { $lt: at } }, { started_at: at, _id: { $lt: m[2]! } }];
    }
    const rows = await this.col().find(filter as never).sort({ started_at: -1, _id: -1 }).limit(n + 1).toArray();
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return { items: page.map((r) => this.view(r)), nextCursor: rows.length > n && last ? `${new Date(last.started_at).getTime()}_${last._id}` : null };
  }

  /** After an API restart the runtime lost its calls' aux channels: sessions this process does not know are over. */
  private async recover(): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    await this.col().updateMany({ active: true, node_id: this.d.nodeId } as never, { $set: { state: 'ended', ended_at: this.d.now(), end_reason: 'runtime_lost' }, $unset: { active: '' } });
  }

  // ------------------------------------------------------------------ start

  private async deny(actorId: string, meta: RequestMeta, callId: string, reason: string): Promise<void> {
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'supervision.denied', result: 'denied', ip: meta.ip, requestId: meta.requestId, targetType: 'call_session', targetId: callId, details: { reason } });
  }

  private async noticeMedia(policy: SupervisionPolicy): Promise<string | null> {
    if (policy.notice !== 'prompt') return null;
    const sha = policy.noticePromptSha256;
    if (!sha || !(await this.promptExists(sha))) throw new ApiError(409, 'notice_prompt_missing', 'the monitoring notice prompt is not available; supervision is refused');
    return `sound:bz-prompts/${sha.slice(0, 2)}/${sha}`;
  }

  async start(callId: string, input: { mode: SupervisionMode; supervisorEndpointId: string; targetLegId?: string }, actorId: string, meta: RequestMeta): Promise<SupervisionSessionView> {
    await this.recover();
    const policy = await this.policy();
    const refuse = async (status: number, code: string, message: string): Promise<never> => {
      await this.deny(actorId, meta, callId, code);
      throw new ApiError(status, code, message);
    };
    if (!policy.enabled) return refuse(409, 'supervision_disabled', 'call supervision is turned off');
    if (!policy.allowedModes.includes(input.mode)) return refuse(422, 'supervision_mode_not_allowed', `${input.mode} is not allowed by the policy`);
    if (!policy.supervisorEndpointIds.includes(input.supervisorEndpointId)) return refuse(422, 'supervisor_endpoint_not_allowed', 'that endpoint is not a permitted supervisor');
    const ep = await this.d.store.col<{ _id: string; username: string; enabled: boolean; app_id?: string | null }>('sip_endpoints').findOne({ _id: input.supervisorEndpointId } as never);
    if (!ep || !ep.enabled || ep.app_id) return refuse(422, 'supervisor_endpoint_not_allowed', 'the supervisor endpoint is missing, disabled or owned by an application');
    const media = await this.noticeMedia(policy).catch((e) => (e instanceof ApiError ? refuse(e.status, e.code, e.message) : Promise.reject(e)));
    if (this.live.has(callId) || (await this.col().findOne({ call_session_id: callId, active: true } as never))) return refuse(409, 'supervision_active', 'this call is already supervised');
    if ((await this.col().countDocuments({ active: true } as never)) >= SUPERVISION_LIMITS.maxConcurrent) return refuse(409, 'supervision_limit', `at most ${SUPERVISION_LIMITS.maxConcurrent} calls can be supervised at once`);
    const ari = this.d.runtime.ari();
    if (!ari) throw new ApiError(503, 'runtime_unavailable', 'the call runtime is not connected to Asterisk');
    const reg = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${encodeURIComponent(ep.username)}`).catch(() => ({ state: 'unknown' }));
    if (reg.state === 'offline' || reg.state === 'unknown') return refuse(409, 'endpoint_offline', `${ep.username} is not registered`);

    const id = randomUUID();
    const timeout = this.d.dialTimeoutSec ?? 30;
    let view: SupervisionSessionView | null = null;
    try {
      view = await this.d.runtime.withSupervision(callId, async (h) => {
        const info = h.info();
        if (info.mode && info.mode !== 'human') return refuse(409, 'mode_conflict', 'the call is run by an IVR, AI agent or translator');
        if (info.appId && !policy.allowApplicationCalls) return refuse(403, 'app_call_not_allowed', 'this call belongs to an application and the policy excludes application calls');
        const party = info.partyChannelId;
        const agentLeg = agentLegOf(info);
        const target = input.targetLegId ?? (input.mode === 'whisper' ? agentLeg : party);
        if (!target || (target !== party && !info.legs.some((l) => l.id === target && l.state !== 'gone'))) return refuse(422, 'validation_failed', 'the target leg is not part of this call');
        const doc: SessionDoc = {
          _id: id,
          call_session_id: callId,
          mode: input.mode,
          supervisor_endpoint_id: ep._id,
          state: 'dialing',
          notice: policy.notice,
          started_at: this.d.now(),
          created_by: actorId,
          node_id: this.d.nodeId,
          target_leg_id: target,
          notice_played: false,
          mode_history: [{ at: this.d.now(), mode: input.mode, by: actorId }],
          active: true,
        };
        try {
          await this.col().insertOne(doc);
        } catch (e) {
          if (isDuplicateKey(e)) return refuse(409, 'supervision_active', 'this call is already supervised');
          throw e;
        }
        let supervisorChannel: string;
        try {
          supervisorChannel = await h.dialSupervisor(ep.username, timeout, 'Supervisor');
        } catch (e) {
          await this.col().updateOne({ _id: id }, { $set: { state: 'failed', ended_at: this.d.now(), end_reason: 'failed' }, $unset: { active: '' } });
          throw e;
        }
        const live: Live = { id, callId, supervisorChannel, snoopChannel: null, auxBridge: null, mode: input.mode, targetLeg: target, timer: null, dialTimer: null, noticeMedia: media };
        live.dialTimer = setTimeout(() => void this.dialTimedOut(callId).catch(() => undefined), (timeout + 5) * 1000);
        live.dialTimer.unref();
        live.timer = setTimeout(() => void this.endByTimer(callId).catch(() => undefined), SUPERVISION_LIMITS.maxDurationMs);
        live.timer.unref();
        this.live.set(callId, live);
        await this.col().updateOne({ _id: id }, { $set: { supervisor_channel_id: supervisorChannel } });
        await h.logEvent('supervision_started', { mode: input.mode });
        return this.view({ ...doc, supervisor_channel_id: supervisorChannel });
      });
    } catch (e) {
      return guard(e);
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'supervision.started', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'call_session', targetId: callId, details: { mode: input.mode, supervisionId: id, supervisorEndpointId: ep._id } });
    return view!;
  }

  // ------------------------------------------------------------------ hook: channels of supervision

  owns(sessionId: string, channelId: string): boolean {
    const l = this.live.get(sessionId);
    return !!l && (l.supervisorChannel === channelId || l.snoopChannel === channelId);
  }

  async onAuxStarted(h: SupervisionHandle, channelId: string): Promise<void> {
    const found = [...this.live.values()].find((l) => l.supervisorChannel === channelId || l.snoopChannel === channelId);
    if (!found) return;
    try {
      if (found.supervisorChannel === channelId) await this.supervisorAnswered(h, found);
      else if (found.auxBridge && found.mode !== 'barge') await h.moveChannel(channelId, found.auxBridge);
    } catch (err) {
      this.d.log('warn', `supervision of ${found.callId} failed: ${err instanceof Error ? err.message : String(err)}`);
      await this.teardown(found.callId, 'failed', h);
    }
  }

  private async supervisorAnswered(h: SupervisionHandle, l: Live): Promise<void> {
    if (l.dialTimer) clearTimeout(l.dialTimer);
    l.dialTimer = null;
    const info = h.info();
    // Notice first, fail closed: if the prompt cannot be played nobody is monitored.
    if (l.noticeMedia) await h.play(info.partyChannelId, l.noticeMedia);
    l.auxBridge = await h.auxBridge('sup');
    if (l.mode === 'barge') {
      await h.moveChannel(l.supervisorChannel, 'main');
    } else {
      await h.moveChannel(l.supervisorChannel, l.auxBridge);
      l.snoopChannel = await h.snoop(l.targetLeg ?? info.partyChannelId, l.mode === 'whisper' ? 'out' : 'none');
    }
    await this.col().updateOne(
      { _id: l.id },
      { $set: { state: 'active', answered_at: this.d.now(), aux_bridge_id: l.auxBridge, snoop_channel_id: l.snoopChannel, notice_played: !!l.noticeMedia } },
    );
  }

  async onAuxGone(h: SupervisionHandle | null, sessionId: string, channelId: string): Promise<void> {
    const l = this.live.get(sessionId);
    if (!l) return;
    if (l.supervisorChannel === channelId) {
      const row = await this.col().findOne({ _id: l.id });
      await this.teardown(sessionId, row?.state === 'dialing' ? 'no_answer' : 'supervisor_hangup', h);
    } else if (l.snoopChannel === channelId) {
      // The monitored leg is gone while the call goes on (or Asterisk dropped the snoop): supervision cannot continue.
      await this.teardown(sessionId, 'failed', h);
    }
  }

  async onCallEnded(sessionId: string): Promise<void> {
    if (!this.live.has(sessionId)) return;
    await this.teardown(sessionId, 'call_ended', null);
  }

  private async dialTimedOut(callId: string): Promise<void> {
    const l = this.live.get(callId);
    if (!l) return;
    const row = await this.col().findOne({ _id: l.id });
    if (row?.state === 'dialing') await this.teardown(callId, 'no_answer', null, true);
  }

  private async endByTimer(callId: string): Promise<void> {
    if (this.live.has(callId)) await this.teardown(callId, 'stopped', null, true);
  }

  /** Ends the session: removes the channels and the bridge (best effort) and records why. */
  private async teardown(callId: string, reason: EndReason, h: SupervisionHandle | null, viaRuntime = false): Promise<void> {
    const l = this.live.get(callId);
    if (!l) return;
    this.live.delete(callId);
    if (l.timer) clearTimeout(l.timer);
    if (l.dialTimer) clearTimeout(l.dialTimer);
    const clean = async (hh: SupervisionHandle) => {
      for (const ch of [l.snoopChannel, l.supervisorChannel]) if (ch) await hh.removeAux(ch).catch(() => undefined);
      if (l.auxBridge) await hh.destroyAuxBridge(l.auxBridge).catch(() => undefined);
      await hh.logEvent('supervision_ended', { reason }).catch(() => undefined);
    };
    if (h) await clean(h);
    else if (viaRuntime || reason === 'stopped' || reason === 'failed' || reason === 'no_answer' || reason === 'supervisor_hangup') await this.d.runtime.withSupervision(callId, clean).catch(() => undefined);
    const r = await this.col().findOneAndUpdate(
      { _id: l.id, active: true } as never,
      { $set: { state: reason === 'failed' || reason === 'no_answer' ? 'failed' : 'ended', ended_at: this.d.now(), end_reason: reason }, $unset: { active: '' } },
      { returnDocument: 'before' },
    );
    if (r) await this.d.audit.append({ actorType: 'system', action: 'supervision.ended', result: reason === 'failed' ? 'failure' : 'success', targetType: 'call_session', targetId: callId, details: { reason, supervisionId: l.id } }).catch(() => undefined);
  }

  // ------------------------------------------------------------------ mode change and stop

  async changeMode(id: string, mode: SupervisionMode, actorId: string, meta: RequestMeta): Promise<SupervisionSessionView> {
    await this.recover();
    const row = await this.col().findOne({ _id: id });
    if (!row) throw new ApiError(404, 'not_found', 'supervision session not found');
    const policy = await this.policy();
    if (!policy.enabled) throw new ApiError(409, 'supervision_disabled', 'call supervision is turned off');
    if (!policy.allowedModes.includes(mode)) {
      await this.deny(actorId, meta, row.call_session_id, 'supervision_mode_not_allowed');
      throw new ApiError(422, 'supervision_mode_not_allowed', `${mode} is not allowed by the policy`);
    }
    const l = this.live.get(row.call_session_id);
    if (row.state !== 'active' || !l || l.id !== id) throw new ApiError(409, 'supervision_active', 'the session is not active');
    if (l.mode === mode) return this.view(row);
    const media = await this.noticeMedia(policy);
    try {
      await this.d.runtime.withSupervision(row.call_session_id, async (h) => {
        const info = h.info();
        const party = info.partyChannelId;
        if (l.snoopChannel) {
          const old = l.snoopChannel;
          l.snoopChannel = null;
          await h.removeAux(old);
        }
        if (mode === 'barge') {
          // Notice first, fail closed, as in supervisorAnswered: if the prompt cannot play, the
          // supervisor never enters the main audio path on a switch to barge.
          if (media) await h.play(party, media);
          await h.moveChannel(l.supervisorChannel, 'main');
        } else {
          if (!l.auxBridge) l.auxBridge = await h.auxBridge('sup');
          await h.moveChannel(l.supervisorChannel, l.auxBridge);
          const agentLeg = agentLegOf(info);
          const target = mode === 'whisper' ? (l.mode === 'whisper' ? l.targetLeg : agentLeg) : party;
          if (!target) throw new CallError('validation_failed', 'there is no agent leg to whisper to');
          l.targetLeg = target;
          l.snoopChannel = await h.snoop(target, mode === 'whisper' ? 'out' : 'none');
        }
        l.mode = mode;
        await h.logEvent('supervision_mode', { mode });
      });
    } catch (e) {
      await this.teardown(row.call_session_id, 'failed', null, true);
      return guard(e);
    }
    const next = await this.col().findOneAndUpdate(
      { _id: id },
      { $set: { mode, target_leg_id: l.targetLeg, snoop_channel_id: l.snoopChannel, notice_played: row.notice_played || !!media }, $push: { mode_history: { $each: [{ at: this.d.now(), mode, by: actorId }], $slice: -20 } } } as never,
      { returnDocument: 'after' },
    );
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'supervision.mode_changed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'call_session', targetId: row.call_session_id, details: { from: row.mode, to: mode, supervisionId: id } });
    return this.view(next!);
  }

  async stop(id: string, actorId: string, meta: RequestMeta): Promise<SupervisionSessionView> {
    await this.recover();
    const row = await this.col().findOne({ _id: id });
    if (!row) throw new ApiError(404, 'not_found', 'supervision session not found');
    if (row.active) {
      if (this.live.has(row.call_session_id)) await this.teardown(row.call_session_id, 'stopped', null, true);
      else await this.col().updateOne({ _id: id, active: true } as never, { $set: { state: 'ended', ended_at: this.d.now(), end_reason: 'stopped' }, $unset: { active: '' } });
      await this.d.audit.append({ actorType: 'owner', actorId, action: 'supervision.stop_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'call_session', targetId: row.call_session_id });
    }
    return this.view((await this.col().findOne({ _id: id })) ?? row);
  }
}
