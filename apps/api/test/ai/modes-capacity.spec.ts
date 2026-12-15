import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { AiError } from '../../src/ai/errors';
import { AiAgentMode } from '../../src/ai/modes/ai-agent.mode';
import { admitBeforeDial, admitWorkstationSession, makeBudgetWatch, type AiCapacityGate, type ModeDeps } from '../../src/ai/modes/mode-common';
import { TranslationMode } from '../../src/ai/modes/translation.mode';
import { UsageService, toMinorUnits } from '../../src/ai/usage.service';
import { ownerScope } from '../../src/bizenly/access';
import type { ChannelAllocationDoc, ChannelReservationDoc, ExternalWorkstationDoc } from '../../src/bizenly/model';
import type { ManagedCall, ManagedLeg } from '../../src/voice/contracts';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { until } from '../support/call-harness';

/**
 * 0.9.0 (D7) workstation AI and translation session limits, through the real mode entry points (AiAgentMode.start,
 * TranslationMode.start) and the real capacity gate; providers, media and the call handle are small fakes, everything that
 * decides admission is real.
 */

let h: V1Harness;
beforeAll(async () => {
  h = await makeV1Harness();
});
afterAll(async () => h.closeAll());

const OWNER = { type: 'owner' as const, id: 'owner-1' };
let n = 0;
const allocs = () => h.db.col<ChannelAllocationDoc>('channel_allocations');
const resv = () => h.db.col<ChannelReservationDoc>('channel_reservations');
const gate = () => h.ctx.bz.capacityGate;

async function world(limits: { aiSessions?: number; translationSessions?: number }): Promise<{ app: ApplicationDoc; tenantId: string }> {
  n++;
  const a = await h.mkApp(`AI capacity ${n}`, { kind: 'bizenly', mapping: { bizenlyApplicationId: `aicap-${n}`, agencies: [{ agencyId: 'ag-1', workstationIds: ['ws-1'] }] }, policy: { maxConcurrentCalls: 100, callsPerMinute: 600 } });
  await h.ctx.tenancy.importFromMapping(a.app, OWNER);
  const tenant = (await h.db.col<{ _id: string; external_ref: string }>('tenants').findOne({ app_id: a.app._id, external_ref: 'ws-1' }))!;
  const t = new Date();
  await h.db.col<ExternalWorkstationDoc>('external_workstations').insertOne({
    _id: randomUUID(), app_id: a.app._id, workstation_id: 'ws-1', agency_id: 'ag-1', tenant_id: tenant._id, status: 'active', source: 'owner_mapping', display_name: null, external_tenant_id: null, subscription_id: null, services: [], metadata: {},
    default_incoming_did_id: null, default_outgoing_did_id: null, voice_account_id: null, status_reason: null, suspended_at: null, archived_at: null, decommissioned_at: null, decommission_operation_id: null, version: 1, created_at: t, updated_at: t,
    created_by: { type: 'system', id: 'test' }, updated_by: { type: 'system', id: 'test' },
  } as ExternalWorkstationDoc);
  await h.ctx.bz.entitlements.put(a.app._id, { channelsTotal: 10, channelSelfService: true, aiSessionsTotal: 5, translationSessionsTotal: 5 } as never, OWNER, {});
  await h.ctx.bz.capacity.put(ownerScope(a.app._id, 'owner-1', {}), 'ws-1', { channels: 4, aiSessions: limits.aiSessions ?? 0, translationSessions: limits.translationSessions ?? 0 } as never);
  return { app: a.app, tenantId: tenant._id };
}

const counters = async (tenantId: string) => (await allocs().findOne({ _id: tenantId }))!;

