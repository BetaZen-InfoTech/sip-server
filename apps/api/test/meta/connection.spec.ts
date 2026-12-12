import { API_HOST, APP_SECRET, BIZ, GENERATED_SIP_PASSWORD, OWNER, PNID, SIP_HOST, TOKEN, WABA, metaWorld, type MetaWorld } from './meta-world';

type SipTrunkLike = { name: string; operator: string; auth_mode: string; enabled: boolean; host: string; port: number; transport: string };

describe('WhatsApp (Meta) connection lifecycle', () => {
  let w: MetaWorld;
  beforeEach(async () => {
    w = await metaWorld();
  });
  afterEach(async () => w.close());

  const trunk = (name: string) => w.h.db.col<SipTrunkLike>('sip_trunks').findOne({ name });
  const checkOf = (r: { checks: { id: string; status: string }[] }, id: string) => r.checks.find((c) => c.id === id)?.status;

  it('creates a pending connection with a disabled Meta trunk and a vaulted verify token', async () => {
    const c = await w.create();
    expect(c.state).toBe('pending');
    expect(c.trunk_name).toMatch(/^wa-[0-9a-f]{8}$/);
    const t = await trunk(c.trunk_name);
    expect(t).toMatchObject({ operator: 'meta', auth_mode: 'meta', enabled: false, host: 'wa.meta.vc', port: 5061, transport: 'tls' });
    expect(c.secrets.verify_token_id).not.toBeNull();
    expect(c.secrets.token_id).toBeNull();
    const view = await w.h.ctx.meta.connections.view(c);
    expect(view.blockers).toEqual(expect.arrayContaining(['credentials_missing', 'sip_host_missing']));
    expect(view.webhook.callbackUrl).toBeNull(); // no API host yet
    expect(JSON.stringify(view)).not.toContain(c.hook_key.slice(0, 8) + 'x');
    expect(await w.h.db.col('audit_logs').countDocuments({ action: 'meta.connection.created' })).toBe(1);
  });

  it('refuses ineligible applications, mismatching ids and duplicates', async () => {
    const custom = await w.h.mkApp('Custom', { kind: 'custom' });
    await expect(w.h.ctx.meta.connections.create({ appId: custom.app._id, label: 'x1', wabaId: WABA, phoneNumberId: PNID, businessNumber: BIZ, tenantId: null }, OWNER)).rejects.toMatchObject({ code: 'app_not_eligible' });
    const qr = await w.h.mkApp('QR', { kind: 'waapi', mapping: { connectionType: 'qr_session', waapiAccountId: 'waapi-acc-1' } });
    await expect(w.h.ctx.meta.connections.create({ appId: qr.app._id, label: 'x2', wabaId: WABA, phoneNumberId: PNID, businessNumber: BIZ, tenantId: null }, OWNER)).rejects.toMatchObject({ code: 'qr_session_not_supported' });
    await expect(w.create({ phoneNumberId: '999999999999' })).rejects.toMatchObject({ code: 'validation_failed' });
    await w.create();
    await expect(w.create()).rejects.toMatchObject({ code: 'conflict' });
  });

  it('checks without credentials call nothing at Meta and report the blockers', async () => {
    const c = await w.create();
    const r = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    expect(w.graph.log).toHaveLength(0);
    expect(checkOf(r, 'credentials')).toBe('blocked');
    expect(checkOf(r, 'graph_phone')).toBe('blocked');
    expect(r.connection.state).toBe('pending');
  });

  it('verifies against Meta, configures SIP, vaults the generated password and enables the trunk', async () => {
    await w.prepareServer();
    const c = await w.create();
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    const checked = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    expect(checkOf(checked, 'graph_phone')).toBe('ok');
    expect(checkOf(checked, 'number_match')).toBe('ok');
    expect(checkOf(checked, 'graph_waba')).toBe('ok');
    expect(checkOf(checked, 'ip_ranges')).toBe('ok');
    expect(checked.connection.state).toBe('verified');
    // every Graph request carries the token in the header and an appsecret_proof, never the token in the URL
    for (const l of w.graph.log) {
      expect(l.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(l.query.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
      expect(l.query.get('access_token')).toBeNull();
    }
    w.graph.log.length = 0;
    const r = await w.h.ctx.meta.connections.configureSip(c._id, {}, OWNER);
    expect(r.applyRequired).toBe(true);
    expect(r.connection.state).toBe('configured');
    const post = w.graph.log.find((l) => l.method === 'POST')!;
    expect(post.body).toMatchObject({ calling: { sip: { status: 'ENABLED', servers: [{ hostname: SIP_HOST, port: '5061' }] }, srtp_key_exchange_protocol: 'SDES' } });
    expect((post.body!.calling as Record<string, unknown>).status).toBeUndefined(); // calling itself is a separate step
    expect(w.graph.state.callingStatus).toBe('DISABLED');
    expect(r.connection.secrets.sip_password_id).not.toBeNull();
    expect(await w.h.ctx.vault.getById(r.connection.secrets.sip_password_id!)).toBe(GENERATED_SIP_PASSWORD);
    expect((await trunk(c.trunk_name))!.enabled).toBe(true);
    expect(r.connection.blockers).toEqual([]);
  });

  it('never exposes a secret in views, audit records or errors', async () => {
    await w.prepareServer();
    const c = await w.bringUp(await w.create());
    const view = await w.h.ctx.meta.connections.view(c);
    const blob = JSON.stringify([view, await w.h.ctx.meta.connections.appView(c), await w.h.db.col('audit_logs').find({}).toArray(), c.evidence, c.capabilities]);
    for (const secret of [TOKEN, APP_SECRET, GENERATED_SIP_PASSWORD]) expect(blob).not.toContain(secret);
    expect(view.credentials).toMatchObject({ accessTokenSet: true, appSecretSet: true, verifyTokenSet: true, sipPasswordSet: true });
    const reveal = await w.h.ctx.meta.connections.revealVerifyToken(c._id, OWNER);
    expect(reveal.verifyToken.length).toBeGreaterThanOrEqual(40);
    expect(reveal.callbackUrl).toBe(`https://${API_HOST}/v1/integrations/meta/webhook/${c.hook_key}`);
    expect(await w.h.db.col('audit_logs').countDocuments({ action: 'meta.verify_token.revealed' })).toBe(1);
  });

  it('keeps SIP configuration blocked until the server side is ready, naming every blocker', async () => {
    const c = await w.create();
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    await expect(w.h.ctx.meta.connections.configureSip(c._id, {}, OWNER)).rejects.toMatchObject({ code: 'meta_not_ready', extra: { blockers: expect.arrayContaining(['sip_host_missing']) } });
    expect(w.graph.log.filter((l) => l.method === 'POST')).toHaveLength(0);
  });

  it('classifies a rejected token as an error and recovers once a valid one is entered', async () => {
    await w.prepareServer();
    const c = await w.bringUp(await w.create());
    w.graph.state.fail = { status: 400, code: 190, message: 'Invalid OAuth access token' };
    const bad = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    expect(bad.connection.state).toBe('error');
    expect(bad.connection.blockers).toContain('token_invalid');
    w.graph.state.fail = null;
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: `${TOKEN}-2` }, OWNER);
    const fixed = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    expect(['configured', 'tested', 'active']).toContain(fixed.connection.state);
  });

  it('does not move a connection when the Graph API is unreachable', async () => {
    await w.prepareServer();
    const c = await w.bringUp(await w.create());
    const real = w.graph.transport;
    w.graph.transport = async () => {
      throw new Error('ECONNRESET');
    };
    const r = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    w.graph.transport = real;
    expect(r.connection.state).toBe('configured');
    expect(r.connection.blockers).toContain('graph_unreachable');
    expect(checkOf(r, 'graph_phone')).toBe('failed');
  });

  it('flags a number that does not belong to the phone number id', async () => {
    await w.prepareServer();
    const c = await w.create();
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    w.graph.state.display = '+91 99999 00000';
    const r = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    expect(checkOf(r, 'number_match')).toBe('failed');
    expect(r.connection.state).toBe('pending');
    expect(r.connection.blockers).toContain('number_mismatch');
  });

  it('asks for explicit confirmation before replacing another SIP server at Meta', async () => {
    await w.prepareServer();
    const c = await w.create();
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    w.graph.state.servers = [{ hostname: 'other.example.net', port: '5061' }];
    await expect(w.h.ctx.meta.connections.configureSip(c._id, {}, OWNER)).rejects.toMatchObject({ code: 'meta_not_ready', extra: { blockers: ['sip_server_owned_by_other_app'] } });
    await expect(w.h.ctx.meta.connections.configureSip(c._id, { replaceOtherServer: true, confirm: 'wrong' }, OWNER)).rejects.toMatchObject({ code: 'meta_not_ready' });
    const ok = await w.h.ctx.meta.connections.configureSip(c._id, { replaceOtherServer: true, confirm: PNID }, OWNER);
    expect(ok.connection.state).toBe('configured');
    expect(w.graph.state.servers.map((s) => s.hostname)).toEqual([SIP_HOST]);
  });

  it('activation needs a tested connection: an answered call moves configured to tested', async () => {
    await w.prepareServer();
    const c = await w.bringUp(await w.create());
    expect(c.state).toBe('configured');
    await w.h.ctx.meta.connections.enableCalling(c._id, {}, OWNER);
    expect(w.graph.state.callingStatus).toBe('ENABLED');
    await expect(w.h.ctx.meta.connections.activate(c._id, OWNER)).rejects.toMatchObject({ code: 'not_tested' });
    await w.h.ctx.meta.connections.markAnswered(c._id, 'inbound');
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).state).toBe('tested');
    const active = await w.h.ctx.meta.connections.activate(c._id, OWNER);
    expect(active.state).toBe('active');
    // changing the credentials never loses what was proven: the connection returns to pending but remembers
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: `${TOKEN}-3` }, OWNER);
    const again = await w.h.ctx.meta.connections.getDoc(c._id);
    expect(again.state).toBe('pending');
    expect(again.last_good_state).toBe('active');
    const re = await w.h.ctx.meta.connections.runChecks(c._id, OWNER);
    expect(re.connection.state).toBe('active');
  });

  it('disable stops the trunk, then the connection can be deleted with its records and secrets', async () => {
    await w.prepareServer();
    const c = await w.bringUp(await w.create());
    await expect(w.h.ctx.meta.connections.remove(c._id, OWNER)).rejects.toMatchObject({ code: 'conflict' });
    const d = await w.h.ctx.meta.connections.disable(c._id, { alsoDisableCalling: true }, OWNER);
    expect(d.metaDisabled).toBe(true);
    expect(d.connection.state).toBe('disabled');
    expect((await trunk(c.trunk_name))!.enabled).toBe(false);
    expect(w.graph.state.sipStatus).toBe('DISABLED');
    await w.h.ctx.meta.connections.remove(c._id, OWNER);
    expect(await trunk(c.trunk_name)).toBeNull();
    expect(await w.h.ctx.vault.getByName(`meta:${c._id}:token`)).toBeNull();
    await expect(w.h.ctx.meta.connections.getDoc(c._id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('routes only to targets of the same application and tenant', async () => {
    const c = await w.create();
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: '00000000-0000-4000-8000-000000000000' }, OWNER)).rejects.toMatchObject({ code: 'target_not_allowed' });
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'ivr', flowId: '00000000-0000-4000-8000-000000000000' }, OWNER)).rejects.toMatchObject({ code: 'target_not_allowed' });
    const none = await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'none' }, OWNER);
    expect(none.route).toEqual({ kind: 'none' });
  });
});
