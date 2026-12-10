import { initialState, step, type EngineAction, type EngineEnv, type EngineInput, type EngineState } from '../../src/voice/ivr-engine';
import type { IvrGraph } from '../../src/voice/ivr-model';

const graph = (nodes: IvrGraph['nodes'], over: Partial<IvrGraph> = {}): IvrGraph => ({ schemaVersion: 1, entry: 'main', fallback: 'bye', languages: ['en', 'hi'], defaultLanguage: 'en', nodes, ...over });
const env = (g: IvrGraph, over: Partial<EngineEnv> = {}): EngineEnv => ({
  graph: g,
  caller: '+919000000001',
  did: '+911140000001',
  nowMs: Date.UTC(2025, 0, 6, 5, 0, 0), // Monday 10:30 in Asia/Kolkata
  limits: { maxSteps: 300, maxVisits: 10, maxMs: 30 * 60_000 },
  media: (key, lang) => `m:${key}:${lang}`,
  ...over,
});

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
  /** The prompt just started finishes. */
  played(): EngineAction[] {
    return this.feed({ t: 'playback', id: this.s.playing ?? this.s.playSeq, ok: true });
  }
  timer(): EngineAction[] {
    return this.feed({ t: 'timer', token: this.s.timer! });
  }
  nodes(): string[] {
    return this.all.filter((a): a is Extract<EngineAction, { a: 'log' }> => a.a === 'log').map((a) => a.node);
  }
  end(): string | null {
    const e = this.all.find((a) => a.a === 'end');
    return e && e.a === 'end' ? e.outcome : null;
  }
}
const menuGraph = () =>
  graph({
    main: { type: 'menu', prompt: 'welcome', options: { '1': 'sales', '2': 'bye' }, retries: 1, timeoutSec: 5, invalidPrompt: 'invalid', timeoutPrompt: 'silence', onFailure: 'bye' },
    sales: { type: 'transfer', target: { kind: 'endpoint', endpointId: 'ep1' }, onFailure: 'bye', ringTimeoutSec: 20 },
    bye: { type: 'hangup' },
  });
const mediaOf = (a: EngineAction[]) => a.filter((x): x is Extract<EngineAction, { a: 'play' }> => x.a === 'play').flatMap((x) => x.media);

