import type { CallSessionDoc } from '../../src/telephony/call-model';
import type { RingSessionDoc } from '../../src/rtc/ring-model';
import { until } from '../support/call-harness';
import { eventData, joinInvite, makeRingEnv, ringRow, type RingEnv } from '../support/ring-harness';
import { wav } from '../support/voice-fixtures';

/**
 * AI-07: a transfer or AI handover to a voice account that takes calls by push is a ring offer through RingService
 * (the same claim and X-BZ-Join path as a ringing call) instead of failing with endpoint_offline.
 */

jest.setTimeout(90_000); // the harness starts a database, a runtime and an application per test

let e: RingEnv;
afterEach(async () => {
  if (e) await e.close();
});

const appActor = (env: RingEnv) => ({ type: 'application' as const, id: env.A.app._id, appId: env.A.app._id });

/** An application flow whose first node waits for a key press, routed from the application's DID. */
async function routedMenuFlow(env: RingEnv, nodes: Record<string, unknown>): Promise<string> {
  const { ivr, prompts, didRoutes } = env.h.ctx.voice;
  const scope = { kind: 'app' as const, appId: env.A.app._id };
  const f = await ivr.create(scope, { name: 'Handover', languages: ['en'], defaultLanguage: 'en', appId: env.A.app._id }, appActor(env));
  const draft = await ivr.saveDraft(f.id, scope, { ...(structuredClone(f.graph) as object), entry: 'main', fallback: 'bye', nodes }, f.draftRev, appActor(env));
  const p = await prompts.create({ ownerKind: 'ivr_flow', ownerId: f.id, key: 'welcome', lang: 'en' }, appActor(env));
  await prompts.uploadAudio(p.id, wav(), appActor(env));
  await ivr.publish(f.id, scope, { draftRev: draft.draftRev, stepUpFresh: true }, appActor(env));
  await didRoutes.set(env.did, scope, { kind: 'ivr', flowId: f.id }, appActor(env));
  return f.id;
}

