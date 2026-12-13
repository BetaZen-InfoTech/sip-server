import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeHarness, until, type Harness } from '../support/call-harness';

const P = '/admin/v1';
const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] };
const POLICY = { mode: 'on_demand', announce: true, retentionDays: 30, minFreeGb: 1 };

describe('call control over HTTP', () => {
  let h: Harness;
  let admin: INestApplication;
  let now: Date;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    h = await makeHarness();
    now = new Date();
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    now = new Date(); // server runs on the real clock here: the current step is always inside its window (no fixed +31 s offset)
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await h.close();
  });

  /** Makes the session's MFA stale so step-up routes demand re-authentication. */
  const staleStepUp = async () => {
    await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });
  };
  const startActive = async () => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    return c;
  };

  it('every route needs a session; mutations need CSRF', async () => {
    for (const [m, p] of [['get', '/calls/active'], ['get', '/calls/history'], ['get', '/calls/settings'], ['get', '/recordings'], ['get', '/recordings/policy'], ['get', '/cdr'], ['get', '/cdr/status']] as const) {
      await a()[m](`${P}${p}`).expect(401);
    }
    await a().post(`${P}/calls/outbound/block`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403);
    await a().post(`${P}/calls/originate`).send({}).expect(401);
  });

  it('active list, detail, history', async () => {
    const c = await startActive();
    const act = await auth(a().get(`${P}/calls/active`)).set('X-BZ-Background', '1').expect(200);
    expect(act.body.runtime).toMatchObject({ configured: true, connected: true, mode: 'controlled', activeCalls: 1 });
    expect(act.body.runtime.trunks).toEqual([{ name: 'jio-main', active: 0, maxChannels: 10 }]);
    expect(act.body.sessions[0]).toMatchObject({ id: c.sid, state: 'active', direction: 'internal' });
    const det = await auth(a().get(`${P}/calls/${c.sid}`)).expect(200);
    expect(det.body.events.length).toBeGreaterThan(2);
    await auth(a().get(`${P}/calls/not-an-id`)).expect(404);
    await auth(a().post(`${P}/calls/${c.sid}/hangup`)).send({}).expect(204);
    await until(async () => (await h.session(c.sid))?.state === 'completed');
    const hist = await auth(a().get(`${P}/calls/history?limit=1&direction=internal`)).expect(200);
    expect(hist.body.sessions).toHaveLength(1);
    expect(hist.body.sessions[0].id).toBe(c.sid);
    await auth(a().get(`${P}/calls/history?limit=0`)).expect(422);
    await auth(a().get(`${P}/calls/history?bogus=1`)).expect(422);
  });

  it('controls validate input and return 409 for a vanished call', async () => {
    const c = await startActive();
    const base = `${P}/calls/${c.sid}`;
    await auth(a().post(`${base}/legs/${c.b}/dtmf`)).send({ digits: 'xx' }).expect(422);
    await auth(a().post(`${base}/legs/${c.b}/dtmf`)).send({ digits: '12#' }).expect(204);
    await auth(a().post(`${base}/legs/${c.b}/hold`)).expect(204);
    await auth(a().post(`${base}/legs/${c.b}/unhold`)).expect(204);
    await auth(a().post(`${base}/legs/${c.a}/mute`)).expect(204);
    await auth(a().post(`${base}/legs/${c.a}/unmute`)).expect(204);
    await auth(a().post(`${base}/legs/bad%20id/hold`)).expect(404);
    await auth(a().post(`${base}/transfer`)).send({ legId: c.b }).expect(422);
    await auth(a().post(`${base}/merge`)).send({ otherSessionId: c.sid }).expect(422);
    await auth(a().post(`${base}/recording/bogus`)).expect(404);
    await auth(a().post(`${base}/hangup`)).send({ reason: 'weird' }).expect(422);
    await auth(a().post(`${base}/hangup`)).send({}).expect(204);
    await until(async () => (await h.session(c.sid))?.state === 'completed');
    const gone = await auth(a().post(`${base}/legs/${c.b}/hold`)).expect(409);
    expect(gone.body.error.code).toBe('call_state_changed');
    await auth(a().post(`${P}/calls/11111111-1111-4111-8111-111111111111/hangup`)).send({}).expect(409);
  });

  it('503 runtime_unavailable while Asterisk is not connected', async () => {
    await h.ctx.calls.stop();
    const r = await auth(a().post(`${P}/calls/11111111-1111-4111-8111-111111111111/hangup`)).send({}).expect(503);
    expect(r.body.error.code).toBe('runtime_unavailable');
    const st = await auth(a().get(`${P}/calls/active`)).expect(200);
    expect(st.body.runtime.connected).toBe(false);
  });

  it('settings: PUT needs step-up and is audited; block works without step-up, unblock needs it', async () => {
    const s = await auth(a().get(`${P}/calls/settings`)).expect(200);
    expect(s.body).toMatchObject({ runtimeMode: 'controlled', outboundBlocked: false, cpsPerTrunk: 5, maxActiveCalls: 100 });
    await auth(a().put(`${P}/calls/settings`)).send({ cpsPerTrunk: 0 }).expect(422);
    await auth(a().put(`${P}/calls/settings`)).send({ runtimeMode: 'direct', cpsPerTrunk: 3 }).expect(200);
    expect((await auth(a().get(`${P}/calls/settings`))).body).toMatchObject({ runtimeMode: 'direct', cpsPerTrunk: 3 });
    // direct mode reaches the renderer input
    expect((await h.ctx.sip.buildRenderInput(1)).callRuntime).toBe('direct');
    expect(await h.db.col('audit_logs').countDocuments({ action: 'calls.settings.updated' })).toBe(1);
    await staleStepUp();
    await auth(a().put(`${P}/calls/settings`)).send({ runtimeMode: 'controlled' }).expect(403);
    await auth(a().post(`${P}/calls/outbound/block`)).send({}).expect(200);
    expect((await auth(a().get(`${P}/calls/settings`))).body.outboundBlocked).toBe(true);
    await auth(a().post(`${P}/calls/outbound/unblock`)).send({}).expect(403);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'calls.outbound.blocked' })).toBe(1);
  });

  it('originate: internal needs no step-up, external does; endpoint offline is 409', async () => {
    const id = h.ids.alice;
    await auth(a().post(`${P}/calls/originate`)).send({ endpointId: id, destination: '12' }).expect(422);
    await auth(a().post(`${P}/calls/originate`)).send({ endpointId: id, destination: '1002' }).expect(202);
    await auth(a().post(`${P}/calls/originate`)).send({ endpointId: id, destination: '+919876543210' }).expect(202);
    await staleStepUp();
    await auth(a().post(`${P}/calls/originate`)).send({ endpointId: id, destination: '1002' }).expect(202);
    const denied = await auth(a().post(`${P}/calls/originate`)).send({ endpointId: id, destination: '+919876543210' }).expect(403);
    expect(denied.body.error.code).toBe('step_up_required');
    h.stub.offline.add('alice');
    expect((await auth(a().post(`${P}/calls/originate`)).send({ endpointId: id, destination: '1002' }).expect(409)).body.error.code).toBe('endpoint_offline');
    await auth(a().post(`${P}/calls/originate`)).send({ endpointId: '22222222-2222-4222-8222-222222222222', destination: '1002' }).expect(404);
  });

  it('recordings: policy, start, list, playback with step-up, audio headers, delete', async () => {
    const pol = await auth(a().get(`${P}/recordings/policy`)).expect(200);
    expect(pol.body).toMatchObject({ mode: 'off', announce: true, retentionDays: 90, minFreeGb: 5, promptAvailable: true });
    await auth(a().put(`${P}/recordings/policy`)).send({ ...POLICY, retentionDays: 0 }).expect(422);
    await auth(a().put(`${P}/recordings/policy`)).send(POLICY).expect(200);
    const c = await startActive();
    const started = await auth(a().post(`${P}/calls/${c.sid}/recording/start`)).expect(200);
    await auth(a().post(`${P}/calls/${c.sid}/recording/start`)).expect(409);
    await auth(a().post(`${P}/calls/${c.sid}/recording/stop`)).expect(200);
    const rid = started.body.recording.id as string;
    await until(async () => (await h.db.col('recordings').findOne({ _id: rid as never }))?.state === 'completed');
    const list = await auth(a().get(`${P}/recordings?sessionId=${c.sid}`)).expect(200);
    expect(list.body.recordings).toHaveLength(1);
    expect(list.body.recordings[0]).toMatchObject({ id: rid, state: 'completed', consent: { required: true, announced: true } });

    await staleStepUp();
    await auth(a().post(`${P}/recordings/${rid}/playback`)).expect(403);
    await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date() } });
    const grant = await auth(a().post(`${P}/recordings/${rid}/playback`)).expect(200);
    expect(grant.body.url).toMatch(new RegExp(`^/admin/v1/recordings/${rid}/audio\\?t=`));
    await a().get(grant.body.url).expect(401); // the session cookie is required as well
    await auth(a().get(`${P}/recordings/${rid}/audio`)).expect(404); // no token
    const audio = await auth(a().get(grant.body.url)).expect(200);
    expect(audio.headers['content-type']).toMatch(/^audio\/wav/);
    expect(audio.headers['cache-control']).toBe('no-store');
    expect(audio.headers['x-content-type-options']).toBe('nosniff');
    expect(audio.headers['content-disposition']).toMatch(/^inline/);
    const dl = await auth(a().get(`${grant.body.url}&download=1`)).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'recording.playback_granted' })).toBe(1);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'recording.audio_served' })).toBe(2);

    await staleStepUp();
    await auth(a().delete(`${P}/recordings/${rid}`)).expect(403);
    await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date() } });
    await auth(a().delete(`${P}/recordings/${rid}`)).expect(204);
    await auth(a().post(`${P}/recordings/${rid}/playback`)).expect(409);
    const run = await auth(a().post(`${P}/recordings/retention/run`)).expect(200);
    expect(run.body).toEqual({ deleted: 0, errors: 0 });
  });

  it('recordings: ranges, state of the encryption and conversion with step-up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bz-recapi-'));
    const enc = h.ctx.recordings.encryption!;
    (enc as unknown as { o: { dir: string } }).o.dir = dir;
    await a().get(`${P}/recordings/encryption`).expect(401);
    await auth(a().put(`${P}/recordings/policy`)).send(POLICY).expect(200);
    const c = await startActive();
    const rid = (await auth(a().post(`${P}/calls/${c.sid}/recording/start`)).expect(200)).body.recording.id as string;
    await auth(a().post(`${P}/calls/${c.sid}/recording/stop`)).expect(200);
    const row = await until(async () => {
      const r = await h.db.col<{ _id: string; state: string; name: string }>('recordings').findOne({ _id: rid });
      return r?.state === 'completed' ? r : null;
    });
    const plain = Buffer.from(`RIFF-stub-${row.name}`);
    expect((await auth(a().get(`${P}/recordings/encryption`)).expect(200)).body).toMatchObject({ available: true, pending: 1, encrypted: 0, currentKeyVersion: 1 });

    const bytes = (r: request.Test) =>
      auth(r)
        .buffer(true)
        .parse((res, cb) => {
          const parts: Buffer[] = [];
          res.on('data', (x: Buffer) => parts.push(x));
          res.on('end', () => cb(null, Buffer.concat(parts)));
        });
    const check = async () => {
      const url = (await auth(a().post(`${P}/recordings/${rid}/playback`)).expect(200)).body.url as string;
      const full = await bytes(a().get(url)).expect(200);
      expect(full.headers['accept-ranges']).toBe('bytes');
      expect(full.body.equals(plain)).toBe(true);
      const part = await bytes(a().get(url)).set('Range', 'bytes=5-8').expect(206);
      expect([part.headers['content-range'], part.headers['content-length']]).toEqual([`bytes 5-8/${plain.length}`, '4']);
      expect(part.body.equals(plain.subarray(5, 9))).toBe(true);
      expect((await auth(a().get(url)).set('Range', 'bytes=5000-').expect(416)).headers['content-range']).toBe(`bytes */${plain.length}`);
      await auth(a().get(url)).set('Range', 'bytes=5-8').set('If-Range', '"x"').expect(200);
    };
    await check(); // still the plain file
    while (await enc.runOnce());
    expect(h.stub.stored.size).toBe(0);
    await check();
    expect((await auth(a().get(`${P}/recordings`)).expect(200)).body.recordings[0].encryption).toEqual({ state: 'encrypted', plainCopy: false, error: null });

    // A recording of an older release.
    h.stub.stored.set('bz-00000000-0000-4000-8000-000000000001-1', Buffer.from('old'));
    const { _id: _drop, enc: _enc, ...base } = (await h.db.col('recordings').findOne({ _id: rid as never })) as unknown as Record<string, unknown>;
    await h.db.col('recordings').insertOne({ ...base, _id: '00000000-0000-4000-8000-000000000002', session_id: '00000000-0000-4000-8000-000000000001', name: 'bz-00000000-0000-4000-8000-000000000001-1', sha256: null, size_bytes: 3 } as never);
    const conv = (body: object) => auth(a().post(`${P}/recordings/encryption/conversion`)).send(body);
    await staleStepUp();
    await conv({ action: 'start' }).expect(403);
    await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date() } });
    await conv({ action: 'stop' }).expect(422);
    await conv({ action: 'pause' }).expect(409);
    expect((await conv({ action: 'start' }).expect(200)).body).toMatchObject({ plain: 1, conversion: { state: 'running', total: 1 } });
    while (await enc.runOnce());
    expect((await auth(a().get(`${P}/recordings/encryption`)).expect(200)).body).toMatchObject({ plain: 0, encrypted: 2, conversion: { state: 'done' } });
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it('cdr: status and list', async () => {
    const st = await auth(a().get(`${P}/cdr/status`)).expect(200);
    expect(st.body).toMatchObject({ configured: false, total: 0, rejectedLines: 0 });
    const l = await auth(a().get(`${P}/cdr?limit=5`)).expect(200);
    expect(l.body).toEqual({ records: [], nextCursor: null });
    await auth(a().get(`${P}/cdr?disposition=NOPE`)).expect(422);
  });
});
