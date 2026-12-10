import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialState, step, type EngineAction, type EngineEnv, type EngineState } from '../../src/voice/ivr-engine';
import type { IvrGraph } from '../../src/voice/ivr-model';
import { emptyContext, validateGraph } from '../../src/voice/ivr-validator';
import { PromptService } from '../../src/voice/prompt.service';
import { AuditLog } from '../../src/security/audit-log';
import { UsageService } from '../../src/ai/usage.service';
import { inboundForms } from '../../src/telephony/sip-model';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { createEmptyTestStore, createTestStore } from '../support/mongo-db';
import { publishedFlow, VOICE_ACTOR } from '../support/voice-fixtures';

const g = (nodes: IvrGraph['nodes'], over: Partial<IvrGraph> = {}): IvrGraph => ({ schemaVersion: 1, entry: 'main', fallback: 'bye', languages: ['en'], defaultLanguage: 'en', nodes, ...over });

describe('review fixes: IVR limits on the fallback path', () => {
  const mkEnv = (graph: IvrGraph, maxMs: number): EngineEnv => ({ graph, caller: '+919000000001', did: null, nowMs: Date.UTC(2025, 0, 6, 5, 0, 0), limits: { maxSteps: 100000, maxVisits: 100000, maxMs }, media: (k, l) => `m:${k}:${l}` });

  it('a looping fallback is ended once the call time limit plus the grace period has passed', () => {
    const graph = g({
      main: { type: 'play', prompt: 'a', next: 'main' },
      bye: { type: 'play', prompt: 'b', next: 'bye2' },
      bye2: { type: 'play', prompt: 'c', next: 'bye' },
    });
    const e = mkEnv(graph, 60_000);
    let s: EngineState = initialState(e);
    const all: EngineAction[] = [];
    const feed = (i: Parameters<typeof step>[1]) => {
      const r = step(s, i, e);
      s = r.state;
      all.push(...r.actions);
    };
    feed({ t: 'start' });
    // Go past the limit: the engine moves to the fallback, which loops forever.
    e.nowMs += 61_000;
    for (let i = 0; i < 6; i++) feed({ t: 'playback', id: s.playing ?? s.playSeq, ok: true });
    expect(all.some((a) => a.a === 'end')).toBe(false);
    e.nowMs += 130_000;
    for (let i = 0; i < 3 && !all.some((a) => a.a === 'end'); i++) feed({ t: 'playback', id: s.playing ?? s.playSeq, ok: true });
    const end = all.find((a) => a.a === 'end');
    expect(end && end.a === 'end' ? end.outcome : null).toBe('limit');
  });
});

describe('review fixes: validator', () => {
  it('a node reachable only through the fallback must still be able to end the call', () => {
    const graph = g({
      main: { type: 'play', prompt: 'a', next: 'bye' },
      bye: { type: 'menu', prompt: 'b', options: { '1': 'end', '2': 'trap' }, onFailure: 'end' },
      end: { type: 'hangup' },
      trap: { type: 'menu', prompt: 'c', options: { '1': 'trap' }, onFailure: 'trap' },
    });
    const issues = validateGraph(graph, emptyContext({}));
    expect(issues.filter((i) => i.code === 'no_exit').map((i) => i.nodeId)).toEqual(['trap']);
  });
});

describe('review fixes: prompt files', () => {
  it('a same-size file with different content is replaced, not trusted', async () => {
    const store = await createTestStore();
    try {
      const dir = mkdtempSync(join(tmpdir(), 'bz-fix-'));
      const prompts = new PromptService(store, new AuditLog(store, () => new Date()), () => new Date(), dir);
      const samples = new Int16Array(1600).fill(5);
      const { sha256 } = await prompts.writeAsset(samples);
      const file = join(dir, sha256.slice(0, 2), `${sha256}.sln16`);
      const good = readFileSync(file);
      writeFileSync(file, Buffer.alloc(good.length, 1));
      expect(await prompts.verifyAsset(sha256)).toBe(false);
      await prompts.writeAsset(samples);
      expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(sha256);
      expect(await prompts.verifyAsset(sha256)).toBe(true);
    } finally {
      await store.close();
    }
  });
});

describe('review fixes: usage during a flush', () => {
  it('budget reads still count a batch whose write is in flight', async () => {
    const store = await createEmptyTestStore();
    try {
      const u = new UsageService(store, () => new Date('2026-12-10T10:00:00Z'));
      u.record({ appId: 'appF' }, { tts_chars: 100 });
      const real = (u as unknown as { col: () => { bulkWrite: (...a: unknown[]) => Promise<unknown> } }).col.bind(u);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      (u as unknown as { col: () => unknown }).col = () => {
        const c = real();
        return new Proxy(c as object, {
          get: (t, k) => (k === 'bulkWrite' ? async (...a: unknown[]) => (await gate, (t as never)[k as never] === undefined ? undefined : (c.bulkWrite as (...x: unknown[]) => Promise<unknown>)(...a)) : (t as never)[k as never]),
        });
      };
      const flushing = u.flush();
      expect((await u.today('app:appF')).tts_chars).toBe(100);
      release();
      await flushing;
      expect((await u.today('app:appF')).tts_chars).toBe(100);
    } finally {
      await store.close();
    }
  });
});

describe('review fixes: DID routes follow the allocation', () => {
  let h: V1Harness;
  beforeEach(async () => (h = await makeV1Harness()));
  afterEach(async () => h.closeAll());

  it('a route owned by an application stops applying when that application no longer holds the number', async () => {
    const f = await publishedFlow(h.ctx);
    const routes = h.ctx.voice.didRoutes;
    await routes.set('+911140000001', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR);
    const ok = await routes.decide('jio-main', inboundForms('+911140000001')[0]!, async () => true);
    expect(ok.decision).not.toBeNull();
    await h.db.col('did_routes').updateOne({ _id: '+911140000001' as never }, { $set: { app_id: 'app-gone' } });
    (routes as unknown as { invalidate: () => void }).invalidate();
    const after = await routes.decide('jio-main', inboundForms('+911140000001')[0]!, async () => true);
    expect(after.decision).toBeNull();
  });
});
