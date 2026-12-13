import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeHarness, until, type Harness } from '../support/call-harness';

const P = '/admin/v1';
const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] };

describe('CALL-03 over HTTP: attended transfer and park', () => {
  let h: Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    h = await makeHarness({ callRuntime: { parkMinSeconds: 1 } });
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, new Date()) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  }, 120_000);
  afterEach(async () => {
    await admin.close();
    await h.close();
  });

  it('every route needs a session and CSRF, and validates its input', async () => {
    const sid = '11111111-1111-4111-8111-111111111111';
    await a().get(`${P}/calls/parked`).expect(401);
    for (const p of ['transfer/attended', 'transfer/complete', 'transfer/cancel', 'park', 'retrieve']) await a().post(`${P}/calls/${sid}/${p}`).send({}).expect(401);
    for (const p of ['transfer/attended', 'transfer/complete', 'transfer/cancel', 'park', 'retrieve']) await a().post(`${P}/calls/${sid}/${p}`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403);
    await auth(a().post(`${P}/calls/not-an-id/park`)).send({ legId: 'x' }).expect(404);
    await auth(a().post(`${P}/calls/${sid}/transfer/attended`)).send({ legId: 'x' }).expect(422);
    await auth(a().post(`${P}/calls/${sid}/transfer/attended`)).send({ legId: 'x', targetEndpointId: h.ids.carol, extra: 1 }).expect(422);
    await auth(a().post(`${P}/calls/${sid}/park`)).send({ legId: 'x', timeoutSeconds: 0 }).expect(422);
    await auth(a().post(`${P}/calls/${sid}/park`)).send({ legId: 'x', timeoutSeconds: 99999 }).expect(422);
    await auth(a().post(`${P}/calls/${sid}/retrieve`)).send({}).expect(422);
    // a call that does not exist
    const gone = await auth(a().post(`${P}/calls/${sid}/transfer/complete`)).expect(409);
    expect(gone.body.error.code).toBe('call_state_changed');
    expect((await auth(a().get(`${P}/calls/parked`)).expect(200)).body).toEqual({ parked: [] });
  });

  it('attended transfer end to end, then park and retrieve, with the audit trail', async () => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    const base = `${P}/calls/${c.sid}`;
    await auth(a().post(`${base}/transfer/attended`)).send({ legId: c.b, targetEndpointId: h.ids.carol }).expect(204);
    const act = await auth(a().get(`${P}/calls/active`)).set('X-BZ-Background', '1').expect(200);
    expect(act.body.sessions[0]).toMatchObject({ state: 'transferring', consultation: { agentLegId: c.b, targetEndpoint: 'carol', targetAnswered: false }, park: null });
    expect((await auth(a().post(`${base}/transfer/complete`)).expect(409)).body.error.code).toBe('conflict'); // the target has not answered
    expect((await auth(a().post(`${base}/park`)).send({ legId: c.b, timeoutSeconds: 30 }).expect(409)).body.error.code).toBe('conflict');
    const t = (await h.session(c.sid))!.consult!.target_leg;
    h.stub.answer(t);
    await until(async () => ((await h.session(c.sid))?.consult?.answered ? true : null));
    await auth(a().post(`${base}/transfer/complete`)).expect(204);
    expect((await auth(a().post(`${base}/transfer/complete`)).expect(409)).body.error.code).toBe('call_state_changed');
    expect((await auth(a().post(`${base}/transfer/cancel`)).expect(409)).body.error.code).toBe('call_state_changed');

    // park: the transferred-in leg (carol) parks the call, bob retrieves it
    await auth(a().post(`${base}/park`)).send({ legId: t, timeoutSeconds: 60 }).expect(204);
    const parked = await auth(a().get(`${P}/calls/parked`)).expect(200);
    expect(parked.body.parked).toHaveLength(1);
    expect(parked.body.parked[0]).toMatchObject({ id: c.sid, state: 'held', park: { parkerEndpoint: 'carol', retrieving: null } });
    await auth(a().post(`${base}/retrieve`)).send({ targetEndpointId: h.ids.bob }).expect(204);
    expect((await auth(a().post(`${base}/retrieve`)).send({ targetEndpointId: h.ids.bob }).expect(409)).body.error.code).toBe('conflict');
    const rl = (await h.session(c.sid))!.park!.pending_leg!;
    h.stub.answer(rl);
    await until(async () => ((await h.session(c.sid))?.park === null ? true : null));
    expect((await auth(a().get(`${P}/calls/parked`)).expect(200)).body.parked).toEqual([]);
    expect((await auth(a().post(`${base}/retrieve`)).send({ targetEndpointId: h.ids.bob }).expect(409)).body.error.code).toBe('call_state_changed');
    await auth(a().post(`${base}/hangup`)).send({}).expect(204);
    await until(async () => ((await h.session(c.sid))?.state === 'completed' ? true : null));
    for (const action of ['calls.transfer_attended', 'calls.transfer_complete', 'calls.park', 'calls.park_retrieve']) expect(await h.db.col('audit_logs').countDocuments({ action })).toBe(1);
    const det = await auth(a().get(base)).expect(200);
    expect(det.body.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['consult_started', 'consult_answered', 'transfer_done', 'parked', 'park_retrieving', 'park_retrieved', 'ended']));
  });

  it('the admin OpenAPI document lists the new routes with their schemas', async () => {
    const doc = (await auth(a().get(`${P}/openapi.json`)).expect(200)).body;
    const routes: [string, string][] = [['/calls/{id}/transfer/attended', 'post'], ['/calls/{id}/transfer/complete', 'post'], ['/calls/{id}/transfer/cancel', 'post'], ['/calls/{id}/park', 'post'], ['/calls/{id}/retrieve', 'post'], ['/calls/parked', 'get']];
    for (const [path, verb] of routes) {
      expect(doc.paths[path]?.[verb]).toBeDefined();
      expect(doc.paths[path][verb]['x-schema']).toBeUndefined(); // registered, not "not-registered"
    }
    expect(JSON.stringify(doc.paths['/calls/{id}/park'].post.requestBody)).toContain('timeoutSeconds');
  });

  it('503 runtime_unavailable while Asterisk is not connected', async () => {
    await h.ctx.calls.stop();
    const sid = '11111111-1111-4111-8111-111111111111';
    expect((await auth(a().post(`${P}/calls/${sid}/park`)).send({ legId: 'x', timeoutSeconds: 30 }).expect(503)).body.error.code).toBe('runtime_unavailable');
    expect((await auth(a().post(`${P}/calls/${sid}/transfer/cancel`)).expect(503)).body.error.code).toBe('runtime_unavailable');
  });
});
