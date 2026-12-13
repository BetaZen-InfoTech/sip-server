import { hasExternalTransfer, IvrGraphSchema, templateGraph, type IvrGraph } from '../../src/voice/ivr-model';
import { emptyContext, errorsOf, validateGraph, warningsOf } from '../../src/voice/ivr-validator';

const base = (): IvrGraph => ({
  schemaVersion: 1,
  entry: 'main',
  fallback: 'bye',
  languages: ['en', 'hi'],
  defaultLanguage: 'en',
  nodes: {
    main: { type: 'menu', prompt: 'welcome', options: { '1': 'sales', '2': 'bye' }, onFailure: 'bye' },
    sales: { type: 'transfer', target: { kind: 'endpoint', endpointId: 'ep1' }, onFailure: 'bye' },
    bye: { type: 'hangup' },
  },
});
const ctx = () => emptyContext({ endpoints: new Map([['ep1', { enabled: true, appId: null }]]), trunks: new Map([['t1', { enabled: true }]]), dids: new Map([['t1', new Set(['+911140000001'])]]) });
const codes = (g: unknown, c = ctx()) => validateGraph(g, c).map((i) => i.code);
const mutate = (fn: (g: IvrGraph) => void): IvrGraph => {
  const g = structuredClone(base());
  fn(g);
  return g;
};