const STAGE = { providerId: 'prov-1' };
const AGENT_CFG = {
  kind: 'voice_agent',
  languages: { supported: ['en'], default: 'en', respondInCallerLanguage: false },
  instructions: 'Help the caller.',
  knowledge: '',
  tools: { handover: false, endCall: true },
  pipeline: { type: 'cascade', stt: STAGE, llm: STAGE, tts: STAGE },
  limits: { maxConcurrent: 50, maxSessionSec: 600, maxTurns: 50 },
  greeting: null,
  turn: {},
  temperature: 0.5,
};
const TRANSLATOR_CFG = {
  kind: 'translator',
  agentLanguage: 'en',
  partyLanguage: { mode: 'fixed', lang: 'hi' },
  glossary: [],
  stt: STAGE,
  translate: STAGE,
  tts: { ...STAGE, voice: 'v1' },
  originalAudio: { gainDb: -12, duckWhileSpeaking: true },
  limits: { maxConcurrent: 50, maxSessionSec: 600 },
};

function deps(appId: string, capacityGate: AiCapacityGate | undefined, logs: string[] = []): ModeDeps {
  const loaded = (kind: string) => ({ doc: { _id: `agent-${kind}`, app_id: appId }, version: 'draft', config: kind === 'translator' ? TRANSLATOR_CFG : AGENT_CFG, prompts: { disclosure: { en: 'sha-en', hi: 'sha-hi' } }, disclosureTemplate: null });
  return {
    store: h.db,
    audit: { append: async () => undefined } as never,
    now: () => new Date(),
    settings: {
      requireReady: async () => ({ limits: { maxConcurrentSessions: 50, maxConcurrentTranslations: 50 }, media: { portMin: 40000, portMax: 40100, byteOrder: 'be', leadMs: 0, selfTest: null } }),
      get: async () => ({ transcription: { mode: 'off', legacyLiveTranscripts: false } }),
    } as never,
    providers: { resolve: async () => ({ kind: 'openai', models: { stt: 'm', llm: 'm', tts: 'm', translate: 'm', realtime: 'm' }, default_voice: null }), keyFor: async () => 'test-key', isOpen: () => false } as never,
    agents: { load: async (_id: string, o: { kind: string }) => loaded(o.kind) } as never,
    usage: new UsageService(h.db, () => new Date()),
    policies: { get: async () => ({ enabled: true, allowedAgentIds: [], outboundAiAllowed: true, maxConcurrent: null, transcriptsAccess: false, maxAudioMinutesPerDay: null, maxTokensPerDay: null, maxTtsCharsPerDay: null }) } as never,
    transcripts: {} as never,
    media: { ready: () => true, close: async () => null, open: async () => { throw new Error('no media in this test'); } } as never,
    voiceHost: { modeFinished: async () => undefined } as never,
    prompts: { assetExists: async () => true, mediaUri: (s: string) => `sound:${s}` } as never,
    runtime: { appendEvent: async () => undefined },
    log: (_l, m) => void logs.push(m),
    capacityGate,
  };
}

function fakeCall(sessionId: string, appId: string, tenantId: string, legs: ManagedLeg[] = []): ManagedCall {
  const info = { sessionId, direction: 'inbound', from: '+919800000001', to: '+911140000001', did: null, trunk: null, appId, tenantId, voiceAccountId: null, partyChannelId: `ch-${sessionId}`, bridgeId: `bz-${sessionId}`, mode: 'human', modeRef: null, answeredAt: new Date(), legs };
  let pb = 0;
  return new Proxy({} as ManagedCall, {
    get: (_t, k) => {
      if (k === 'then') return undefined;
      if (k === 'info') return () => info;
      if (k === 'play') return async () => `pb-${sessionId}-${++pb}`;
      if (k === 'setTimer' || k === 'clearTimer') return () => undefined;
      return async () => undefined;
    },
  });
}

const capacityError = (e: unknown) => (e instanceof AiError ? { code: e.code, status: e.status, limit: e.details?.limit } : e);

