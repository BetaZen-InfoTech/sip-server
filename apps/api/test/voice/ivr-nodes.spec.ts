import { CallEventRouter } from '../../src/events/call-event-router';
import type { CallEventDoc, CallSessionDoc } from '../../src/telephony/call-model';
import { initialState, step, type EngineAction, type EngineEnv, type EngineInput, type EngineState } from '../../src/voice/ivr-engine';
import { hasExternalTransfer, IvrGraphSchema, successors, type IvrGraph } from '../../src/voice/ivr-model';
import { DEFAULT_IVR_SETTINGS, simulateGraph } from '../../src/voice/ivr.service';
import { emptyContext, errorsOf, validateGraph } from '../../src/voice/ivr-validator';

/** AI-01 nodes: translation, conference, queue, api_tool, voicemail and callback (model, validator, engine, simulator). */

const graph = (nodes: Record<string, unknown>, over: Partial<IvrGraph> = {}): IvrGraph =>
  ({ schemaVersion: 1, entry: 'main', fallback: 'bye', languages: ['en'], defaultLanguage: 'en', nodes: { bye: { type: 'hangup' }, ...nodes }, ...over }) as IvrGraph;
const env = (g: IvrGraph): EngineEnv => ({ graph: g, caller: '+919000000001', did: '+911140000001', nowMs: Date.UTC(2025, 0, 6, 5, 0, 0), limits: { maxSteps: 300, maxVisits: 10, maxMs: 30 * 60_000 }, media: (k, l) => `m:${k}:${l}` });

class Run {
  s: EngineState;
  all: EngineAction[] = [];
  constructor(readonly e: EngineEnv) {
    this.s = initialState(e);
  }
  feed(i: EngineInput): EngineAction[] {
    const r = step(this.s, i, this.e);
    this.s = r.state;
    this.all.push(...r.actions);
    return r.actions;
  }
  played() {
    return this.feed({ t: 'playback', id: this.s.playing ?? this.s.playSeq, ok: true });
  }
  timer() {
    return this.feed({ t: 'timer', token: this.s.timer! });
  }
  nodes() {
    return this.all.filter((a): a is Extract<EngineAction, { a: 'log' }> => a.a === 'log').map((a) => a.node);
  }
  end() {
    const e = this.all.find((a) => a.a === 'end');
    return e && e.a === 'end' ? e.outcome : null;
  }
  action<T extends EngineAction['a']>(a: T): Extract<EngineAction, { a: T }> | undefined {
    return this.all.find((x) => x.a === a) as Extract<EngineAction, { a: T }> | undefined;
  }
}

const ep = (id: string) => ({ kind: 'endpoint' as const, endpointId: id });
const ctx = () =>
  emptyContext({
    endpoints: new Map([['e1', { enabled: true, appId: null }], ['e2', { enabled: true, appId: null }]]),
    trunks: new Map([['t1', { enabled: true }]]),
    dids: new Map([['t1', new Set(['+911140000001'])]]),
    agents: new Map([['tr1', { kind: 'translator' as const, published: true, archived: false, ownerAppId: null, allowed: true }]]),
  });
const appCtx = () =>
  emptyContext({
    appId: 'app1',
    endpoints: new Map([['e1', { enabled: true, appId: 'app1' }]]),
    webhookEndpoints: new Map([['wh1', { enabled: true, appId: 'app1' }], ['wh2', { enabled: true, appId: 'other' }], ['wh3', { enabled: false, appId: 'app1' }]]),
  });
const codes = (g: unknown, c = ctx()) => validateGraph(g, c).map((i) => `${i.code}@${i.nodeId ?? ''}`);