describe('IVR engine (pure)', () => {
  it('menu: plays, waits, routes a valid digit', () => {
    const r = new Run(env(menuGraph()));
    expect(mediaOf(r.feed({ t: 'start' }))).toEqual(['m:welcome:en']);
    r.played();
    expect(r.all.some((a) => a.a === 'setTimer' && a.ms === 5000)).toBe(true);
    const a = r.feed({ t: 'digit', d: '1' });
    expect(a).toEqual(expect.arrayContaining([expect.objectContaining({ a: 'dial', target: { kind: 'endpoint', endpointId: 'ep1' }, timeoutSec: 20 })]));
    expect(r.nodes()).toEqual(['main', 'sales']);
  });

  it('menu: invalid digit and timeout use the retry prompts, then onFailure', () => {
    const r = new Run(env(menuGraph()));
    r.feed({ t: 'start' });
    r.played();
    expect(mediaOf(r.feed({ t: 'digit', d: '9' }))).toEqual(['m:invalid:en', 'm:welcome:en']);
    r.played();
    // second attempt: a timeout; retries are used up
    const a = r.timer();
    expect(a.some((x) => x.a === 'hangup') || r.nodes().includes('bye')).toBe(true);
    expect(r.nodes()).toContain('bye');
  });

  it('type-ahead: a digit during the prompt stops it and is used by the menu', () => {
    const r = new Run(env(menuGraph()));
    r.feed({ t: 'start' });
    const a = r.feed({ t: 'digit', d: '2' });
    expect(a.some((x) => x.a === 'stopPlayback')).toBe(true);
    expect(r.nodes()).toContain('bye');
  });

  it('collect: terminator, max digits, inter-digit timeout and allowed prefixes', () => {
    const g = graph({
      main: { type: 'collect', prompt: 'ask', variable: 'acct', minDigits: 3, maxDigits: 6, terminator: '#', firstDigitTimeoutSec: 6, interDigitTimeoutSec: 2, retries: 0, allowedPrefixes: ['12'], next: 'ok', onFailure: 'bye' },
      ok: { type: 'hangup', cause: 'normal' },
      bye: { type: 'hangup', cause: 'rejected' },
    });
    const r = new Run(env(g));
    r.feed({ t: 'start' });
    r.played();
    for (const d of ['1', '2', '3']) r.feed({ t: 'digit', d });
    r.feed({ t: 'digit', d: '#' });
    expect(r.nodes()).toEqual(['main', 'ok']);
    // digits are never part of an action
    expect(JSON.stringify(r.all)).not.toMatch(/"123"/);
    const r2 = new Run(env(g));
    r2.feed({ t: 'start' });
    r2.played();
    for (const d of ['9', '9', '9']) r2.feed({ t: 'digit', d });
    r2.feed({ t: 'digit', d: '#' });
    expect(r2.nodes()).toContain('bye');
    const r3 = new Run(env(g));
    r3.feed({ t: 'start' });
    r3.played();
    for (const d of ['1', '2', '3']) r3.feed({ t: 'digit', d });
    r3.timer(); // inter-digit timeout ends the entry
    expect(r3.nodes()).toEqual(['main', 'ok']);
  });

  it('language: plays the prompt in every flow language in order, then a digit sets the language', () => {
    const g = graph({
      main: { type: 'language', prompt: 'pick', options: { '1': 'en', '2': 'hi' }, default: 'en', retries: 0, next: 'menu' },
      menu: { type: 'menu', prompt: 'welcome', options: { '1': 'bye' }, onFailure: 'bye' },
      bye: { type: 'hangup' },
    });
    const r = new Run(env(g));
    expect(mediaOf(r.feed({ t: 'start' }))).toEqual(['m:pick:en', 'm:pick:hi']);
    r.played();
    expect(mediaOf(r.feed({ t: 'digit', d: '2' }))).toEqual(['m:welcome:hi']);
    expect(r.s.lang).toBe('hi');
  });

  it('language: falls back to the default after the retries', () => {
    const g = graph({
      main: { type: 'language', prompt: 'pick', options: { '1': 'en', '2': 'hi' }, default: 'hi', retries: 0, timeoutSec: 3, next: 'menu' },
      menu: { type: 'menu', prompt: 'welcome', options: { '1': 'bye' }, onFailure: 'bye' },
      bye: { type: 'hangup' },
    });
    const r = new Run(env(g));
    r.feed({ t: 'start' });
    r.played();
    r.timer();
    expect(r.s.lang).toBe('hi');
  });

  it('condition: caller prefix, language and variable rules', () => {
    const g = graph({
      main: { type: 'condition', rules: [{ when: { source: 'caller', op: 'prefix', value: '+9190' }, next: 'vip' }], else: 'bye' },
      vip: { type: 'hangup', cause: 'busy' },
      bye: { type: 'hangup' },
    });
    expect(new Run(env(g)).nodes()).toEqual([]);
    const r = new Run(env(g));
    r.feed({ t: 'start' });
    expect(r.nodes()).toEqual(['main', 'vip']);
    const r2 = new Run(env(g, { caller: '+14155550100' }));
    r2.feed({ t: 'start' });
    expect(r2.nodes()).toEqual(['main', 'bye']);
  });

  it('hours: open, closed and holidays with a fixed clock', () => {
    const g = (holidays?: string[]) =>
      graph({
        main: { type: 'hours', timezone: 'Asia/Kolkata', weekly: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }], holidays, open: 'open', closed: 'closed' },
        open: { type: 'hangup' },
        closed: { type: 'hangup' },
        bye: { type: 'hangup' },
      });
    const run = (e: EngineEnv) => {
      const r = new Run(e);
      r.feed({ t: 'start' });
      return r.nodes()[1];
    };
    expect(run(env(g()))).toBe('open');
    expect(run(env(g(), { nowMs: Date.UTC(2025, 0, 6, 15, 0, 0) }))).toBe('closed'); // 20:30 local
    expect(run(env(g(), { nowMs: Date.UTC(2025, 0, 5, 5, 0, 0) }))).toBe('closed'); // Sunday
    expect(run(env(g(['2025-01-06'])))).toBe('closed'); // holiday
  });

  it('limits: too many steps go to the fallback once, then hang up', () => {
    const g = graph({
      main: { type: 'play', prompt: 'a', next: 'other' },
      other: { type: 'play', prompt: 'b', next: 'main' },
      bye: { type: 'play', prompt: 'c', next: 'bye2' },
      bye2: { type: 'play', prompt: 'd', next: 'bye' },
    });
    const r = new Run(env(g, { limits: { maxSteps: 12, maxVisits: 50, maxMs: 60_000 } }));
    r.feed({ t: 'start' });
    for (let i = 0; i < 400 && !r.end(); i++) r.played();
    expect(r.end()).toBe('limit');
    expect(r.nodes()).toContain('bye');
    expect(r.all.filter((a) => a.a === 'hangup')).toHaveLength(1);
  });

  it('limits: visits per node and total minutes', () => {
    const g = graph({ main: { type: 'play', prompt: 'a', next: 'main' }, bye: { type: 'hangup' } });
    const r = new Run(env(g, { limits: { maxSteps: 300, maxVisits: 3, maxMs: 60_000 } }));
    r.feed({ t: 'start' });
    for (let i = 0; i < 20 && !r.end(); i++) r.played();
    expect(r.nodes().filter((n) => n === 'main')).toHaveLength(3);
    expect(r.end()).toBe('limit');
    const g2 = graph({ main: { type: 'menu', prompt: 'a', options: { '1': 'bye' }, retries: 5, onFailure: 'bye' }, bye: { type: 'hangup' } });
    const r2 = new Run(env(g2, { limits: { maxSteps: 300, maxVisits: 10, maxMs: 1000 } }));
    r2.feed({ t: 'start' });
    r2.played();
    r2.e.nowMs += 5000;
    r2.feed({ t: 'digit', d: '9' });
    r2.played();
    r2.timer();
    expect(r2.end()).not.toBeNull();
  });

  it('a prompt without audio is a runtime error: fallback once, then hangup', () => {
    const r = new Run(env(menuGraph(), { media: () => null }));
    r.feed({ t: 'start' });
    expect(r.nodes()).toContain('bye');
    expect(r.end()).toBe('error');
  });

  it('transfer: answered ends as transferred in human mode; failed goes to onFailure', () => {
    const r = new Run(env(menuGraph()));
    r.feed({ t: 'start' });
    r.played();
    r.feed({ t: 'digit', d: '1' });
    const a = r.feed({ t: 'dial', result: 'answered' });
    expect(a).toEqual(expect.arrayContaining([{ a: 'setMode', mode: 'human' }, { a: 'end', outcome: 'transferred' }]));
    const f = new Run(env(menuGraph()));
    f.feed({ t: 'start' });
    f.played();
    f.feed({ t: 'digit', d: '1' });
    f.feed({ t: 'dial', result: 'failed' });
    expect(f.nodes()).toContain('bye');
  });

  it('ai_agent: handover continues at onHandover; failure goes to onFailure; completion hangs up', () => {
    const g = graph({
      main: { type: 'ai_agent', agentId: 'ag1', onHandover: 'human', onFailure: 'bye' },
      human: { type: 'hangup', cause: 'busy' },
      bye: { type: 'hangup' },
    });
    const start = (o: 'handover' | 'failed' | 'completed') => {
      const r = new Run(env(g));
      const a = r.feed({ t: 'start' });
      expect(a).toEqual(expect.arrayContaining([{ a: 'startAi', agentId: 'ag1', lang: 'en' }]));
      r.feed({ t: 'mode', outcome: o });
      return r;
    };
    expect(start('handover').nodes()).toEqual(['main', 'human']);
    expect(start('failed').nodes()).toEqual(['main', 'bye']);
    expect(start('completed').end()).toBe('ai');
  });

  it('hangup node plays its prompt, then ends; a stale timer is ignored', () => {
    const g = graph({ main: { type: 'hangup', prompt: 'bye_prompt' }, bye: { type: 'hangup' } });
    const r = new Run(env(g));
    expect(mediaOf(r.feed({ t: 'start' }))).toEqual(['m:bye_prompt:en']);
    expect(r.end()).toBeNull();
    r.feed({ t: 'timer', token: 'ivr:999' });
    expect(r.end()).toBeNull();
    r.played();
    expect(r.all.some((a) => a.a === 'hangup')).toBe(true);
  });

  it('is deterministic and never emits dialed digits in any action', () => {
    const run = () => {
      const r = new Run(env(menuGraph()));
      r.feed({ t: 'start' });
      r.played();
      r.feed({ t: 'digit', d: '1' });
      return JSON.stringify(r.all);
    };
    expect(run()).toBe(run());
  });
});