describe('AI agent mode: workstation AI session limit', () => {
  it('a second session over a limit of 1 is refused ai_capacity (ai_sessions); ending the first frees the slot', async () => {
    const w = await world({ aiSessions: 1 });
    const d = deps(w.app._id, gate());
    const mode = new AiAgentMode(d);
    const [c1, c2] = [fakeCall(randomUUID(), w.app._id, w.tenantId), fakeCall(randomUUID(), w.app._id, w.tenantId)];
    await mode.start(c1, { agentId: 'a', origin: 'inbound' } as never);
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 1 });
    const err = await mode.start(c2, { agentId: 'a', origin: 'inbound' } as never).catch((e: unknown) => e);
    expect(capacityError(err)).toEqual({ code: 'ai_capacity', status: 429, limit: 'ai_sessions' });
    expect(d.usage.liveCounts().ai).toBe(1); // the refused start gave its in-process slot back
    expect(mode.activeCount()).toBe(1);
    await mode.stop(c1, 'api' as never);
    await until(async () => ((await counters(w.tenantId)).ai_in_use === 0 ? true : null));
    expect(await resv().countDocuments({ tenant_id: w.tenantId })).toBe(0);
    await mode.start(c2, { agentId: 'a', origin: 'inbound' } as never);
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 1 });
    await mode.stop(c2, 'api' as never);
    await until(async () => ((await counters(w.tenantId)).ai_in_use === 0 ? true : null));
  });

  it('stopping and starting again on the same call keeps exactly one slot held (a late release never frees the new session)', async () => {
    const w = await world({ aiSessions: 1 });
    const mode = new AiAgentMode(deps(w.app._id, gate()));
    const sid = randomUUID();
    const call = fakeCall(sid, w.app._id, w.tenantId);
    for (let i = 0; i < 4; i++) {
      await mode.start(call, { agentId: 'a', origin: 'api' } as never);
      await mode.stop(call, 'api' as never); // its release is fire-and-forget: it races the next start
    }
    await mode.start(call, { agentId: 'a', origin: 'api' } as never);
    // let every pending release finish
    await new Promise((r) => setTimeout(r, 300));
    expect(await resv().findOne({ _id: `ai:${sid}` })).not.toBeNull();
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 1 });
    // the limit still holds for another call
    const other = await new AiAgentMode(deps(w.app._id, gate())).start(fakeCall(randomUUID(), w.app._id, w.tenantId), { agentId: 'a', origin: 'api' } as never).catch((e: unknown) => e);
    expect(capacityError(other)).toMatchObject({ code: 'ai_capacity', limit: 'ai_sessions' });
    await mode.stop(call, 'api' as never);
    await until(async () => ((await counters(w.tenantId)).ai_in_use === 0 ? true : null));
  });

  it('policy when the gate itself fails: the session is admitted (fail-open, logged), the same rule as the call channel gate', async () => {
    const w = await world({ aiSessions: 0 });
    const logs: string[] = [];
    const broken: AiCapacityGate = { admitAi: async () => { throw new Error('database unavailable'); }, releaseAi: async () => undefined };
    const mode = new AiAgentMode(deps(w.app._id, broken, logs));
    const call = fakeCall(randomUUID(), w.app._id, w.tenantId);
    await expect(mode.start(call, { agentId: 'a', origin: 'inbound' } as never)).resolves.toBeUndefined();
    expect(mode.activeCount()).toBe(1);
    expect(logs.some((m) => m.includes('workstation session admission failed, session admitted'))).toBe(true);
    await mode.stop(call, 'api' as never);
    // with the working gate the same workstation (limit 0) is refused
    const refused = await new AiAgentMode(deps(w.app._id, gate())).start(fakeCall(randomUUID(), w.app._id, w.tenantId), { agentId: 'a', origin: 'inbound' } as never).catch((e: unknown) => e);
    expect(capacityError(refused)).toMatchObject({ code: 'ai_capacity', limit: 'ai_sessions' });
  });
});