describe('IVR nodes: model and validator', () => {
  it('accepts a flow that uses every new node and walks its edges', () => {
    const g = graph({
      main: { type: 'collect', prompt: 'ask', variable: 'acct', minDigits: 1, maxDigits: 6, next: 'tool', onFailure: 'bye' },
      tool: { type: 'api_tool', endpointId: 'wh1', tool: 'lookup', params: { account: 'acct' }, outputs: ['plan'], next: 'vm', onFailure: 'bye' },
      vm: { type: 'voicemail', maxSeconds: 60, next: 'cb', onFailure: 'bye' },
      cb: { type: 'callback', delayMinutes: 5, next: 'conf', onFailure: 'bye' },
      conf: { type: 'conference', targets: [ep('e1')], onFailure: 'q' },
      q: { type: 'queue', targets: [ep('e1')], onFailure: 'tx' },
      tx: { type: 'translation', target: ep('e1'), translatorId: 'tr1', onFailure: 'bye' },
    });
    expect(IvrGraphSchema.safeParse(g).success).toBe(true);
    expect(successors(g.nodes.tool!).map((s) => s.to)).toEqual(['vm', 'bye']);
    expect(successors(g.nodes.q!).map((s) => s.to)).toEqual(['tx']);
    // an owner flow cannot use the API tool, an application flow can
    expect(codes(g, ctx())).toContain('target_not_allowed@tool');
    expect(codes(g, appCtx()).filter((c) => c.startsWith('target_not_allowed@tool'))).toEqual([]);
  });

  it('API tool: endpoint ownership, sensitive and unknown variables, duplicate outputs', () => {
    const base = (over: Record<string, unknown>, collectOver: Record<string, unknown> = {}) =>
      graph({
        main: { type: 'collect', prompt: 'ask', variable: 'acct', minDigits: 1, maxDigits: 6, next: 'tool', onFailure: 'bye', ...collectOver },
        tool: { type: 'api_tool', endpointId: 'wh1', tool: 'lookup', params: { account: 'acct' }, outputs: ['plan'], next: 'bye', onFailure: 'bye', ...over },
      });
    expect(errorsOf(validateGraph(base({}), appCtx()))).toEqual([]);
    expect(codes(base({ endpointId: 'wh2' }), appCtx())).toContain('target_not_allowed@tool');
    expect(codes(base({ endpointId: 'wh3' }), appCtx())).toContain('target_not_found@tool');
    expect(codes(base({ endpointId: 'missing' }), appCtx())).toContain('target_not_found@tool');
    expect(codes(base({}, { sensitive: true }), appCtx())).toContain('sensitive_variable@tool'); // a PIN is never sent to an application
    expect(codes(base({ params: { account: 'ghost' } }), appCtx())).toContain('variable_unknown@tool');
    expect(codes(base({ outputs: ['plan', 'plan'] }), appCtx())).toContain('duplicate_option@tool');
    expect(IvrGraphSchema.safeParse(base({ tool: 'Bad Tool' })).success).toBe(false);
    expect(IvrGraphSchema.safeParse(base({ timeoutSec: 11 })).success).toBe(false);
  });

  it('targets are checked like transfer targets (every member of a conference or queue)', () => {
    const g = graph({ main: { type: 'queue', targets: [ep('e1'), ep('ghost'), { kind: 'external', trunkId: 't1', number: '+14155550123', callerDid: '+911140000001' }], onFailure: 'bye' } });
    const c = codes(g);
    expect(c).toContain('target_not_found@main');
    expect(c).toContain('external_not_allowed@main'); // prefix
    expect(codes(graph({ main: { type: 'conference', targets: [{ kind: 'external', trunkId: 't1', number: '+919876543210', callerDid: '+911140000001' }], onFailure: 'bye' } }), appCtx())).toContain('target_not_allowed@main');
    expect(IvrGraphSchema.safeParse(graph({ main: { type: 'queue', targets: [], onFailure: 'bye' } })).success).toBe(false);
    expect(IvrGraphSchema.safeParse(graph({ main: { type: 'conference', targets: Array.from({ length: 9 }, () => ep('e1')), onFailure: 'bye' } })).success).toBe(false);
  });

  it('translation needs a published translator', () => {
    expect(codes(graph({ main: { type: 'translation', target: ep('e1'), translatorId: 'nope', onFailure: 'bye' } }))).toContain('target_not_found@main');
    expect(errorsOf(validateGraph(graph({ main: { type: 'translation', target: ep('e1'), translatorId: 'tr1', onFailure: 'bye' } }), ctx()))).toEqual([]);
  });

  it('an external number in any dial node counts as an external transfer; a loop through a voicemail waits, a loop through a callback does not', () => {
    const ext = { kind: 'external' as const, trunkId: 't1', number: '+919876543210', callerDid: '+911140000001' };
    expect(hasExternalTransfer(graph({ main: { type: 'conference', targets: [ep('e1'), ext], onFailure: 'bye' } }))).toBe(true);
    expect(hasExternalTransfer(graph({ main: { type: 'queue', targets: [ep('e1')], onFailure: 'bye' } }))).toBe(false);
    expect(codes(graph({ main: { type: 'callback', next: 'main2', onFailure: 'bye' }, main2: { type: 'callback', next: 'main', onFailure: 'bye' } })).some((c) => c.startsWith('unguarded_cycle'))).toBe(true);
    expect(codes(graph({ main: { type: 'voicemail', next: 'main', onFailure: 'bye' } })).some((c) => c.startsWith('unguarded_cycle'))).toBe(false);
  });

  it('speech input, WhatsApp and SMS stay blocked with the reason', () => {
    for (const type of ['speech_input', 'whatsapp', 'sms']) {
      const issues = validateGraph({ ...graph({ main: { type: 'play', prompt: 'x', next: 'n' } }), nodes: { bye: { type: 'hangup' }, main: { type: 'play', prompt: 'x', next: 'n' }, n: { type } } }, ctx());
      const i = issues.find((x) => x.code === 'node_type_not_supported');
      expect(i?.nodeId).toBe('n');
      expect(i?.message).toMatch(/blocked/);
    }
  });
});

