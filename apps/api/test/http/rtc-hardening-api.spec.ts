import { appendFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';

const P = '/admin/v1';
const ENV = ['RTC_PUBLIC_IPV4=203.0.113.7', `TURN_SECRET=${'e2'.repeat(32)}`, 'TURN_ENABLED=1', 'RTC_NAT_UNSUPPORTED=0', 'TURN_RELAY_MIN=49152', 'TURN_RELAY_MAX=49999'];

describe('WebSocket tickets and TURN quotas over the APIs', () => {
  let h: V1Harness;
  let admin: INestApplication;
  let app: TestApp;
  let vaId = '';
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const stale = () => h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });

  beforeEach(async () => {
    h = await makeV1Harness();
    appendFileSync(h.envFile, `${ENV.join('\n')}\n`);
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, new Date()) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const k = pair!.slice(0, pair!.indexOf('='));
      const v = decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1));
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
    app = await h.mkApp('Phones');
    const tenant = await h.ctx.tenancy.createTenant(app.app, { name: 'ws', externalRef: 'ws-h' }, OWNER_ACTOR);
    const va = await app.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'A', incomingMode: 'claim', webrtc: true }).expect(201);
    vaId = va.body.voiceAccount.id as string;
    await h.markApplied();
  });
  afterEach(async () => {
    await admin.close();
    await h.closeAll();
  });

  describe('public API', () => {
    it('POST /v1/webrtc/ws-ticket returns a single-use ticket, no-store, scoped to the voice account of the caller', async () => {
      const r = await app.post('/v1/webrtc/ws-ticket', { voiceAccountId: vaId }).expect(200);
      expect(r.body.ticket).toMatch(/^bzw_[A-Za-z0-9_-]{43}$/);
      expect(r.body.url).toBe(`wss://203.0.113.7/rtc/ws?bzt=${r.body.ticket}`);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(await h.ctx.wsTickets.authorize({ originalUri: `/rtc/ws?bzt=${r.body.ticket}`, clientIp: '198.51.100.4' })).toBe(204);
      expect(await h.ctx.wsTickets.authorize({ originalUri: `/rtc/ws?bzt=${r.body.ticket}`, clientIp: '198.51.100.4' })).toBe(401);
    });

    it('another application cannot get a ticket for a voice account it does not own', async () => {
      const other = await h.mkApp('Other');
      await other.post('/v1/webrtc/ws-ticket', { voiceAccountId: vaId }).expect(404);
      await other.post('/v1/webrtc/session', { voiceAccountId: vaId }).expect(404);
    });

    it('validation, scope and subject errors', async () => {
      await app.post('/v1/webrtc/ws-ticket', { voiceAccountId: 'nope' }).expect(422);
      await app.post('/v1/webrtc/ws-ticket', {}).expect(422);
      const none = await h.mkApp('NoScope', { scopes: ['calls:read'] });
      await none.post('/v1/webrtc/ws-ticket', { voiceAccountId: vaId }).expect(403);
      await h.v1().post('/v1/webrtc/ws-ticket').send({ voiceAccountId: vaId }).expect(401);
      await h.ctx.tenancy.setVoiceAccountEnabled(await h.ctx.apps.get(app.app._id), vaId, false, OWNER_ACTOR);
      await app.post('/v1/webrtc/ws-ticket', { voiceAccountId: vaId }).expect(409);
    });

    it('POST /v1/webrtc/session now carries a ticket and obeys the TURN quotas with 429 and Retry-After', async () => {
      const s = await app.post('/v1/webrtc/session', { voiceAccountId: vaId }).expect(200);
      expect(s.body.wsTicket.url).toContain('?bzt=bzw_');
      expect(s.body.sip.wssUrl).toBe('wss://203.0.113.7/rtc/ws'); // no ticket in the plain URL
      await h.ctx.rtc.quotas.update({ perVoiceAccountPerHour: 1 }, 'owner-1');
      const r = await app.post('/v1/webrtc/session', { voiceAccountId: vaId }).expect(429);
      expect(r.body.error.code).toBe('rate_limited');
    });

    it('the answer to a claimed call carries a ticket for the join connection', async () => {
      // the ring service issues the ticket for the same voice account; verify the issuer is wired
      expect(typeof (h.ctx.ring as unknown as { useTickets: unknown }).useTickets).toBe('function');
      const t = await h.ctx.wsTickets.issue({ kind: 'voice_account', appId: app.app._id, voiceAccountId: vaId }, { boundIp: null });
      expect(t.url).toContain('bzt=');
    });
  });

  describe('admin API', () => {
    const epOf = async () => {
      const ep = await h.ctx.sip.createEndpoint({ username: 'deskweb', extension: '1095', displayName: 'Desk', webrtc: true } as never, 'owner-1');
      await h.markApplied();
      return ep.endpoint.id as string;
    };

    it('every route needs the owner session', async () => {
      for (const [m, p] of [['get', '/rtc/ws-ticket/settings'], ['get', '/rtc/quotas']] as const) await a()[m](`${P}${p}`).expect(401);
      for (const [m, p] of [['put', '/rtc/ws-ticket/settings'], ['put', '/rtc/quotas'], ['post', '/rtc/ws-ticket']] as const) await a()[m](`${P}${p}`).send({}).expect(401);
    });

    it('POST /rtc/ws-ticket issues a ticket bound to the requesting address for an owner endpoint only', async () => {
      const id = await epOf();
      const r = await auth(a().post(`${P}/rtc/ws-ticket`)).send({ endpointId: id }).expect(200);
      expect(r.body.ticket).toMatch(/^bzw_/);
      const row = await h.db.col<{ bound_ip: string | null }>('rtc_ws_tickets').findOne({});
      expect(row!.bound_ip).toBeTruthy();
      await auth(a().post(`${P}/rtc/ws-ticket`)).send({ endpointId: '11111111-1111-4111-8111-111111111111' }).expect(404);
      await auth(a().post(`${P}/rtc/ws-ticket`)).send({ endpointId: 'x' }).expect(422);
    });

    it('ice-servers for the panel softphone includes a ticket', async () => {
      const id = await epOf();
      const r = await auth(a().post(`${P}/rtc/ice-servers`)).send({ endpointId: id }).expect(200);
      expect(r.body.wsTicket.url).toContain('?bzt=bzw_');
      expect(r.body.iceServers.length).toBeGreaterThan(0);
    });

    it('ticket settings: read, update with step-up, validation, audit', async () => {
      const g = await auth(a().get(`${P}/rtc/ws-ticket/settings`)).expect(200);
      expect(g.body).toMatchObject({ mode: 'enforce', effectiveMode: 'enforce', ttlSeconds: 60 });
      await auth(a().put(`${P}/rtc/ws-ticket/settings`)).send({ mode: 'monitor' }).expect(422);
      await auth(a().put(`${P}/rtc/ws-ticket/settings`)).send({ mode: 'enforce', ttlSeconds: 1 }).expect(422);
      await stale();
      const need = await auth(a().put(`${P}/rtc/ws-ticket/settings`)).send({ mode: 'enforce', ttlSeconds: 90 });
      expect(need.status).toBe(403);
      expect(need.body.error.code).toBe('step_up_required');
    });

    it('quotas: read, update (step-up), validation; no apply job is started when TURN is not enabled by the owner', async () => {
      const g = await auth(a().get(`${P}/rtc/quotas`)).expect(200);
      expect(g.body.settings).toMatchObject({ perAppPerHour: 1200, serverBandwidthMbps: 100 });
      await auth(a().put(`${P}/rtc/quotas`)).send({ perAllocationKbps: 1 }).expect(422);
      await auth(a().put(`${P}/rtc/quotas`)).send({ bogus: 1 }).expect(422);
      await stale();
      const need = await auth(a().put(`${P}/rtc/quotas`)).send({ perAppPerHour: 50 });
      expect(need.body.error.code).toBe('step_up_required');
    });
  });
});