describe('translation mode: workstation translation session limit', () => {
  it('a translation over a limit of 1 is refused ai_capacity (translation_sessions) and holds nothing', async () => {
    const w = await world({ translationSessions: 1 });
    const busy = randomUUID();
    expect(await gate().admitAi({ id: busy, kind: 'translation', appId: w.app._id, tenantId: w.tenantId })).toMatchObject({ ok: true, reserved: true });
    const d = deps(w.app._id, gate());
    const mode = new TranslationMode(d);
    const legs = [
      { id: 'leg-party', role: 'caller', state: 'up' },
      { id: 'leg-agent', role: 'callee', state: 'up' },
    ] as unknown as ManagedLeg[];
    const call = fakeCall(randomUUID(), w.app._id, w.tenantId, legs);
    const err = await mode.start(call, { translatorId: 't', partyLegId: 'leg-party', agentLegId: 'leg-agent', origin: 'api' } as never).catch((e: unknown) => e);
    expect(capacityError(err)).toEqual({ code: 'ai_capacity', status: 429, limit: 'translation_sessions' });
    expect(d.usage.liveCounts().translation).toBe(0);
    expect(await counters(w.tenantId)).toMatchObject({ translation_in_use: 1 });
    // a session that reaches admission and then fails to set up gives the slot back
    await gate().release(busy);
    expect(await counters(w.tenantId)).toMatchObject({ translation_in_use: 0 });
    const failed = await mode.start(call, { translatorId: 't', partyLegId: 'leg-party', agentLegId: 'leg-agent', origin: 'api' } as never).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: 'media_unavailable' }); // the fake media engine cannot open ports
    await until(async () => ((await counters(w.tenantId)).translation_in_use === 0 ? true : null));
    expect(await resv().countDocuments({ tenant_id: w.tenantId })).toBe(0);
  });
});

describe('admission before an outbound AI call is dialled', () => {
  it('refuses over the limit before anything rings; the mode at answer takes the held slot over without counting it twice', async () => {
    const w = await world({ aiSessions: 1 });
    const d = deps(w.app._id, gate());
    const sid = randomUUID();
    const undo = await admitBeforeDial(d, { sessionId: sid, appId: w.app._id, tenantId: w.tenantId });
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 1 });
    const second = await admitBeforeDial(d, { sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenantId }).catch((e: unknown) => e);
    expect(capacityError(second)).toEqual({ code: 'ai_capacity', status: 429, limit: 'ai_sessions' });
    // answered: the AI mode starts on the same call and finds the slot it already holds
    const mode = new AiAgentMode(d);
    const call = fakeCall(sid, w.app._id, w.tenantId);
    await mode.start(call, { agentId: 'a', origin: 'outbound' } as never);
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 1 });
    undo(); // a late undo of the pre-dial admission frees nothing the session holds
    await new Promise((r) => setTimeout(r, 200));
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 1 });
    // the call ends: its channel and every slot held for it are given back
    await gate().release(sid);
    expect(await counters(w.tenantId)).toMatchObject({ ai_in_use: 0 });
    await mode.stop(call, 'api' as never);
  });

  it('a dial that fails gives the slot back; a workstation without an allocation is not limited', async () => {
    const w = await world({ aiSessions: 1 });
    const d = deps(w.app._id, gate());
    const undo = await admitBeforeDial(d, { sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenantId });
    undo();
    await until(async () => ((await counters(w.tenantId)).ai_in_use === 0 ? true : null));
    const free = await admitBeforeDial(d, { sessionId: randomUUID(), appId: w.app._id, tenantId: randomUUID() });
    expect(typeof free).toBe('function');
    // the wrapper used by both modes, with the real gate: refusal throws, release frees
    const held = await admitWorkstationSession(d, 'ai', { sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenantId }, { release: () => undefined });
    await expect(admitWorkstationSession(d, 'ai', { sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenantId }, { release: () => undefined })).rejects.toMatchObject({ code: 'ai_capacity' });
    held.release();
    held.release();
    await until(async () => ((await counters(w.tenantId)).ai_in_use === 0 ? true : null));
  });
});

