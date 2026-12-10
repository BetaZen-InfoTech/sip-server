import { createHash } from 'node:crypto';
import { makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';
import { publishedFlow, VOICE_ACTOR } from '../support/voice-fixtures';
import { buildOpenApi } from '../../src/public-api/openapi';
import { OWNER } from '../support/call-harness';

describe('/v1 IVR and DID routes', () => {
  let h: V1Harness;
  let app: TestApp;
  let other: TestApp;
  beforeEach(async () => {
    h = await makeV1Harness();
    app = await h.mkApp('Bizenly');
    other = await h.mkApp('Other app');
  });
  afterEach(async () => h.closeAll());

  const create = (a = app, name = 'Support line', extra: object = {}) => a.post('/v1/ivr/flows', { name, languages: ['en'], defaultLanguage: 'en', prompts: [{ key: 'welcome', lang: 'en', text: 'Welcome' }], ...extra }, `k-${Math.random().toString(36).slice(2, 12)}`);
  const fakeTts = async () => {
    h.ctx.voice.prompts.useSynthesizer(async (req) => ({ samples: new Int16Array(16000).fill(200 + (createHash('md5').update(req.text).digest()[0] ?? 0)), sampleRate: 16000 }));
    const prov = (await h.ctx.ai.providers.create({ name: 'OpenAI main', kind: 'openai', models: { tts: 'gpt-4o-mini-tts' } }, 'owner-1')) as { id: string };
    await h.ctx.ai.policies.put(app.app._id, { enabled: true, allowedProviderIds: [prov.id], allowedAgentIds: [], outboundAiAllowed: false, maxConcurrent: 1, transcriptsAccess: false }, 'owner-1');
    return prov.id;
  };

  it('needs a token and the right scope', async () => {
    await h.v1().get('/v1/ivr/flows').expect(401);
    const narrow = await h.mkApp('Narrow', { scopes: ['calls:read', 'numbers:read'] });
    for (const [m, p] of [['get', '/v1/ivr/flows'], ['post', '/v1/ivr/flows'], ['get', '/v1/ivr/flows/11111111-1111-4111-8111-111111111111'], ['post', '/v1/did-routes']] as const) {
      const r = m === 'get' ? await narrow.get(p) : await narrow.post(p, {});
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('insufficient_scope');
    }
    // numbers:read lists, numbers:route is needed to change.
    await narrow.get('/v1/did-routes').expect(200);
  });

  it('creates a flow with text prompts, saves the draft and returns issues', async () => {
    const r = await create().expect(200);
    expect(r.body).toMatchObject({ name: 'Support line', draftRev: 1, publishedVersion: null });
    expect(r.body).not.toHaveProperty('appId');
    const got = await app.get(`/v1/ivr/flows/${r.body.id}`).expect(200);
    expect(got.body.graph.entry).toBe('welcome');
    const g = got.body.graph;
    const saved = await app.patch(`/v1/ivr/flows/${r.body.id}/draft`, { draftRev: 1, graph: { ...g, entry: 'nowhere' } }).expect(200);
    expect(saved.body.issues.map((i: { code: string }) => i.code)).toContain('entry_missing');
    await app.patch(`/v1/ivr/flows/${r.body.id}/draft`, { draftRev: 1, graph: g }).expect(409);
    const list = await app.get('/v1/ivr/flows').expect(200);
    expect(list.body.items).toHaveLength(1);
  });

  it('is idempotent on create', async () => {
    const key = 'same-key';
    const body = { name: 'Once', languages: ['en'], defaultLanguage: 'en' };
    const a = await app.post('/v1/ivr/flows', body, key).expect(200);
    const b = await app.post('/v1/ivr/flows', body, key).expect(200);
    expect(b.body.id).toBe(a.body.id);
    expect(await h.db.col('ivr_flows').countDocuments({ name: 'Once' })).toBe(1);
  });

  it('isolation: another application gets 404 for a flow, and does not see it in its list', async () => {
    const mine = (await create().expect(200)).body;
    await other.get(`/v1/ivr/flows/${mine.id}`).expect(404);
    await other.patch(`/v1/ivr/flows/${mine.id}/draft`, { draftRev: 1 }).expect(404);
    await other.post(`/v1/ivr/flows/${mine.id}/publish`, { draftRev: 1 }).expect(404);
    await other.post(`/v1/ivr/flows/${mine.id}/rollback`, { version: 1 }).expect(404);
    expect((await other.get('/v1/ivr/flows').expect(200)).body.items).toEqual([]);
    // Same name in another application is fine.
    await create(other).expect(200);
  });

  it('publish: text prompts are synthesized with an allowed provider; BLOCKED without one', async () => {
    const f = (await create().expect(200)).body;
    const blocked = await app.post(`/v1/ivr/flows/${f.id}/publish`, { draftRev: 1 }).expect(409);
    expect(blocked.body.error.code).toBe('provider_key_missing');
    const provider = await fakeTts();
    const notMine = await h.ctx.ai.providers.create({ name: 'Not allowed', kind: 'openai', models: { tts: 'x' } }, 'owner-1');
    const refused = await app.post(`/v1/ivr/flows/${f.id}/publish`, { draftRev: 1, ttsProviderId: (notMine as { id: string }).id });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('target_not_allowed');
    const ok = await app.post(`/v1/ivr/flows/${f.id}/publish`, { draftRev: 1, ttsProviderId: provider, note: 'go' }, `p-${Math.random().toString(36).slice(2, 12)}`).expect(200);
    expect(ok.body).toMatchObject({ version: 1, published: true });
    await app.post(`/v1/ivr/flows/${f.id}/rollback`, { version: 1 }).expect(200);
    await app.post(`/v1/ivr/flows/${f.id}/rollback`, { version: 5 }).expect(404);
  });

  it('an application flow cannot transfer to an external number or to a foreign endpoint', async () => {
    const f = (await create().expect(200)).body;
    const g = (await app.get(`/v1/ivr/flows/${f.id}`)).body.graph;
    const withTarget = (target: object) => ({ draftRev: 1, graph: { ...g, nodes: { ...g.nodes, welcome: { type: 'transfer', target, onFailure: 'goodbye' } } } });
    const ext = await app.patch(`/v1/ivr/flows/${f.id}/draft`, withTarget({ kind: 'external', trunkId: h.ids.trunk, number: '+919876543210', callerDid: '+911140000001' })).expect(200);
    expect(ext.body.issues.map((i: { code: string }) => i.code)).toContain('target_not_allowed');
    const own = await app.patch(`/v1/ivr/flows/${f.id}/draft`, { ...withTarget({ kind: 'endpoint', endpointId: h.ids.bob }), draftRev: ext.body.draftRev }).expect(200);
    expect(own.body.issues.map((i: { code: string }) => i.code)).toContain('target_not_allowed'); // bob is an owner endpoint
  });

  it('DID routes: only allocated numbers and only own flows; listing is limited to the application', async () => {
    const provider = await fakeTts();
    const f = (await create().expect(200)).body;
    await app.post(`/v1/ivr/flows/${f.id}/publish`, { draftRev: 1, ttsProviderId: provider }).expect(200);
    const route = (a: TestApp, did: string, flowId: string) => a.post('/v1/did-routes', { did, target: { kind: 'ivr', flowId } }, `r-${Math.random().toString(36).slice(2, 12)}`);
    // Not allocated: 404.
    await route(app, '+911140000001', f.id).expect(404);
    await h.db.col('did_allocations').insertOne({ _id: '+911140000001', app_id: app.app._id, tenant_id: null, note: '', allocated_at: new Date(), allocated_by: 'o' } as never);
    const set = await route(app, '+911140000001', f.id).expect(200);
    expect(set.body).toMatchObject({ did: '+911140000001', target: { kind: 'ivr', flowId: f.id, publishedVersion: 1 } });
    expect(set.body).not.toHaveProperty('endpoint');
    // Another application cannot route that number, nor use this flow.
    await route(other, '+911140000001', f.id).expect(404);
    expect((await other.get('/v1/did-routes').expect(200)).body.items).toEqual([]);
    expect((await app.get('/v1/did-routes').expect(200)).body.items.map((x: { did: string }) => x.did)).toEqual(['+911140000001']);
    // The application cannot use an owner flow.
    const ownerFlow = await publishedFlow(h.ctx);
    await route(app, '+911140000001', ownerFlow.id).expect(404);
    expect((await h.db.col('did_routes').findOne({ _id: '+911140000001' as never }))?.target).toMatchObject({ flow_id: f.id });
    void OWNER;
    void VOICE_ACTOR;
  });

  it('the OpenAPI document contains the new routes, scopes and error codes', () => {
    const doc = buildOpenApi() as { paths: Record<string, Record<string, { operationId: string; security?: unknown }>> };
    const ids = Object.values(doc.paths).flatMap((p) => Object.values(p).map((o) => o.operationId));
    for (const id of ['listIvrFlows', 'createIvrFlow', 'getIvrFlow', 'updateIvrFlowDraft', 'publishIvrFlow', 'rollbackIvrFlow', 'listDidRoutes', 'setDidRoute']) expect(ids).toContain(id);
    expect(JSON.stringify(doc)).toContain('ivr:manage');
    expect(JSON.stringify(doc)).toContain('numbers:route');
    expect(JSON.stringify(doc)).toContain('flow_not_published');
  });
});