describe('IVR nodes: engine', () => {
  it('conference rings everybody (all) and ends as transferred on the first answer; queue uses mode first', () => {
    for (const [type, mode] of [['conference', 'all'], ['queue', 'first']] as const) {
      const r = new Run(env(graph({ main: { type, targets: [ep('a'), ep('b')], ringTimeoutSec: 15, onFailure: 'bye' } })));
      r.feed({ t: 'start' });
      expect(r.action('dialGroup')).toEqual({ a: 'dialGroup', targets: [ep('a'), ep('b')], timeoutSec: 15, mode });
      expect(r.action('ringback')).toMatchObject({ on: true });
      r.feed({ t: 'dial', result: 'answered' });
      expect(r.action('setMode')).toBeDefined();
      expect(r.end()).toBe('transferred');
    }
  });

  it('a group nobody answers continues at onFailure', () => {
    const r = new Run(env(graph({ main: { type: 'queue', targets: [ep('a')], onFailure: 'bye' } })));
    r.feed({ t: 'start' });
    r.feed({ t: 'dial', result: 'failed' });
    expect(r.nodes()).toEqual(['main', 'bye']);
    expect(r.end()).toBe('hangup');
  });

  it('a group announces first when asked', () => {
    const r = new Run(env(graph({ main: { type: 'conference', targets: [ep('a')], announcePrompt: 'joining', onFailure: 'bye' } })));
    r.feed({ t: 'start' });
    expect(r.action('dialGroup')).toBeUndefined();
    r.played();
    expect(r.action('dialGroup')).toBeDefined();
  });

  it('translation dials, then starts the translator and ends as translation', () => {
    const r = new Run(env(graph({ main: { type: 'translation', target: ep('a'), translatorId: 'tr1', onFailure: 'bye' } })));
    r.feed({ t: 'start' });
    expect(r.action('dial')).toMatchObject({ target: ep('a'), timeoutSec: 30 });
    r.feed({ t: 'dial', result: 'answered' });
    expect(r.action('startTranslation')).toEqual({ a: 'startTranslation', translatorId: 'tr1' });
    expect(r.end()).toBe('translation');
  });

  it('api_tool sends only the named non-sensitive variables, stores only the declared outputs and goes on', () => {
    const r = new Run(env(graph({
      main: { type: 'collect', prompt: 'ask', variable: 'acct', minDigits: 2, maxDigits: 2, next: 'tool', onFailure: 'bye' },
      tool: { type: 'api_tool', endpointId: 'wh1', tool: 'lookup', params: { account: 'acct' }, outputs: ['plan'], timeoutSec: 3, next: 'check', onFailure: 'bye' },
      check: { type: 'condition', rules: [{ when: { source: 'variable', variable: 'plan', op: 'equals', value: 'gold' }, next: 'vip' }], else: 'bye' },
      vip: { type: 'play', prompt: 'vip', next: 'bye' },
    })));
    r.feed({ t: 'start' });
    r.played();
    r.feed({ t: 'digit', d: '4' });
    r.feed({ t: 'digit', d: '2' });
    const tool = r.action('apiTool')!;
    expect(tool).toMatchObject({ node: 'tool', endpointId: 'wh1', tool: 'lookup', params: { account: '42' }, outputs: ['plan'], timeoutSec: 3 });
    r.feed({ t: 'task', id: tool.id, ok: true, vars: { plan: 'gold', extra: 'ignored' } });
    expect(r.s.vars).toEqual({ acct: '42', plan: 'gold' });
    expect(r.nodes()).toEqual(['main', 'tool', 'check', 'vip']);
  });

  it('api_tool: a failure, a missing or over-long output, a late answer and a stale answer all end at onFailure or are ignored', () => {
    const g = () => graph({ main: { type: 'api_tool', endpointId: 'wh1', tool: 't', outputs: ['plan'], next: 'ok', onFailure: 'bye' }, ok: { type: 'play', prompt: 'ok', next: 'bye' } });
    const failing = (vars: Record<string, string> | undefined, ok = true) => {
      const r = new Run(env(g()));
      r.feed({ t: 'start' });
      r.feed({ t: 'task', id: r.action('apiTool')!.id, ok, ...(vars ? { vars } : {}) });
      return r.nodes();
    };
    expect(failing({ plan: 'x' })).toEqual(['main', 'ok']);
    expect(failing({ plan: 'x' }, false)).toEqual(['main', 'bye']);
    expect(failing(undefined)).toEqual(['main', 'bye']);
    expect(failing({ plan: 'x'.repeat(65) })).toEqual(['main', 'bye']);
    // the safety timer: no answer in time
    const t = new Run(env(g()));
    t.feed({ t: 'start' });
    const id = t.action('apiTool')!.id;
    t.timer();
    expect(t.nodes()).toEqual(['main', 'bye']);
    t.feed({ t: 'task', id, ok: true, vars: { plan: 'x' } }); // too late
    expect(t.s.vars).toEqual({});
    // a stale id is ignored
    const s = new Run(env(g()));
    s.feed({ t: 'start' });
    s.feed({ t: 'task', id: 999, ok: true, vars: { plan: 'x' } });
    expect(s.nodes()).toEqual(['main']);
  });

  it('voicemail: greeting, record, # or the time limit stops it, then the next node; a start failure goes to onFailure', () => {
    const g = () => graph({ main: { type: 'voicemail', greetingPrompt: 'leave', maxSeconds: 30, next: 'thanks', onFailure: 'bye' }, thanks: { type: 'play', prompt: 'thanks', next: 'bye' } });
    const a = new Run(env(g()));
    a.feed({ t: 'start' });
    expect(a.action('voicemailStart')).toBeUndefined(); // the greeting plays first
    a.played();
    expect(a.action('voicemailStart')).toEqual({ a: 'voicemailStart', maxSec: 30 });
    a.feed({ t: 'digit', d: '5' }); // other keys do nothing
    expect(a.action('voicemailStop')).toBeUndefined();
    a.feed({ t: 'digit', d: '#' });
    const stop = a.action('voicemailStop')!;
    a.feed({ t: 'task', id: stop.id, ok: true });
    expect(a.nodes()).toEqual(['main', 'thanks']);

    const b = new Run(env(g()));
    b.feed({ t: 'start' });
    b.played();
    b.timer(); // the maximum length
    expect(b.action('voicemailStop')).toBeDefined();
    b.feed({ t: 'task', id: b.action('voicemailStop')!.id, ok: true });
    expect(b.nodes()).toEqual(['main', 'thanks']);

    const c = new Run(env(g()));
    c.feed({ t: 'start' });
    c.played();
    c.feed({ t: 'task', id: 0, ok: false }); // the recording could not start
    expect(c.nodes()).toEqual(['main', 'bye']);
  });

  it('voicemail without a greeting records at once', () => {
    const r = new Run(env(graph({ main: { type: 'voicemail', next: 'bye', onFailure: 'bye' } })));
    r.feed({ t: 'start' });
    expect(r.action('voicemailStart')).toEqual({ a: 'voicemailStart', maxSec: 120 });
  });

  it('callback asks for one request and continues; a refusal goes to onFailure', () => {
    const g = () => graph({ main: { type: 'callback', delayMinutes: 10, next: 'thanks', onFailure: 'bye' }, thanks: { type: 'play', prompt: 'thanks', next: 'bye' } });
    const ok = new Run(env(g()));
    ok.feed({ t: 'start' });
    expect(ok.action('callback')).toMatchObject({ delayMinutes: 10 });
    ok.feed({ t: 'task', id: ok.action('callback')!.id, ok: true });
    expect(ok.nodes()).toEqual(['main', 'thanks']);
    const no = new Run(env(g()));
    no.feed({ t: 'start' });
    no.feed({ t: 'task', id: no.action('callback')!.id, ok: false });
    expect(no.nodes()).toEqual(['main', 'bye']);
  });

  it('the simulator walks the new nodes with scripted results', () => {
    const g = graph({
      main: { type: 'api_tool', endpointId: 'wh1', tool: 't', outputs: ['plan'], next: 'cb', onFailure: 'bye' },
      cb: { type: 'callback', next: 'vm', onFailure: 'bye' },
      vm: { type: 'voicemail', maxSeconds: 20, next: 'q', onFailure: 'bye' },
      q: { type: 'queue', targets: [ep('e1'), ep('e2')], onFailure: 'bye' },
    });
    const sim = (inputs: Parameters<typeof simulateGraph>[2]['inputs']) => simulateGraph(g, DEFAULT_IVR_SETTINGS, { caller: '+919000000001', did: null, at: new Date(), inputs });
    const ok = sim([{ timeout: true }, { dial: 'answered' }]);
    expect(ok.steps.map((s) => s.action)).toEqual(expect.arrayContaining(['api_tool', 'callback', 'voicemail_record', 'voicemail_stop', 'dial_group']));
    expect(ok.end.reason).toBe('transfer');
    const failed = sim([{ task: 'failed' }]);
    expect(failed.steps.filter((s) => s.action === 'enter').map((s) => s.node)).toEqual(['main', 'bye']);
  });
});

