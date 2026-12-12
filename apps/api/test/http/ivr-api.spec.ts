import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeHarness, type Harness } from '../support/call-harness';
import { wav } from '../support/voice-fixtures';

const P = '/admin/v1';

describe('IVR admin API', () => {
  let h: Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const staleStepUp = () => h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });

  beforeEach(async () => {
    h = await makeHarness({ start: false });
    let now = new Date();
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    now = new Date(); // real server clock: use the current step, not a fixed +31 s offset
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const k = pair!.slice(0, pair!.indexOf('='));
      const v = decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1));
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await h.close();
  });

  const createFlow = async (name = 'Main menu') => (await auth(a().post(`${P}/ivr/flows`)).send({ name, languages: ['en'], defaultLanguage: 'en' }).expect(201)).body;

  it('every route needs a session; mutations need CSRF', async () => {
    for (const [m, p] of [['get', '/ivr/flows'], ['get', '/ivr/settings'], ['get', '/ivr/runs'], ['get', '/voice-prompts'], ['get', '/did-routes']] as const) await a()[m](`${P}${p}`).expect(401);
    await a().post(`${P}/ivr/flows`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403);
    await a().put(`${P}/voice-prompts/11111111-1111-4111-8111-111111111111/audio`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('Content-Type', 'audio/wav').send(wav()).expect(403);
  });

  it('flow CRUD: create, list, detail, patch, validation errors are 422', async () => {
    const f = await createFlow();
    expect(f).toMatchObject({ name: 'Main menu', draftRev: 1, publishedVersion: null });
    await auth(a().post(`${P}/ivr/flows`)).send({ name: 'x', languages: ['en'], defaultLanguage: 'en' }).expect(422);
    await auth(a().post(`${P}/ivr/flows`)).send({ name: 'Other', languages: ['en'], defaultLanguage: 'fr' }).expect(422);
    const list = await auth(a().get(`${P}/ivr/flows?q=Main`)).expect(200);
    expect(list.body.flows.map((x: { id: string }) => x.id)).toEqual([f.id]);
    expect((await auth(a().get(`${P}/ivr/flows/${f.id}`)).expect(200)).body.graph.entry).toBe('welcome');
    expect((await auth(a().patch(`${P}/ivr/flows/${f.id}`)).send({ name: 'Renamed' }).expect(200)).body.name).toBe('Renamed');
    await auth(a().get(`${P}/ivr/flows/not-a-uuid`)).expect(404);
    await auth(a().get(`${P}/ivr/flows/11111111-1111-4111-8111-111111111111`)).expect(404);
  });

  it('draft save returns issues and enforces the revision; publish needs audio; versions, export and import work', async () => {
    const f = await createFlow();
    const g = (await auth(a().get(`${P}/ivr/flows/${f.id}`))).body.graph;
    const saved = await auth(a().put(`${P}/ivr/flows/${f.id}/draft`)).send({ graph: { ...g, entry: 'ghost' }, draftRev: 1 }).expect(200);
    expect(saved.body.draftRev).toBe(2);
    expect(saved.body.issues.map((i: { code: string }) => i.code)).toContain('entry_missing');
    const stale = await auth(a().put(`${P}/ivr/flows/${f.id}/draft`)).send({ graph: g, draftRev: 1 }).expect(409);
    expect(stale.body.error).toMatchObject({ code: 'draft_conflict' });
    await auth(a().put(`${P}/ivr/flows/${f.id}/draft`)).send({ graph: g, draftRev: 2 }).expect(200);
    const val = await auth(a().post(`${P}/ivr/flows/${f.id}/validate`)).send({}).expect(200);
    expect(val.body.issues.map((i: { code: string }) => i.code)).toContain('prompt_missing');
    const bad = await auth(a().post(`${P}/ivr/flows/${f.id}/publish`)).send({ draftRev: 3 }).expect(422);
    expect(bad.body.error.code).toBe('graph_invalid');
    // Audio: create the prompt, upload a WAV.
    const pr = (await auth(a().post(`${P}/voice-prompts`)).send({ ownerKind: 'ivr_flow', ownerId: f.id, key: 'welcome', lang: 'en', text: 'Hello' }).expect(201)).body;
    const up = await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'audio/wav').send(wav()).expect(200);
    expect(up.body).toMatchObject({ hasAudio: true });
    const pub = await auth(a().post(`${P}/ivr/flows/${f.id}/publish`)).send({ draftRev: 3, note: 'v1' }).expect(200);
    expect(pub.body).toMatchObject({ version: 1, published: true });
    const versions = await auth(a().get(`${P}/ivr/flows/${f.id}/versions`)).expect(200);
    expect(versions.body).toHaveLength(1);
    expect((await auth(a().get(`${P}/ivr/flows/${f.id}/versions/1`)).expect(200)).body.graph.entry).toBe('welcome');
    const exp = await auth(a().get(`${P}/ivr/flows/${f.id}/export`)).expect(200);
    expect(exp.headers['content-disposition']).toMatch(/attachment; filename="ivr-.*\.json"/);
    const imp = await auth(a().post(`${P}/ivr/flows/import`)).send({ document: exp.body, name: 'Imported' }).expect(201);
    expect(imp.body.name).toBe('Imported');
    const sim = await auth(a().post(`${P}/ivr/flows/${f.id}/simulate`)).send({ source: 1, inputs: [] }).expect(200);
    expect(sim.body.steps.length).toBeGreaterThan(0);
    await auth(a().post(`${P}/ivr/flows/${f.id}/rollback`)).send({ version: 1 }).expect(200);
    await auth(a().post(`${P}/ivr/flows/${f.id}/archive`)).expect(200);
  });

  it('prompt audio: wrong type 415, oversized 413, bad audio 422, GET returns audio/wav', async () => {
    const f = await createFlow();
    const pr = (await auth(a().post(`${P}/voice-prompts`)).send({ ownerKind: 'ivr_flow', ownerId: f.id, key: 'welcome', lang: 'en' }).expect(201)).body;
    await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'application/json').send({ a: 1 }).expect(415);
    await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'audio/mpeg').send(Buffer.from('xx')).expect(415);
    const big = await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'audio/wav').send(Buffer.alloc(6 * 1024 * 1024 + 10));
    expect(big.status).toBe(413);
    const bad = await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'audio/wav').send(Buffer.from('this is not a wav file'.repeat(5)));
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('audio_invalid');
    await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'audio/wav').send(wav()).expect(200);
    const dl = await auth(a().get(`${P}/voice-prompts/${pr.id}/audio`)).expect(200);
    expect(dl.headers['content-type']).toMatch(/audio\/wav/);
    expect(Buffer.from(dl.body).subarray(0, 4).toString()).toBe('RIFF');
    // Synthesis is BLOCKED when no provider key is configured.
    await auth(a().patch(`${P}/voice-prompts/${pr.id}`)).send({ text: 'Hello there' }).expect(200);
    const unknown = await auth(a().post(`${P}/voice-prompts/${pr.id}/synthesize`)).send({ providerId: 'nope' }).expect(422);
    expect(unknown.body.error.code).toBe('validation_failed');
    const prov = (await auth(a().post(`${P}/ai/providers`)).send({ name: 'OpenAI main', kind: 'openai', models: { tts: 'gpt-4o-mini-tts' } }).expect(201)).body;
    const syn = await auth(a().post(`${P}/voice-prompts/${pr.id}/synthesize`)).send({ providerId: prov.id }).expect(409);
    expect(syn.body.error.code).toBe('provider_key_missing');
    await auth(a().delete(`${P}/voice-prompts/${pr.id}`)).expect(200);
  });

  it('JSON bodies up to 256 kb are accepted on /ivr; larger ones are 413; other routes keep the small limit', async () => {
    const f = await createFlow();
    const pad = 'x'.repeat(100 * 1024);
    const g = (await auth(a().get(`${P}/ivr/flows/${f.id}`))).body.graph;
    // 100 kb of extra data: accepted by the parser, refused by the graph schema (96 KB limit) as a validation issue, not as 413.
    const r = await auth(a().put(`${P}/ivr/flows/${f.id}/draft`)).send({ graph: { ...g, layout: { welcome: { x: 1, y: 2 } }, pad }, draftRev: 1 });
    expect(r.status).not.toBe(413);
    const over = await auth(a().put(`${P}/ivr/flows/${f.id}/draft`)).send({ graph: g, draftRev: 1, pad: 'y'.repeat(300 * 1024) });
    expect(over.status).toBe(413);
    const small = await auth(a().post(`${P}/calls/outbound/block`)).send({ pad: 'z'.repeat(40 * 1024) });
    expect(small.status).toBe(413);
  });

  it('settings: PUT needs step-up; external publish needs step-up; DID routes work end to end', async () => {
    expect((await auth(a().get(`${P}/ivr/settings`)).expect(200)).body).toMatchObject({ maxStepsPerCall: 300, externalPrefixes: ['+91'] });
    await staleStepUp();
    const denied = await auth(a().put(`${P}/ivr/settings`)).send({ maxStepsPerCall: 200, maxVisitsPerNode: 10, maxCallMinutes: 30, externalPrefixes: ['+91'], ringbackTonezone: 'in' }).expect(403);
    expect(denied.body.error.code).toBe('step_up_required');

    // An external transfer cannot be published without step-up.
    const f = await createFlow('With external');
    const pr = (await auth(a().post(`${P}/voice-prompts`)).send({ ownerKind: 'ivr_flow', ownerId: f.id, key: 'welcome', lang: 'en' }).expect(201)).body;
    await auth(a().put(`${P}/voice-prompts/${pr.id}/audio`)).set('Content-Type', 'audio/wav').send(wav()).expect(200);
    const g = { ...(await auth(a().get(`${P}/ivr/flows/${f.id}`))).body.graph };
    g.nodes = { ...g.nodes, welcome: { type: 'transfer', target: { kind: 'external', trunkId: h.ids.trunk, number: '+919876543210', callerDid: '+911140000001' }, onFailure: 'goodbye' } };
    await auth(a().put(`${P}/ivr/flows/${f.id}/draft`)).send({ graph: g, draftRev: 1 }).expect(200);
    const need = await auth(a().post(`${P}/ivr/flows/${f.id}/publish`)).send({ draftRev: 2 }).expect(403);
    expect(need.body.error.code).toBe('step_up_required');

    // A plain flow can be routed to a DID, listed and cleared.
    const plain = await createFlow('Plain');
    const p2 = (await auth(a().post(`${P}/voice-prompts`)).send({ ownerKind: 'ivr_flow', ownerId: plain.id, key: 'welcome', lang: 'en' }).expect(201)).body;
    await auth(a().put(`${P}/voice-prompts/${p2.id}/audio`)).set('Content-Type', 'audio/wav').send(wav({ freq: 700 })).expect(200);
    await auth(a().post(`${P}/ivr/flows/${plain.id}/publish`)).send({ draftRev: 1 }).expect(200);
    const set = await auth(a().put(`${P}/did-routes/${encodeURIComponent('+911140000001')}`)).send({ target: { kind: 'ivr', flowId: plain.id } }).expect(200);
    expect(set.body).toMatchObject({ did: '+911140000001', target: { kind: 'ivr', flowId: plain.id } });
    expect((await auth(a().get(`${P}/did-routes`)).expect(200)).body[0].target.flowId).toBe(plain.id);
    await auth(a().post(`${P}/ivr/flows/${plain.id}/archive`)).expect(409);
    await auth(a().put(`${P}/did-routes/${encodeURIComponent('+911140000001')}`)).send({ target: { kind: 'ivr', flowId: '11111111-1111-4111-8111-111111111111' } }).expect(404);
    await auth(a().delete(`${P}/did-routes/${encodeURIComponent('+911140000001')}`)).expect(200);
  });
});
