import { appendFileSync } from 'node:fs';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';

describe('disabling an application suspends its endpoints (ADR-63)', () => {
  let h: V1Harness;
  let app: TestApp;
  let vaId = '';
  let epId = '';
  const ep = () => h.db.col<{ enabled: boolean; suspended_by?: string }>('sip_endpoints').findOne({ _id: epId as never });

  beforeEach(async () => {
    h = await makeV1Harness();
    appendFileSync(h.envFile, 'RTC_PUBLIC_IPV4=203.0.113.7\nTURN_SECRET=' + 'ab'.repeat(32) + '\nTURN_ENABLED=1\n');
    app = await h.mkApp('Suspendable');
    const tenant = await h.ctx.tenancy.createTenant(app.app, { name: 'ws', externalRef: 'ws-s' }, OWNER_ACTOR);
    const va = await app.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'A', incomingMode: 'claim', webrtc: true }).expect(201);
    vaId = va.body.voiceAccount.id as string;
    epId = (await h.db.col<{ endpoint_id: string }>('voice_accounts').findOne({ _id: vaId as never }))!.endpoint_id;
    await h.markApplied();
  });
  afterEach(async () => {
    await h.closeAll();
  });

  it('disable switches the endpoint off, marks why, revokes unused tickets, and enable restores exactly that', async () => {
    const t = await h.ctx.wsTickets.issue({ kind: 'voice_account', appId: app.app._id, voiceAccountId: vaId }, { boundIp: null });
    expect((await ep())!.enabled).toBe(true);
    await h.ctx.apps.setStatus(app.app._id, 'disabled', 'owner-1');
    expect(await ep()).toMatchObject({ enabled: false, suspended_by: 'app_disabled' });
    expect(await h.db.col('rtc_ws_tickets').countDocuments({ app_id: app.app._id, used_at: null })).toBe(0);
    expect(await h.ctx.wsTickets.authorize({ originalUri: `/rtc/ws?bzt=${t.ticket}`, clientIp: '198.51.100.1' })).toBe(401);
    expect(await h.ctx.suspension.suspendedCount()).toBe(1);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'application.endpoints_suspended' })).toBe(1);

    await h.ctx.apps.setStatus(app.app._id, 'active', 'owner-1');
    expect(await ep()).toMatchObject({ enabled: true });
    expect((await ep())!.suspended_by).toBeUndefined();
    expect(await h.ctx.suspension.suspendedCount()).toBe(0);
  });

  it('an endpoint the owner had disabled stays disabled when the application is enabled again', async () => {
    await h.db.col('sip_endpoints').updateOne({ _id: epId as never }, { $set: { enabled: false } });
    await h.ctx.apps.setStatus(app.app._id, 'disabled', 'owner-1');
    expect((await ep())!.suspended_by).toBeUndefined(); // nothing was suspended by us
    await h.ctx.apps.setStatus(app.app._id, 'active', 'owner-1');
    expect(await ep()).toMatchObject({ enabled: false });
  });

  it('a voice account the application disabled itself is not switched on by enabling the application', async () => {
    await h.ctx.apps.setStatus(app.app._id, 'disabled', 'owner-1');
    await h.db.col('voice_accounts').updateOne({ _id: vaId as never }, { $set: { desired_enabled: false } });
    await h.ctx.apps.setStatus(app.app._id, 'active', 'owner-1');
    expect(await ep()).toMatchObject({ enabled: false });
  });

  it('a voice account cannot be enabled while its application is disabled', async () => {
    await h.ctx.apps.setStatus(app.app._id, 'disabled', 'owner-1');
    await expect(h.ctx.tenancy.setVoiceAccountEnabled(await h.ctx.apps.get(app.app._id), vaId, true, OWNER_ACTOR)).rejects.toMatchObject({ status: 409 });
  });

  it('a failing listener never undoes the status change', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    h.ctx.apps.addStatusListener(async () => {
      throw new Error('boom');
    });
    await expect(h.ctx.apps.setStatus(app.app._id, 'disabled', 'owner-1')).resolves.toBeDefined();
    expect((await h.ctx.apps.get(app.app._id)).status).toBe('disabled');
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});