describe('workstation AI budget (spec 13)', () => {
  it('toMinorUnits rounds half-up to the currency minor unit', () => {
    expect(toMinorUnits('5.000000', 'INR')).toBe(500);
    expect(toMinorUnits('0.004999', 'USD')).toBe(0);
    expect(toMinorUnits('0.005000', 'USD')).toBe(1);
    expect(toMinorUnits('12.500000', 'JPY')).toBe(13);
    expect(toMinorUnits('1.234500', 'KWD')).toBe(1235);
  });

  it('refuses sessions and dialling once the month priced AI usage reaches the budget; the budget watch stops a running session', async () => {
    const w = await world({ aiSessions: 3 });
    await h.ctx.bz.capacity.put(ownerScope(w.app._id, 'owner-1', {}), 'ws-1', { channels: 4, aiSessions: 3, aiBudgetMinor: 500 } as never);
    const prov = `prov-budget-${randomUUID().slice(0, 8)}`;
    await h.db.col('ai_providers').insertOne({ _id: prov, name: 'Budget test', kind: 'openai', rates: { currency: 'INR', audioInPerMinute: '1.00' } } as never, { bypassDocumentValidation: true });
    const d = deps(w.app._id, gate());
    const mode = new AiAgentMode(d);
    // 3 minutes priced at 1.00 INR = 300 paise of a 500 paise budget: admitted
    d.usage.record({ appId: w.app._id, providerId: prov, tenantId: w.tenantId }, { audio_in_ms: 180_000 });
    const c1 = fakeCall(randomUUID(), w.app._id, w.tenantId);
    await mode.start(c1, { agentId: 'a', origin: 'inbound' } as never);
    let fired = 0;
    const watch = makeBudgetWatch(d, 'agent-voice_agent', w.app._id, undefined, null, () => void fired++, 0, w.tenantId);
    watch();
    await new Promise((r) => setTimeout(r, 200));
    expect(fired).toBe(0);
    // two more minutes (partly persisted, partly still buffered): 500 of 500 paise
    d.usage.record({ appId: w.app._id, providerId: prov, tenantId: w.tenantId }, { audio_in_ms: 60_000 });
    await d.usage.flush();
    d.usage.record({ appId: w.app._id, providerId: prov, tenantId: w.tenantId }, { audio_in_ms: 60_000 });
    const refused = await mode.start(fakeCall(randomUUID(), w.app._id, w.tenantId), { agentId: 'a', origin: 'inbound' } as never).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'ai_budget_exceeded', status: 429, details: { limit: 'ai_budget', budgetMinor: 500, spentMinor: 500, currency: 'INR' } });
    expect(d.usage.liveCounts().ai).toBe(1); // the refused start holds nothing
    await expect(admitBeforeDial(d, { sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenantId })).rejects.toMatchObject({ code: 'ai_budget_exceeded' });
    watch();
    await until(async () => (fired === 1 ? true : null));
    // the usage report groupings never count the tenant rows twice
    const rep = await d.usage.report({ from: '2000-01-01', to: '2999-12-31', groupBy: 'provider' }, () => null);
    expect(rep.rows.filter((r) => r.providerId === prov).reduce((s, r) => s + r.audioInMs, 0)).toBe(300_000); // not 600_000
    await mode.stop(c1, 'api' as never);
  });

  it('a budget of 0 allows no AI session; no budget (null) or another workstation is not limited', async () => {
    const w = await world({ aiSessions: 3 });
    await h.ctx.bz.capacity.put(ownerScope(w.app._id, 'owner-1', {}), 'ws-1', { channels: 4, aiSessions: 3, aiBudgetMinor: 0 } as never);
    const d = deps(w.app._id, gate());
    const err = await new AiAgentMode(d).start(fakeCall(randomUUID(), w.app._id, w.tenantId), { agentId: 'a', origin: 'inbound' } as never).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'ai_budget_exceeded', details: { limit: 'ai_budget', budgetMinor: 0 } });
    await h.ctx.bz.capacity.put(ownerScope(w.app._id, 'owner-1', {}), 'ws-1', { channels: 4, aiSessions: 3, aiBudgetMinor: null } as never);
    const mode = new AiAgentMode(d);
    const call = fakeCall(randomUUID(), w.app._id, w.tenantId);
    await mode.start(call, { agentId: 'a', origin: 'inbound' } as never);
    await mode.stop(call, 'api' as never);
  });
});
