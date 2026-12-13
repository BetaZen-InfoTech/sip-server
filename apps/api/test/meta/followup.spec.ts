import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { until } from '../support/call-harness';
import { bizenlyWorld } from '../support/bizenly-world';
import { MetaController } from '../../src/http/meta.controller';
import { REQUIRE_STEP_UP } from '../../src/http/owner-session.guard';
import { MetaGraphClient, MetaGraphError } from '../../src/integrations/meta/graph-client';
import type { MetaConnectionDoc } from '../../src/integrations/meta/model';
import { BIZ, OWNER, PNID, TOKEN, WA_USER, WABA, metaWorld, type MetaWorld } from './meta-world';

const WA_DIGITS = WA_USER.slice(1);
jest.setTimeout(240_000);

describe('WhatsApp (Meta) follow-ups of the Phase 11 review', () => {
  let w: MetaWorld;
  beforeEach(async () => {
    w = await metaWorld();
    await w.prepareServer();
  });
  afterEach(async () => w.close());

  const blockersOf = async (id: string) => (await w.h.ctx.meta.connections.view(await w.h.ctx.meta.connections.getDoc(id))).blockers;

  it('the application context renders a connected WhatsApp trunk into the Asterisk configuration (sip.useMeta is bound)', async () => {
    const c = await w.bringUp(await w.create());
    const p = await w.h.ctx.sip.preview();
    expect(p.pjsip).toContain(c.trunk_name);
    expect(p.dialplan).toContain(c.trunk_name);
    expect(p.pjsip).not.toContain(w.graph.state.password); // the preview is redacted
  });

  describe('apply pending after a password reset or a trunk change (finding 2)', () => {
    it('stays clear after the apply, turns pending on a SIP password reset and clears with the next apply', async () => {
      const c = await w.bringUp(await w.create());
      expect(await blockersOf(c._id)).not.toContain('sip_apply_pending');
      expect(c.evidence.applied_sig).toEqual(expect.any(String));
      w.graph.state.password = 'MetaRotated-Passw0rd.xyz789';
      await w.h.ctx.meta.connections.resetSipPassword(c._id, { confirm: PNID }, OWNER);
      expect(await blockersOf(c._id)).toContain('sip_apply_pending');
      await w.markTrunkApplied(await w.h.ctx.meta.connections.getDoc(c._id));
      expect(await blockersOf(c._id)).not.toContain('sip_apply_pending');
    });

    it('turns pending when a rendered trunk setting changes and does not flag a label change', async () => {
      const c = await w.bringUp(await w.create());
      await w.h.ctx.meta.connections.update(c._id, { label: 'Renamed' }, OWNER);
      expect(await blockersOf(c._id)).not.toContain('sip_apply_pending');
      await w.h.ctx.meta.connections.update(c._id, { sip: { maxChannels: c.sip.max_channels + 3 } }, OWNER);
      expect(await blockersOf(c._id)).toContain('sip_apply_pending');
      await w.markTrunkApplied(await w.h.ctx.meta.connections.getDoc(c._id));
      expect(await blockersOf(c._id)).not.toContain('sip_apply_pending');
    });

    it('does not claim pending for a connection whose applied signature is unknown (older records)', async () => {
      const c = await w.bringUp(await w.create());
      await w.h.db.col('meta_connections').updateOne({ _id: c._id as never }, { $unset: { 'evidence.applied_sig': '' } });
      await w.h.db.col('meta_connections').updateOne({ _id: c._id as never }, { $set: { sip_password_sha256: 'changed' } });
      expect(await blockersOf(c._id)).not.toContain('sip_apply_pending');
    });
  });

  describe('Graph concurrency per connection (finding 20)', () => {
    const settingsBody = Buffer.from(JSON.stringify({ calling: { status: 'ENABLED', sip: { status: 'ENABLED', servers: [] } } }));
    function gated() {
      const state = { active: 0, max: 0, release: [] as (() => void)[] };
      const transport = () =>
        new Promise<{ status: number; body: Buffer }>((resolve) => {
          state.active++;
          state.max = Math.max(state.max, state.active);
          state.release.push(() => {
            state.active--;
            resolve({ status: 200, body: settingsBody });
          });
        });
      const mk = (key: string | undefined) => new MetaGraphClient({ version: 'v23.0', token: TOKEN, appSecret: null, transport, ...(key ? { gateKey: key } : {}) });
      return { state, mk };
    }
    const tick = () => new Promise((r) => setTimeout(r, 15));

    it('shares the limit of 4 across separate client instances of one connection', async () => {
      const g = gated();
      const calls = Array.from({ length: 10 }, () => g.mk('conn-A').getSettings(PNID, false));
      await tick();
      expect(g.state.active).toBe(4);
      while (g.state.release.length) {
        g.state.release.shift()!();
        await tick();
      }
      await Promise.all(calls);
      expect(g.state.max).toBe(4);
    });

    it('does not let one connection use the budget of another', async () => {
      const g = gated();
      const a = Array.from({ length: 6 }, () => g.mk('conn-B1').getSettings(PNID, false));
      const b = Array.from({ length: 6 }, () => g.mk('conn-B2').getSettings(PNID, false));
      await tick();
      expect(g.state.active).toBe(8);
      while (g.state.release.length) {
        g.state.release.shift()!();
        await tick();
      }
      await Promise.all([...a, ...b]);
    });

    it('refuses further requests once the queue of a connection is full', async () => {
      const g = gated();
      const ok = Array.from({ length: 20 }, () => g.mk('conn-C').getSettings(PNID, false)); // 4 running + 16 waiting
      await tick();
      await expect(g.mk('conn-C').getSettings(PNID, false)).rejects.toBeInstanceOf(MetaGraphError);
      while (g.state.release.length) {
        g.state.release.shift()!();
        await tick();
      }
      await Promise.all(ok);
    });
  });

  describe('connection caps and tenant isolation of provisioning (findings 16, 17)', () => {
    it('refuses to return another tenant\'s connection for the same phone number', async () => {
      const bw = await bizenlyWorld(w.h);
      const input = { phoneNumberId: '1000000000001', wabaId: '2000000000001', businessNumber: '+919800000001' };
      const first = await w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { ...input, tenantId: bw.tenant.wsA1 });
      expect(first.created).toBe(true);
      expect((await w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { ...input, tenantId: bw.tenant.wsA1 })).created).toBe(false);
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { ...input, tenantId: bw.tenant.wsA2 })).rejects.toMatchObject({ status: 409, code: 'conflict' });
    });

    it('a tenant-bound caller cannot provision under a tenant outside its binding', async () => {
      const bw = await bizenlyWorld(w.h);
      const input = { phoneNumberId: '1000000000077', wabaId: '2000000000077', businessNumber: '+919800000077' };
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { ...input, tenantId: bw.tenant.wsA2 }, {}, [bw.tenant.wsA1])).rejects.toMatchObject({ status: 404, code: 'not_found' });
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, input, {}, [bw.tenant.wsA1])).rejects.toMatchObject({ status: 404 });
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { ...input, tenantId: bw.tenant.wsA1 }, {}, [bw.tenant.wsA1])).resolves.toMatchObject({ created: true });
    });

    it('allows two connections per tenant and refuses the third', async () => {
      const bw = await bizenlyWorld(w.h);
      const p = (n: number) => ({ phoneNumberId: `10000000001${n}`, wabaId: '2000000000001', businessNumber: `+91980000001${n}`, tenantId: bw.tenant.wsA1 });
      await w.h.ctx.meta.connections.provisionFromApp(bw.a.app, p(1));
      await w.h.ctx.meta.connections.provisionFromApp(bw.a.app, p(2));
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, p(3))).rejects.toMatchObject({ status: 409, code: 'conflict' });
      // another tenant of the same application is not affected
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { ...p(4), tenantId: bw.tenant.wsB1 })).resolves.toMatchObject({ created: true });
    });

    it('allows an application at most 10 connections', async () => {
      const bw = await bizenlyWorld(w.h);
      const tenants = [bw.tenant.wsA1, bw.tenant.wsA2, bw.tenant.wsB1];
      for (let i = 0; i < 10; i++) {
        await w.h.ctx.meta.connections.create({ appId: bw.a.app._id, tenantId: tenants[i % 3]!, label: `Fill ${i}`, wabaId: '2000000000001', phoneNumberId: `50000000000${i}`, businessNumber: `+9198000001${String(i).padStart(2, '0')}`, metaAppId: null, messagingAccountId: null, callingDirection: 'both' }, OWNER);
      }
      await expect(w.h.ctx.meta.connections.provisionFromApp(bw.a.app, { phoneNumberId: '1000000009999', wabaId: '2000000000001', businessNumber: '+919800000099', tenantId: bw.tenant.wsA1 })).rejects.toMatchObject({ status: 409, code: 'conflict' });
    });
  });

  describe('application mapping with connections (finding 5)', () => {
    const mapping = (over: Record<string, unknown> = {}) => ({ wabaId: WABA, phoneNumberId: PNID, businessNumber: BIZ, callingDirection: 'both', ...over });
    it('refuses to change the phone number id or the WABA while connections exist, and allows unrelated changes', async () => {
      await w.create();
      const id = w.a.app._id;
      await expect(w.h.ctx.apps.update(id, { mapping: mapping({ phoneNumberId: '409876543210987' }) }, 'owner-1')).rejects.toMatchObject({ code: 'invalid_state' });
      await expect(w.h.ctx.apps.update(id, { mapping: mapping({ wabaId: '409876543210988' }) }, 'owner-1')).rejects.toMatchObject({ code: 'invalid_state' });
      await expect(w.h.ctx.apps.update(id, { mapping: mapping({ callingDirection: 'inbound' }) }, 'owner-1')).resolves.toBeDefined();
    });
    it('refuses a switch of connectionType of a WAapi application while a connection exists', async () => {
      const wa = await w.h.mkApp('WAapi', { kind: 'waapi', mapping: { waapiAccountId: 'wa-acc-1', connectionType: 'official_cloud_api', phoneNumberId: '1100000000001', wabaId: '2100000000001' } });
      await w.h.ctx.meta.connections.provisionFromApp(wa.app, { phoneNumberId: '1100000000001', wabaId: '2100000000001', businessNumber: '+919800011111' });
      await expect(w.h.ctx.apps.update(wa.app._id, { mapping: { waapiAccountId: 'wa-acc-1', connectionType: 'qr_session' } }, 'owner-1')).rejects.toMatchObject({ code: 'invalid_state' });
    });
    it('allows the change when no connection exists', async () => {
      await expect(w.h.ctx.apps.update(w.a.app._id, { mapping: mapping({ phoneNumberId: '409876543210987' }) }, 'owner-1')).resolves.toBeDefined();
    });
  });

  describe('permission delete needs a fresh step-up (finding 9)', () => {
    it('marks the route as step-up protected', () => {
      expect(Reflect.getMetadata(REQUIRE_STEP_UP, MetaController.prototype.removePermission)).toBe(true);
    });
  });

  describe('a replayed accept does not restore a revoked permission (finding 21)', () => {
    it('keeps the record revoked for the original event and accepts a newer accept', async () => {
      const c = await w.create();
      await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: 'test-app-secret' }, OWNER);
      const conn = await w.h.ctx.meta.connections.getDoc(c._id);
      const eventAt = new Date(1_800_000_000_000);
      const reply = (at: Date) => ({ waId: WA_DIGITS, response: 'accept' as const, permanent: true, expiresAt: null, responseSource: 'user_action' as const, eventAt: at, source: 'webhook' as const });
      await w.h.ctx.meta.permissions.applyReply(conn, reply(eventAt));
      for (let i = 0; i < 4; i++) await w.h.ctx.meta.permissions.recordOutcome(c._id, WA_DIGITS, false);
      expect((await w.h.ctx.meta.permissions.get(conn, WA_DIGITS))!.status).toBe('revoked');
      await w.h.ctx.meta.permissions.applyReply(conn, reply(eventAt)); // replay
      expect((await w.h.ctx.meta.permissions.get(conn, WA_DIGITS))!.status).toBe('revoked');
      await w.h.ctx.meta.permissions.applyReply(conn, reply(new Date(eventAt.getTime() + 60_000))); // a genuinely new accept
      expect((await w.h.ctx.meta.permissions.get(conn, WA_DIGITS))!.status).toBe('permanent');
    });
  });

  describe('createBusinessCall status codes (finding 8) and the ring window (finding 3)', () => {
    let c: MetaConnectionDoc;
    let vaId: string;
    const create = (over: Record<string, unknown> = {}) => w.h.ctx.meta.calls.createBusinessCall(w.a.app._id, { connectionId: c._id, voiceAccountId: vaId, to: WA_USER, ...over }, { tenantIds: null, voiceAccountId: null });
    beforeEach(async () => {
      c = await w.bringUp(await w.create());
      const tenant = await w.h.ctx.tenancy.createTenant(w.a.app, { name: 'Shop', externalRef: PNID }, { type: 'owner', id: 'owner-1' }, {});
      vaId = (await w.a.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'Agent One' }).expect(201)).body.voiceAccount.id;
      await w.h.markApplied();
      await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    });

    it('answers 409 meta_not_ready, 422 business_initiated_unavailable and 404 not_found with the documented codes', async () => {
      await expect(create()).rejects.toMatchObject({ status: 409, code: 'meta_not_ready' });
      await w.h.ctx.meta.connections.enableCalling(c._id, {}, OWNER);
      await w.h.ctx.meta.connections.markAnswered(c._id, 'inbound');
      await w.h.ctx.meta.connections.activate(c._id, OWNER);
      await expect(create()).rejects.toMatchObject({ status: 422, code: 'business_initiated_unavailable' }); // outbound not enabled
      await w.h.ctx.meta.connections.update(c._id, { outboundEnabled: true }, OWNER);
      await expect(create({ voiceAccountId: randomUUID() })).rejects.toMatchObject({ status: 404, code: 'not_found' });
      await w.h.ctx.meta.connections.update(c._id, { callingDirection: 'inbound' }, OWNER);
      await expect(create()).rejects.toMatchObject({ status: 422, code: 'business_initiated_unavailable' });
    });

    it('never rings an employee for a WhatsApp call longer than 25 seconds', async () => {
      await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
      const a = w.h.stub.inbound({
        context: `bz-in-${c.trunk_name}`,
        exten: BIZ,
        args: ['did', BIZ],
        caller: WA_USER,
        id: 'a-ring25',
        variables: { 'PJSIP_HEADER(read,X-WA-Meta-Phone-Number-Id)': PNID, 'PJSIP_HEADER(read,X-WA-Meta-WACID)': 'wacid.RING25' },
      });
      const dials = await until(async () => {
        const d = w.h.stub.requestsMatching('POST', /\/dial$/);
        return d.length ? d : null;
      });
      expect(a).toBeTruthy();
      for (const r of dials) {
        const t = Number((r.query as Record<string, unknown> | undefined)?.timeout ?? (r.body as Record<string, unknown> | null)?.timeout);
        expect(t).toBeGreaterThan(0);
        expect(t).toBeLessThanOrEqual(25);
      }
    });
  });
});
