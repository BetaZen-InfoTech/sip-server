import { makeV1Harness, type V1Harness } from '../support/app-harness';

let h: V1Harness;
beforeEach(async () => {
  h = await makeV1Harness();
});
afterEach(async () => h.closeAll());

const QR_NOTICE = 'QR-linked WhatsApp sessions cannot place or receive WhatsApp calls through this server. WhatsApp calling needs a number on the official WhatsApp Business Platform (Cloud API).';
const OFFICIAL = { waapiAccountId: 'w-2', connectionType: 'official_cloud_api', wabaId: '1234567890', phoneNumberId: '9876543210' };

/** The smallest connection document the status route reads (validated by migration 0010 when it is inserted). */
async function insertConnection(appId: string, tenantId: string | null, state: string) {
  const now = new Date();
  await h.db.col('meta_connections').insertOne({
    _id: '33333333-3333-4333-8333-333333333333', app_id: appId, tenant_id: tenantId, label: 'Support line', waba_id: '1234567890', phone_number_id: '9876543210', business_number: '+919800000011', meta_app_id: null, messaging_account_id: null,
    calling_direction: 'inbound', graph_version: 'v26.0',
    sip: { hostname: null, srtp: 'SDES', additional_codecs: ['PCMA', 'PCMU'], webhook_delivery: true, username_form: 'e164_noplus', identify: 'header', max_channels: 10 },
    secrets: { token_id: null, app_secret_id: null, verify_token_id: null, sip_password_id: null }, secrets_set_at: { token: null, app_secret: null, sip_password: null }, sip_password_sha256: null,
    hook_key: 'k'.repeat(43), trunk_id: 'trunk-x', trunk_name: 'wa-0123abcd', state, last_good_state: state === 'error' ? 'pending' : state, blockers: [], last_error: null, capabilities: null,
    evidence: { webhook_verified_at: null, last_signed_event_at: null, signature_failures: { day: '', count: 0 }, tls_ok_at: null, applied_revision: null, last_inbound_answered_at: null, last_outbound_answered_at: null },
    outbound_enabled: false, route: { kind: 'none' }, requested_by: 'owner', created_at: now, updated_at: now, version: 1,
  } as never);
}

describe('GET /v1/waapi/status', () => {
  it('a QR-linked application has no WhatsApp calling and says why', async () => {
    const a = await h.mkApp('WAapi QR', { kind: 'waapi', mapping: { waapiAccountId: 'w-1', connectionType: 'qr_session' } });
    const r = await a.get('/v1/waapi/status').expect(200);
    expect(r.body).toEqual({ waapiAccountId: 'w-1', connectionType: 'qr_session', whatsappCalling: 'not_supported_for_qr_sessions', metaConnection: null, notice: QR_NOTICE });
  });

  it('an official Cloud API application without a connection is not configured', async () => {
    const a = await h.mkApp('WAapi official', { kind: 'waapi', mapping: OFFICIAL });
    const r = await a.get('/v1/waapi/status').expect(200);
    expect(r.body).toMatchObject({ connectionType: 'official_cloud_api', whatsappCalling: 'not_configured', metaConnection: null });
    expect(r.body.notice).not.toMatch(/QR-linked/);
  });

  it('an official application is available only once its connection was tested or is active', async () => {
    const a = await h.mkApp('WAapi live', { kind: 'waapi', mapping: OFFICIAL });
    await insertConnection(a.app._id, null, 'configured');
    expect((await a.get('/v1/waapi/status').expect(200)).body).toMatchObject({ whatsappCalling: 'not_configured', metaConnection: { id: '33333333-3333-4333-8333-333333333333', state: 'configured' } });
    await h.db.col('meta_connections').updateOne({}, { $set: { state: 'active' } });
    const r = await a.get('/v1/waapi/status').expect(200);
    expect(r.body).toMatchObject({ whatsappCalling: 'available', metaConnection: { phoneNumberId: '9876543210', state: 'active' } });
    expect(JSON.stringify(r.body)).not.toMatch(/secret|token|password|hook_key|hookKey/i);
  });

  it('other kinds are refused', async () => {
    const a = await h.mkApp('Bizenly', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'b' } });
    expect((await a.get('/v1/waapi/status').expect(422)).body.error.code).toBe('app_not_eligible');
  });

  it('a bound token only sees the connection of its tenant', async () => {
    const a = await h.mkApp('WAapi bound', { kind: 'waapi', mapping: OFFICIAL });
    const own = await h.ctx.tenancy.createTenant(a.app, { name: 'Number', externalRef: '9876543210' }, { type: 'owner', id: 'owner-1' });
    await insertConnection(a.app._id, own.id, 'active');
    const cred = await h.ctx.apps.createCredential(a.app._id, 'c', 'owner-1');
    const t = await h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, tenant_id: own.id });
    expect(t.status).toBe(200);
    const r = await h.v1().get('/v1/waapi/status').set('Authorization', `Bearer ${t.body.access_token}`).expect(200);
    expect(r.body.whatsappCalling).toBe('available');
    // a connection that belongs to no tenant is not shown to a bound token
    await h.db.col('meta_connections').updateOne({}, { $set: { tenant_id: null } });
    expect((await h.v1().get('/v1/waapi/status').set('Authorization', `Bearer ${t.body.access_token}`).expect(200)).body).toMatchObject({ whatsappCalling: 'not_configured', metaConnection: null });
  });
});
