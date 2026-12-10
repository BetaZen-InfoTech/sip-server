import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog } from '../../src/security/audit-log';
import { IvrService, OWNER_SCOPE } from '../../src/voice/ivr.service';
import { PromptService } from '../../src/voice/prompt.service';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { wav } from '../support/voice-fixtures';

const ACTOR = { type: 'owner' as const, id: 'owner-1', appId: null };

describe('IVR versioning', () => {
  let store: TestStore;
  let prompts: PromptService;
  let ivr: IvrService;
  let id: string;
  beforeEach(async () => {
    store = await createTestStore();
    const audit = new AuditLog(store, () => new Date());
    prompts = new PromptService(store, audit, () => new Date(), mkdtempSync(join(tmpdir(), 'bz-ivrv-')));
    ivr = new IvrService(store, audit, () => new Date(), prompts);
    id = (await ivr.create(OWNER_SCOPE, { name: 'Main', languages: ['en'], defaultLanguage: 'en' }, ACTOR)).id;
  });
  afterEach(async () => store.close());

  const addAudio = async (key = 'welcome') => {
    const p = await prompts.create({ ownerKind: 'ivr_flow', ownerId: id, key, lang: 'en' }, ACTOR);
    return prompts.uploadAudio(p.id, wav({ freq: 200 + key.length * 50 }), ACTOR);
  };
  const rev = async () => (await ivr.detail(id)).draftRev;

  it('publish needs audio for every prompt (graph_invalid with a prompt_missing issue) and then creates version 1', async () => {
    const err = await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR).catch((e) => e);
    expect(err).toMatchObject({ code: 'graph_invalid' });
    expect(JSON.stringify(err.details)).toContain('prompt_missing');
    await addAudio();
    const v = await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), note: 'first', stepUpFresh: false }, ACTOR);
    expect(v).toMatchObject({ version: 1, published: true, note: 'first' });
    expect((await ivr.detail(id)).publishedVersion).toBe(1);
  });

  it('publish re-hashes the files: a tampered or deleted asset blocks publishing', async () => {
    const a = await addAudio();
    const { writeFile, rm } = await import('node:fs/promises');
    const file = join(prompts.root, a.sha256!.slice(0, 2), `${a.sha256}.sln16`);
    await writeFile(file, Buffer.alloc(3200, 1));
    await expect(ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR)).rejects.toMatchObject({ code: 'prompt_missing' });
    await rm(file);
    await expect(ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR)).rejects.toMatchObject({ code: 'prompt_missing' });
  });

  it('a stale draft revision is a draft_conflict on save and on publish', async () => {
    await addAudio();
    const d = await ivr.detail(id);
    const saved = await ivr.saveDraft(id, OWNER_SCOPE, d.graph, d.draftRev, ACTOR);
    expect(saved.draftRev).toBe(d.draftRev + 1);
    await expect(ivr.saveDraft(id, OWNER_SCOPE, d.graph, d.draftRev, ACTOR)).rejects.toMatchObject({ code: 'draft_conflict' });
    await expect(ivr.publish(id, OWNER_SCOPE, { draftRev: d.draftRev, stepUpFresh: false }, ACTOR)).rejects.toMatchObject({ code: 'draft_conflict' });
  });

  it('saving keeps invalid drafts (issues are returned) but publish refuses them with graph_invalid', async () => {
    await addAudio();
    const d = await ivr.detail(id);
    const bad = { ...(d.graph as object), entry: 'nowhere' };
    const r = await ivr.saveDraft(id, OWNER_SCOPE, bad, d.draftRev, ACTOR);
    expect(r.issues.map((i) => i.code)).toContain('entry_missing');
    await expect(ivr.publish(id, OWNER_SCOPE, { draftRev: r.draftRev, stepUpFresh: false }, ACTOR)).rejects.toMatchObject({ code: 'graph_invalid' });
  });

  it('concurrent publishes get unique, consecutive version numbers', async () => {
    await addAudio();
    const r0 = await rev();
    const results = await Promise.allSettled([1, 2, 3].map(() => ivr.publish(id, OWNER_SCOPE, { draftRev: r0, stepUpFresh: false }, ACTOR)));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    expect(ok).toBeGreaterThanOrEqual(1);
    const versions = await store.col('ivr_versions').find({ flow_id: id }).toArray();
    expect(new Set(versions.map((v) => v.version)).size).toBe(versions.length);
    expect(versions.map((v) => v.version).sort()).toEqual(versions.map((_, i) => i + 1));
  });

  it('rollback re-points the published version; versions are immutable', async () => {
    await addAudio();
    await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR);
    const d = await ivr.detail(id);
    const g = structuredClone(d.graph) as { nodes: Record<string, { prompt?: string }> };
    g.nodes.welcome!.prompt = 'welcome';
    await ivr.saveDraft(id, OWNER_SCOPE, { ...g, defaultLanguage: 'en' }, d.draftRev, ACTOR);
    await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR);
    expect((await ivr.detail(id)).publishedVersion).toBe(2);
    expect((await ivr.rollback(id, OWNER_SCOPE, 1, false, ACTOR)).publishedVersion).toBe(1);
    await expect(ivr.rollback(id, OWNER_SCOPE, 9, false, ACTOR)).rejects.toMatchObject({ code: 'not_found' });
    expect((await ivr.versionViews(id, OWNER_SCOPE)).map((v) => v.version)).toEqual([2, 1]);
  });

  it('a running call keeps its version: loadForRun pins the published version at call start', async () => {
    await addAudio();
    await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR);
    const pinned = await ivr.loadForRun(id);
    expect(pinned?.version).toBe(1);
    const d = await ivr.detail(id);
    await ivr.saveDraft(id, OWNER_SCOPE, { ...(d.graph as object), fallback: 'welcome' }, d.draftRev, ACTOR);
    await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR);
    expect(pinned!.graph.fallback).toBe('goodbye'); // the pinned copy did not change
    expect((await ivr.loadForRun(id))?.version).toBe(2);
    expect((await ivr.loadForRun(id, { draft: true }))?.version).toBe(0);
  });

  it('archive is refused while a number routes to the flow; archived flows do not run', async () => {
    await addAudio();
    await ivr.publish(id, OWNER_SCOPE, { draftRev: await rev(), stepUpFresh: false }, ACTOR);
    await store.col('did_routes').insertOne({ _id: '+911140000001', target: { kind: 'ivr', flow_id: id }, app_id: null, updated_at: new Date(), updated_by: 'owner-1' } as never);
    await expect(ivr.archive(id, OWNER_SCOPE, true, ACTOR)).rejects.toMatchObject({ code: 'in_use' });
    await store.col('did_routes').deleteMany({});
    expect((await ivr.archive(id, OWNER_SCOPE, true, ACTOR)).archived).toBe(true);
    expect(await ivr.isRunnable(id)).toBe(false);
    expect(await ivr.loadForRun(id)).toBeNull();
  });

  it('export and import round-trip the graph and the prompt texts', async () => {
    const p = await prompts.create({ ownerKind: 'ivr_flow', ownerId: id, key: 'welcome', lang: 'en', text: 'Welcome to BetaZen' }, ACTOR);
    void p;
    const doc = await ivr.exportFlow(id, OWNER_SCOPE, 'draft');
    expect(doc).toMatchObject({ format: 'betazen-ivr', schemaVersion: 1 });
    const copy = await ivr.importFlow(OWNER_SCOPE, JSON.parse(JSON.stringify(doc)), 'Imported', ACTOR);
    expect(copy.name).toBe('Imported');
    expect(copy.graph).toEqual((await ivr.detail(id)).graph);
    const list = await prompts.list({ ownerKind: 'ivr_flow', ownerId: copy.id });
    expect(list.map((x) => x.text)).toEqual(['Welcome to BetaZen']);
    await expect(ivr.importFlow(OWNER_SCOPE, { format: 'other' }, undefined, ACTOR)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('application scope: foreign flows are not found', async () => {
    await expect(ivr.detail(id, { kind: 'app', appId: 'app-1' })).rejects.toMatchObject({ code: 'not_found' });
  });
});