describe('IVR nodes: public events', () => {
  const router = new CallEventRouter(null as never, null as never, null as never);
  const session = { _id: 's1', legs: [] } as unknown as CallSessionDoc;
  const ev = (type: string, seq: number, data: Record<string, unknown>) => ({ type, seq, data, leg_id: null, at: new Date() }) as unknown as CallEventDoc;

  it('voicemail_ready, callback_requested and a handover ring offer reach the application', () => {
    expect(router.map(session, ev('voicemail_ready', 7, { recordingId: 'r1', durationSec: 12, flowId: 'f1', node: 'vm' }))).toEqual([
      { type: 'voicemail.ready', dedupeKey: 's1:7', extra: { voicemail: { recordingId: 'r1', durationSeconds: 12, flowId: 'f1', node: 'vm' } } },
    ]);
    expect(router.map(session, ev('callback_requested', 8, { callbackId: 'c1', flowId: 'f1', node: 'cb', number: '+919812345678', dueAt: '2026-01-01T00:00:00.000Z' }))).toEqual([
      { type: 'callback.requested', dedupeKey: 's1:8', extra: { callback: { id: 'c1', flowId: 'f1', node: 'cb', number: '+919812345678', dueAt: '2026-01-01T00:00:00.000Z' } } },
    ]);
    const [ringing] = router.map(session, ev('ring_offered', 9, { ring: true, handover: true, ringExpiresAt: '2026-01-01T00:00:30.000Z', targetVoiceAccountId: 'va1' }));
    expect(ringing).toMatchObject({ type: 'call.ringing', dedupeKey: 's1:ringing:9', extra: { ring: { mode: 'claim', handover: true, answerPath: '/v1/calls/s1/answer', targetVoiceAccountId: 'va1' } } });
    // A second offer is a new event, a second cancel too; the first ones keep their old keys.
    expect(router.map(session, ev('ring_cancelled', 10, { reason: 'timeout', handover: true }))[0]!.dedupeKey).toBe('s1:ring_cancelled:10');
    expect(router.map(session, ev('ring_cancelled', 11, { reason: 'timeout' }))[0]!.dedupeKey).toBe('s1:ring_cancelled');
  });
});
