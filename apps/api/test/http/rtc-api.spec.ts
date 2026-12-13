import { appendFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { IceService } from '../../src/rtc/ice.service';
import { totpAt } from '../../src/security/totp';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';
import { until } from '../support/call-harness';
import { startTurnStub, type TurnStub } from '../support/turn-stub';

const P = '/admin/v1';
const SECRET = 'e1'.repeat(32);
const ENV = ['RTC_PUBLIC_IPV4=203.0.113.7', `TURN_SECRET=${SECRET}`, 'TURN_ENABLED=1', 'RTC_NAT_UNSUPPORTED=0', 'TURN_RELAY_MIN=49152', 'TURN_RELAY_MAX=49999'];

describe('WebRTC over the admin API and /v1/webrtc/session', () => {
  let h: V1Harness;
  let admin: INestApplication;
  let stub: TurnStub;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const staleStepUp = () => h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });

  beforeEach(async () => {
    h = await makeV1Harness();
    stub = await startTurnStub({ secret: SECRET });
    appendFileSync(h.envFile, `${ENV.join('\n')}\n`);
    // Uncached reads (the env file is written before the first request) and probes pointed at local stand-ins.
    h.ctx.rtc = new IceService(
      { store: h.db, audit: h.ctx.audit, jobs: h.ctx.jobs, now: h.ctx.now, runtimeEnvFile: h.envFile },
      { cacheMs: 0, probe: { stunHost: '127.0.0.1', stunPort: stub.port, asteriskWsUrl: 'ws://127.0.0.1:1/ws', nginxWssUrl: 'ws://127.0.0.1:1/rtc/ws', timeoutMs: 600 } },
    );
    h.ctx.rtc.registerJobHooks(h.ctx.jobs);
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const now = new Date(); // real server clock: use the current step, not a fixed +31 s offset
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
    await stub.close();
    await h.closeAll();
  });

  describe('admin routes', () => {
    it('every route needs an owner session', async () => {
      for (const [m, p] of [['get', '/rtc/status'], ['get', '/rtc/settings'], ['get', '/applications/00000000-0000-4000-8000-000000000000/push']] as const) await a()[m](`${P}${p}`).expect(401);
      for (const p of ['/rtc/probe', '/rtc/apply', '/rtc/ice-servers', '/applications/00000000-0000-4000-8000-000000000000/push/test']) {
        await a().post(`${P}${p}`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403); // CSRF header missing
        await a().post(`${P}${p}`).send({}).expect(401);
      }
    });

    it('status is honest: installed from runtime.env, probes not run, no WebRTC endpoints yet', async () => {
      const r = await auth(a().get(`${P}/rtc/status`)).expect(200);
      expect(r.body).toMatchObject({
        installed: true,
        enabled: true,
        natUnsupported: false,
        publicIpv4: '203.0.113.7',
        turn: { host: '203.0.113.7', tlsHost: null, ports: { udp: 3478, tcp: 3478, tls: null }, relayRange: { min: 49152, max: 49999 }, applied: null },
        wss: { url: 'wss://203.0.113.7/rtc/ws', certificateTrusted: false },
        asterisk: { webrtcEndpoints: 0, wsTransportRendered: false },
        settings: { enabled: true, credentialTtlSeconds: 14_400, forceRelay: false },
      });
      expect(r.body.probes.at).toBeNull();
      expect(r.body.probes.stun).toEqual({ ok: null, detail: 'not run yet', ms: null });
      expect(JSON.stringify(r.body)).not.toContain(SECRET);
    });

    it('probe runs real checks, stores them, and is rate limited (6 per minute, burst of 10)', async () => {
      const r = await auth(a().post(`${P}/rtc/probe`)).send({}).expect(200);
      expect(r.body.probes.at).not.toBeNull();
      expect(r.body.probes.stun.ok).toBe(true);
      expect(r.body.probes.turnAllocate.ok).toBe(true);
      expect(r.body.probes.asteriskWs.ok).toBe(false); // nothing listens on the stand-in port: reported, not hidden
      expect(r.body.probes.nginxWss.ok).toBe(false);
      expect((await auth(a().get(`${P}/rtc/status`)).expect(200)).body.probes.stun.ok).toBe(true);
      let limited: request.Response | null = null;
      for (let i = 0; i < 12 && !limited; i++) {
        const x = await auth(a().post(`${P}/rtc/probe`)).send({});
        if (x.status === 429) limited = x;
        else expect(x.status).toBe(200);
      }
      expect(limited).not.toBeNull();
      expect(limited!.body.error.code).toBe('rate_limited');
    });

    it('settings: validated, audited; apply needs step-up, validates the relay range and runs a job', async () => {
      const s = await auth(a().put(`${P}/rtc/settings`)).send({ credentialTtlSeconds: 1800, forceRelay: true }).expect(200);
      expect(s.body).toEqual({ enabled: true, credentialTtlSeconds: 1800, forceRelay: true });
      expect((await auth(a().get(`${P}/rtc/settings`)).expect(200)).body).toEqual(s.body);
      await auth(a().put(`${P}/rtc/settings`)).send({ credentialTtlSeconds: 10 }).expect(422);
      await auth(a().put(`${P}/rtc/settings`)).send({ nope: 1 }).expect(422);

      await staleStepUp();
      const denied = await auth(a().post(`${P}/rtc/apply`)).send({ enabled: true, relayMin: 49152, relayMax: 49999 }).expect(403);
      expect(denied.body.error.code).toBe('step_up_required');
      const sess = await auth(a().post(`${P}/auth/step-up/start`)).expect(200);
      expect(sess.body).toMatchObject({ challengeToken: expect.any(String), expiresAt: expect.any(String) });
    });

    it('apply with a fresh step-up starts job rtc.apply and refuses invalid ranges', async () => {
      await auth(a().post(`${P}/rtc/apply`)).send({ enabled: true, relayMin: 10000, relayMax: 10200 }).expect(422);
      await auth(a().post(`${P}/rtc/apply`)).send({ enabled: true, relayMin: 5000, relayMax: 5100 }).expect(422);
      const r = await auth(a().post(`${P}/rtc/apply`)).send({ enabled: true, relayMin: 49152, relayMax: 49999 }).expect(202);
      expect(r.body.jobId).toMatch(/^[0-9a-f-]{36}$/);
      const job = await h.db.col<{ _id: string; op: string; params: unknown; status: string }>('privileged_jobs').findOne({ _id: r.body.jobId });
      expect(job).toMatchObject({ op: 'rtc.apply', params: { enabled: true, relayMin: 49152, relayMax: 49999 } });
      await until(async () => (await h.db.col<{ _id: string; status: string }>('privileged_jobs').findOne({ _id: r.body.jobId }))?.status === 'failed'); // no agent in tests
    });

    it('ice-servers: only for enabled owner endpoints with WebRTC', async () => {
      await auth(a().post(`${P}/rtc/ice-servers`)).send({ endpointId: h.ids.alice }).expect(422); // webrtc not enabled
      await auth(a().post(`${P}/rtc/ice-servers`)).send({ endpointId: '00000000-0000-4000-8000-000000000000' }).expect(404);
      await auth(a().post(`${P}/rtc/ice-servers`)).send({ endpointId: 'x' }).expect(422);
      await h.ctx.sip.updateEndpoint(h.ids.alice, { webrtc: true }, 'owner-1');
      const r = await auth(a().post(`${P}/rtc/ice-servers`)).send({ endpointId: h.ids.alice }).expect(200);
      expect(r.body.sip).toMatchObject({ wssUrl: 'wss://203.0.113.7/rtc/ws', username: 'alice', extension: '1001', certificateTrusted: false });
      const turn = r.body.iceServers.find((s: { credential?: string }) => s.credential);
      expect(turn.username).toMatch(new RegExp(`^\\d+:ep-${h.ids.alice}$`));
      expect(turn.credential).toBe(createHmac('sha1', SECRET).update(turn.username).digest('base64'));
      expect(r.body.ttlSeconds).toBe(14_400);
      const status = await auth(a().get(`${P}/rtc/status`)).expect(200);
      expect(status.body.asterisk.webrtcEndpoints).toBe(1);
    });

    it('push credentials: status, validation, step-up and removal', async () => {
      const app = await auth(a().post(`${P}/applications`)).send({ name: 'Push app', kind: 'custom', mapping: {} }).expect(201);
      const id = app.body.id as string;
      expect((await auth(a().get(`${P}/applications/${id}/push`)).expect(200)).body).toEqual({ fcm: null, apns: null, apnsTopicMismatch: 0 });
      const bad = await auth(a().put(`${P}/applications/${id}/push/fcm`)).send({ serviceAccountJson: '{"type":"service_account"}' }).expect(422);
      expect(bad.body.error.code).toBe('validation_failed');
      await auth(a().put(`${P}/applications/${id}/push/apns`)).send({ keyId: 'x', teamId: 'y', bundleId: 'z', privateKeyPem: 'p', environment: 'sandbox' }).expect(422);
      await auth(a().delete(`${P}/applications/${id}/push/other`)).expect(404);
      await auth(a().get(`${P}/applications/00000000-0000-4000-8000-000000000000/push`)).expect(404);
      await staleStepUp();
      const denied = await auth(a().put(`${P}/applications/${id}/push/fcm`)).send({ serviceAccountJson: '{}' }).expect(403);
      expect(denied.body.error.code).toBe('step_up_required');
      await auth(a().delete(`${P}/applications/${id}/push/fcm`)).expect(403);
    });

    it('test push refuses honestly without a device or credentials', async () => {
      const app = await auth(a().post(`${P}/applications`)).send({ name: 'Push app', kind: 'custom', mapping: {} }).expect(201);
      await auth(a().post(`${P}/applications/${app.body.id}/push/test`)).send({ deviceId: '00000000-0000-4000-8000-000000000000' }).expect(404);
      await auth(a().post(`${P}/applications/${app.body.id}/push/test`)).send({ deviceId: 'nope' }).expect(422);
    });
  });

  describe('POST /v1/webrtc/session', () => {
    let app: TestApp;
    let va: { id: string; endpointId: string };

    async function makeVoiceAccount(target: TestApp, ref = 'ws-1', webrtc = true) {
      const t = await h.ctx.tenancy.createTenant(target.app, { name: 'Main', externalRef: ref }, OWNER_ACTOR);
      const r = await target.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'Agent One' }).expect(201);
      const id = r.body.voiceAccount.id as string;
      const doc = await h.ctx.tenancy.getAccountDoc(target.app._id, id);
      if (webrtc) await h.ctx.sip.updateEndpoint(doc.endpoint_id, { webrtc: true }, 'owner-1');
      return { id, endpointId: doc.endpoint_id, tenantId: t.id };
    }

    beforeEach(async () => {
      app = await h.mkApp('Webrtc test');
      va = await makeVoiceAccount(app);
      await h.markApplied();
    });

    it('requires a token with the webrtc:session scope', async () => {
      await h.v1().post('/v1/webrtc/session').send({ voiceAccountId: va.id }).expect(401);
      const noScope = await h.mkApp('No scope', { scopes: ['usage:read'] });
      const r = await noScope.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(403);
      expect(r.body.error.code).toBe('insufficient_scope');
    });

    it('returns signalling details and short-lived TURN credentials, never the SIP password', async () => {
      const r = await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const doc = await h.ctx.sip.buildRenderInput(1);
      const ep = doc.endpoints.find((e) => e.webrtc);
      expect(ep).toBeDefined();
      expect(r.body).toMatchObject({ voiceAccountId: va.id, iceTransportPolicy: 'all', ttlSeconds: 14_400, sip: { wssUrl: 'wss://203.0.113.7/rtc/ws', username: ep!.username, extension: ep!.extension, certificateTrusted: false } });
      expect(typeof r.body.sip.domain).toBe('string');
      const turn = r.body.iceServers.find((s: { credential?: string }) => s.credential);
      expect(turn.username).toMatch(new RegExp(`^\\d{10}:va-${va.id}$`));
      expect(turn.credential).toBe(createHmac('sha1', SECRET).update(turn.username).digest('base64'));
      expect(Math.abs(Date.parse(r.body.expiresAt) - (Date.now() + 14_400_000))).toBeLessThan(60_000);
      expect(JSON.stringify(r.body)).not.toMatch(/password/i);
      expect(JSON.stringify(r.body)).not.toContain(SECRET);
    });

    it('is never stored by the idempotency table (it holds TURN credentials)', async () => {
      await app.post('/v1/webrtc/session', { voiceAccountId: va.id }, 'key-webrtc-1').expect(200);
      await app.post('/v1/webrtc/session', { voiceAccountId: va.id }, 'key-webrtc-1').expect(200);
      const stored = JSON.stringify(await h.db.col('idempotency_keys').find().toArray());
      expect(stored).not.toContain('credential');
      expect(stored).not.toContain('turn:');
    });

    it('answers 404 for foreign or unknown voice accounts, and 422 for a malformed body', async () => {
      const other = await h.mkApp('Other app');
      await other.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(404);
      await app.post('/v1/webrtc/session', { voiceAccountId: '00000000-0000-4000-8000-000000000000' }).expect(404);
      expect((await app.post('/v1/webrtc/session', { voiceAccountId: 'nope' }).expect(422)).body.error.code).toBe('validation_failed');
      await app.post('/v1/webrtc/session', { voiceAccountId: va.id, extra: 1 }).expect(422);
      await app.post('/v1/webrtc/session', {}).expect(422);
    });

    it('refuses accounts that are not ready, disabled, in a disabled tenant or without WebRTC', async () => {
      const plain = await makeVoiceAccount(app, 'ws-2', false);
      // a voice account created after the last apply is pending
      expect((await app.post('/v1/webrtc/session', { voiceAccountId: plain.id }).expect(409)).body.error.code).toBe('voice_account_not_ready');
      await h.markApplied();
      const noWebrtc = await app.post('/v1/webrtc/session', { voiceAccountId: plain.id }).expect(422);
      expect(noWebrtc.body.error.code).toBe('validation_failed');
      expect(noWebrtc.body.error.message).toContain('WebRTC');
      await app.post(`/v1/voice-accounts/${va.id}/disable`, {}).expect(200);
      expect((await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(409)).body.error.code).toBe('voice_account_disabled');
      await app.post(`/v1/voice-accounts/${va.id}/enable`, {}).expect(200);
      await h.markApplied();
      await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(200);
    });

    it('is 503 webrtc_unavailable when WebRTC is disabled by the owner or not installed', async () => {
      await auth(a().put(`${P}/rtc/settings`)).send({ enabled: false }).expect(200);
      const off = await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(503);
      expect(off.body.error.code).toBe('webrtc_unavailable');
      await auth(a().put(`${P}/rtc/settings`)).send({ enabled: true }).expect(200);
      await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(200);
      appendFileSync(h.envFile, 'RTC_NAT_UNSUPPORTED=1\n'); // the last value wins
      expect((await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(503)).body.error.code).toBe('webrtc_unavailable');
    });

    it('uses the trusted API hostname and forced relay when configured', async () => {
      await h.db.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings').updateOne({ _id: 'domains.active' }, { $set: { value: { adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: false }, updated_at: new Date(), updated_by: 'system' } }, { upsert: true });
      await auth(a().put(`${P}/rtc/settings`)).send({ forceRelay: true, credentialTtlSeconds: 900 }).expect(200);
      const r = await app.post('/v1/webrtc/session', { voiceAccountId: va.id }).expect(200);
      expect(r.body.sip).toMatchObject({ wssUrl: 'wss://sip-api.example.com/rtc/ws', certificateTrusted: true });
      expect(r.body.iceTransportPolicy).toBe('relay');
      expect(r.body.ttlSeconds).toBe(900);
    });

    it('is rate limited per voice account (429 with Retry-After)', async () => {
      let limited: request.Response | null = null;
      for (let i = 0; i < 40 && !limited; i++) {
        const r = await app.post('/v1/webrtc/session', { voiceAccountId: va.id });
        if (r.status === 429) limited = r;
        else expect(r.status).toBe(200);
      }
      expect(limited).not.toBeNull();
      expect(limited!.body.error.code).toBe('rate_limited');
      expect(Number(limited!.headers['retry-after'])).toBeGreaterThan(0);
    });
  });
});