describe('IVR graph schema and validator', () => {
  it('accepts a sound graph and the template graph', () => {
    expect(errorsOf(validateGraph(base(), ctx()))).toEqual([]);
    expect(IvrGraphSchema.safeParse(templateGraph(['en'], 'en')).success).toBe(true);
    expect(errorsOf(validateGraph(templateGraph(['en'], 'en'), ctx()))).toEqual([]);
  });

  it('rejects unknown keys, bad ids and unsupported node types', () => {
    expect(codes({ ...base(), extra: 1 })).toContain('schema');
    expect(codes(mutate((g) => (g.nodes['Bad Id'] = { type: 'hangup' })))).toContain('schema');
    const g = base() as unknown as { nodes: Record<string, unknown> };
    g.nodes.q = { type: 'speech_input' };
    expect(codes(g)).toContain('node_type_not_supported');
  });

  it('reports a missing entry, fallback and dangling references', () => {
    expect(codes(mutate((g) => (g.entry = 'nope')))).toContain('entry_missing');
    expect(codes(mutate((g) => (g.fallback = 'nope')))).toContain('fallback_missing');
    expect(codes(mutate((g) => ((g.nodes.main as { options: Record<string, string> }).options['3'] = 'ghost')))).toContain('dangling_next');
  });

  it('warns about unreachable nodes', () => {
    const issues = validateGraph(mutate((g) => (g.nodes.lonely = { type: 'hangup' })), ctx());
    expect(warningsOf(issues).map((i) => i.code)).toContain('unreachable_node');
    expect(errorsOf(issues)).toEqual([]);
  });

  it('refuses a cycle without a guard (strongly connected component) but allows a retry loop that can leave', () => {
    const loop = mutate((g) => {
      g.nodes.a = { type: 'play', prompt: 'p', next: 'b' };
      g.nodes.b = { type: 'play', prompt: 'p', next: 'a' };
      (g.nodes.main as { options: Record<string, string> }).options['3'] = 'a';
    });
    expect(codes(loop)).toContain('unguarded_cycle');
    const ok = mutate((g) => (g.nodes.hello = { type: 'play', prompt: 'p', next: 'main' }));
    (ok.nodes.main as { options: Record<string, string> }).options['3'] = 'hello';
    expect(codes(ok)).not.toContain('unguarded_cycle');
  });

  it('refuses a flow with no way to end', () => {
    const g = mutate((x) => {
      x.nodes = { main: { type: 'menu', prompt: 'w', options: { '1': 'main' }, onFailure: 'main' } };
      x.fallback = 'main';
    });
    expect(codes(g)).toEqual(expect.arrayContaining(['no_exit']));
  });

  it('checks digit bounds, time formats, hours and languages', () => {
    const collect = mutate((g) => {
      g.nodes.c = { type: 'collect', prompt: 'p', variable: 'acct', minDigits: 8, maxDigits: 4, next: 'bye', onFailure: 'bye' };
      (g.nodes.main as { options: Record<string, string> }).options['3'] = 'c';
    });
    expect(codes(collect)).toContain('min_gt_max');
    const hours = mutate((g) => {
      g.nodes.h = { type: 'hours', timezone: 'Not/AZone', weekly: [{ days: [1], from: '09:00', to: '18:00' }], open: 'bye', closed: 'bye' };
      (g.nodes.main as { options: Record<string, string> }).options['3'] = 'h';
    });
    expect(codes(hours)).toContain('hours_invalid');
    const badTime = mutate((g) => {
      g.nodes.h = { type: 'hours', timezone: 'Asia/Kolkata', weekly: [{ days: [1], from: '19:00', to: '18:00' }], open: 'bye', closed: 'bye' };
      (g.nodes.main as { options: Record<string, string> }).options['3'] = 'h';
    });
    expect(codes(badTime)).toContain('bad_time');
    const language = mutate((g) => {
      g.nodes.l = { type: 'language', prompt: 'p', options: { '1': 'en', '2': 'fr' }, default: 'en', next: 'bye' };
      (g.nodes.main as { options: Record<string, string> }).options['3'] = 'l';
    });
    expect(codes(language)).toContain('language_not_in_flow');
    const dup = mutate((g) => {
      g.nodes.l = { type: 'language', prompt: 'p', options: { '1': 'en', '2': 'en' }, default: 'en', next: 'bye' };
      (g.nodes.main as { options: Record<string, string> }).options['3'] = 'l';
    });
    expect(codes(dup)).toContain('duplicate_option');
  });

  it('checks prompts coverage per language', () => {
    const c = ctx();
    c.promptCoverage = new Map([['welcome', new Set(['en'])]]);
    const issues = validateGraph(base(), c);
    expect(issues.some((i) => i.code === 'prompt_language_missing' && i.severity === 'warning')).toBe(true);
    c.promptCoverage = new Map();
    expect(codes(base(), c)).toContain('prompt_missing');
  });

  it('checks transfer targets, external numbers and the caller id of the trunk', () => {
    expect(codes(mutate((g) => ((g.nodes.sales as { target: unknown }).target = { kind: 'endpoint', endpointId: 'zz' })))).toContain('target_not_found');
    const ext = (number: string, callerDid = '+911140000001') => mutate((g) => ((g.nodes.sales as { target: unknown }).target = { kind: 'external', trunkId: 't1', number, callerDid }));
    expect(errorsOf(validateGraph(ext('+919876543210'), ctx()))).toEqual([]);
    expect(codes(ext('+14155550100'))).toContain('external_not_allowed');
    expect(codes(ext('+919876543210', '+911149999999'))).toContain('external_not_allowed');
    const app = ctx();
    app.appId = 'app-1';
    expect(codes(ext('+919876543210'), app)).toContain('target_not_allowed');
  });

  it('checks AI agents: published, not archived, allowed', () => {
    const g = mutate((x) => {
      x.nodes.ai = { type: 'ai_agent', agentId: 'ag1', onFailure: 'bye' };
      (x.nodes.main as { options: Record<string, string> }).options['3'] = 'ai';
    });
    const agent = (o: object) => emptyContext({ endpoints: ctx().endpoints, agents: new Map([['ag1', { kind: 'voice_agent' as const, published: true, archived: false, ownerAppId: null, allowed: true, ...o }]]) });
    expect(errorsOf(validateGraph(g, agent({})))).toEqual([]);
    expect(codes(g, agent({ published: false }))).toContain('agent_not_published');
    expect(codes(g, agent({ allowed: false }))).toContain('target_not_allowed');
    expect(codes(g)).toContain('target_not_found');
  });

  it('enforces the node and size limits', () => {
    const many = mutate((g) => {
      for (let i = 0; i < 200; i++) g.nodes[`n${i}`] = { type: 'hangup' };
    });
    expect(codes(many)).toContain('schema');
    const huge = mutate((g) => {
      g.nodes.main = { type: 'hangup', label: 'x'.repeat(80) };
      g.layout = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`n${i}`, { x: 1.123456789012, y: 2.123456789012 }]));
    });
    expect(codes(huge)).toEqual(expect.arrayContaining(['too_large']));
  });

  it('detects an external transfer', () => {
    expect(hasExternalTransfer(base())).toBe(false);
    expect(hasExternalTransfer(mutate((g) => ((g.nodes.sales as { target: unknown }).target = { kind: 'external', trunkId: 't1', number: '+919876543210', callerDid: '+911140000001' })))).toBe(true);
  });
});