async function incoming(env: RingEnv): Promise<{ a: string; sid: string }> {
  const a = env.h.stub.inbound({ context: 'bz-in-jio-main', exten: env.did, caller: '+919812345678', args: ['ep', env.callee.username], name: 'PJSIP/jio-main-00000a01', id: 'a-handover1' });
  const doc = await until(() => env.h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
  await until(() => [...env.h.stub.playbacks.values()].find((pb) => pb.state === 'playing' && pb.channelId === a));
  return { a, sid: doc._id };
}

const menu = (to: Record<string, unknown>) => ({
  main: { type: 'menu', prompt: 'welcome', options: { '1': 'dial' }, timeoutSec: 30, retries: 0, onFailure: 'bye' },
  dial: { type: 'transfer', target: { kind: 'voice_account', voiceAccountId: '__VA__' }, ringTimeoutSec: 20, onFailure: 'bye', ...to },
  bye: { type: 'hangup' },
});
const withVa = (nodes: Record<string, unknown>, va: string) => JSON.parse(JSON.stringify(nodes).replace('__VA__', va)) as Record<string, unknown>;

describe('AI-07: handover and IVR transfer to a voice account that rings by push', () => {
  it('IVR transfer: a ring offer is opened (no SIP leg), a claim and join connect the caller, the flow ends as transferred', async () => {
    e = await makeRingEnv();
    await routedMenuFlow(e, withVa(menu({}), e.callee.id));
    const { a, sid } = await incoming(e);
    e.h.stub.finishPlayback([...e.h.stub.playbacks.values()].find((p) => p.channelId === a && p.state === 'playing')!.id);
    e.h.stub.dtmf(a, '1');
    const row = await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: sid }));
    expect(row).toMatchObject({ state: 'ringing', target_voice_account_id: e.callee.id, app_id: e.A.app._id });
    expect(e.h.stub.requestsMatching('POST', /^\/channels\/create$/)).toHaveLength(0); // nobody is dialled
    await until(async () => (await eventData(e, sid, 'call.ringing')).some((d) => (d.ring as { handover?: boolean } | undefined)?.handover === true));
    const ringing = (await eventData(e, sid, 'call.ringing')).find((d) => (d.ring as { handover?: boolean }).handover)!;
    expect(ringing.ring).toMatchObject({ mode: 'claim', targetVoiceAccountId: e.callee.id, answerPath: `/v1/calls/${sid}/answer`, handover: true });

    const r = await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id }).expect(200);
    expect(r.body).toMatchObject({ callId: sid, state: 'claimed', join: { header: 'X-BZ-Join', extension: 'bzjoin' } });
    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await e.h.session(sid))?.mode === 'human');
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, j].sort()); // the caller was already in the bridge: only the device was added
    expect(e.h.stub.requestsMatching('POST', new RegExp(`/channels/${a}/answer`))).toHaveLength(1); // the caller is not answered a second time
    expect(await ringRow(e, sid)).toMatchObject({ state: 'connected', join: { used: true } });
    await until(async () => (await e.h.db.col('ivr_runs').findOne({ _id: sid as never }))?.outcome === 'transferred');
  });

  it('IVR transfer: an unanswered offer times out, the offer is withdrawn and the flow continues at onFailure', async () => {
    e = await makeRingEnv({ ringDb: { ring_timeout_s: 1 } });
    await routedMenuFlow(e, withVa(menu({}), e.callee.id));
    const { a, sid } = await incoming(e);
    e.h.stub.finishPlayback([...e.h.stub.playbacks.values()].find((p) => p.channelId === a && p.state === 'playing')!.id);
    e.h.stub.dtmf(a, '1');
    await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: sid }));
    await until(async () => (await ringRow(e, sid))?.state === 'missed', 8000);
    await until(async () => ['completed', 'failed', 'missed'].includes((await e.h.session(sid))!.state)); // onFailure is a hangup
    const events = (await e.h.db.col('call_events').find({ session_id: sid }).toArray()).map((x) => x.type);
    expect(events).toEqual(expect.arrayContaining(['ring_offered', 'ring_cancelled']));
    expect(events).not.toContain('ring_claimed');
  });

  it('orchestrator handover: ai_handover is logged as answered after the claim and as failed on timeout (handoverFailed)', async () => {
    e = await makeRingEnv({ ringDb: { ring_timeout_s: 1 } });
    await routedMenuFlow(e, withVa(menu({}), e.callee.id));
    const { a, sid } = await incoming(e);
    const orch = e.h.ctx.voice.orchestrator as unknown as { state(c: unknown): unknown; handover(c: unknown, st: unknown, target: unknown, runner: null, appId: string): Promise<void> };
    await e.h.ctx.calls.withManagedCall(sid, async (call) => orch.handover(call, orch.state(call), { kind: 'voice_account', voiceAccountId: e.callee.id }, null, e.A.app._id));
    await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: sid, state: 'ringing' } as never));
    await until(async () => (await ringRow(e, sid))?.state === 'missed', 8000);
    await until(async () => ((await e.h.db.col('call_events').find({ session_id: sid, type: 'ai_handover' } as never).toArray()) as unknown[]).length > 0);
    expect(await e.h.db.col('call_events').findOne({ session_id: sid, type: 'ai_handover' } as never)).toMatchObject({ data: { result: 'failed' } });
    // handoverFailed closed the call (no agent prompt to play): the caller leg is gone.
    await until(() => !e.h.stub.channels.has(a));
  });

  it('orchestrator handover: a claim and join connect the account and log ai_handover answered', async () => {
    e = await makeRingEnv();
    await routedMenuFlow(e, withVa(menu({}), e.callee.id));
    const { a, sid } = await incoming(e);
    const orch = e.h.ctx.voice.orchestrator as unknown as { state(c: unknown): unknown; handover(c: unknown, st: unknown, target: unknown, runner: null, appId: string): Promise<void> };
    await e.h.ctx.calls.withManagedCall(sid, async (call) => orch.handover(call, orch.state(call), { kind: 'voice_account', voiceAccountId: e.callee.id }, null, e.A.app._id));
    await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: sid, state: 'ringing' } as never));
    const r = await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id }).expect(200);
    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await e.h.session(sid))?.mode === 'human');
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.channels).toEqual(expect.arrayContaining([a, j]));
    await until(async () => !!(await e.h.db.col('call_events').findOne({ session_id: sid, type: 'ai_handover', 'data.result': 'answered' } as never)));
  });

  it('an account in sip mode is still dialled to its contacts and still fails with endpoint_offline when it is not registered', async () => {
    e = await makeRingEnv({ calleeMode: 'sip' });
    await routedMenuFlow(e, withVa(menu({}), e.callee.id));
    const { a, sid } = await incoming(e);
    e.h.stub.offline.add(e.callee.username);
    await expect(e.h.ctx.calls.withManagedCall(sid, (call) => call.dial({ kind: 'voice_account', voiceAccountId: e.callee.id }, { timeoutSec: 20, autoJoin: true }))).rejects.toMatchObject({ code: 'endpoint_offline' });
    expect(await ringRow(e, sid)).toBeNull();
    expect(a).toBeTruthy();
  });
});
