import { VoiceOrchestrator } from '../../src/voice/orchestrator';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function setup(loadForRun: jest.Mock) {
  const audit = { append: jest.fn(async () => undefined) };
  const prompts = { manifest: jest.fn(async () => ({ manifest: {} })), mediaUri: (s: string) => `sound:${s}` };
  const ivr = { loadForRun, settings: jest.fn(async () => ({})) };
  const o = new VoiceOrchestrator({ col: () => ({ findOne: async () => null }) } as Any, audit as Any, () => new Date(), ivr as Any, prompts as Any, {} as Any);
  const stop = jest.fn(async () => undefined);
  o.useAi({ modes: { aiAgent: { stop }, translation: null } } as Any);
  const call: Any = {
    info: () => ({ sessionId: 's1', mode: 'ai_agent', appId: 'appA', legs: [], partyChannelId: 'c1', did: null, from: '+911', modeRef: null }),
    hangup: jest.fn(async () => undefined),
    setMode: jest.fn(async () => undefined),
    logEvent: jest.fn(async () => undefined),
    moh: jest.fn(async () => undefined),
    setTimer: jest.fn(),
    play: jest.fn(async () => 'pb'),
    dial: jest.fn(async () => 'leg'),
  };
  o.attachRuntime({ withManagedCall: async (_sid: string, fn: (c: Any) => Promise<void>) => fn(call) } as Any);
  (o as Any).sessions.set('s1', { lang: '', origin: 'api', did: null, active: 'ai_agent' });
  return { o, call, stop, ivr };
}

describe('review fixes: voice orchestrator', () => {
  it('when the AI mode ends on its own, its worker and media are closed', async () => {
    const { o, call, stop } = setup(jest.fn());
    await o.host.modeFinished(call, { kind: 'hangup', reason: 'provider_error' });
    expect(stop).toHaveBeenCalledWith(call, 'mode_switch');
    expect(call.hangup).toHaveBeenCalled();
  });

  it('an application cannot hand a call over to an IVR flow it does not own', async () => {
    const loadForRun = jest.fn(async () => ({ flowId: 'f1', name: 'x', appId: 'someone-else', version: 1, graph: {}, manifest: {} }));
    const { o, call } = setup(loadForRun);
    await o.stopAi('s1', { handoverTo: { kind: 'ivr', flowId: 'f1' } }, { type: 'application', id: 'k', appId: 'appA' } as Any);
    expect(loadForRun).toHaveBeenCalled();
    expect((o as Any).sessions.get('s1').runner).toBeUndefined();
    expect(call.hangup).toHaveBeenCalled();
  });
});
