import { appendFileSync } from 'node:fs';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';
import { sha256hex, WS_TICKET_RE } from '../../src/security/ws-ticket.service';

const ENV = ['RTC_PUBLIC_IPV4=203.0.113.7', `TURN_SECRET=${'ab'.repeat(32)}`, 'TURN_ENABLED=1', 'TURN_RELAY_MIN=49152', 'TURN_RELAY_MAX=49999'];
const IP = '198.51.100.10';

describe('WsTicketService (ADR-59)', () => {
  let h: V1Harness;
  let app: TestApp;
  let vaId = '';
  let tickets: V1Harness['ctx']['wsTickets'];
  const url = (t: string) => `/rtc/ws?bzt=${t}`;
  const issue = () => tickets.issue({ kind: 'voice_account', appId: app.app._id, voiceAccountId: vaId }, { boundIp: null });

  beforeEach(async () => {
    h = await makeV1Harness();
    appendFileSync(h.envFile, `${ENV.join('\n')}\n`);
    tickets = h.ctx.wsTickets;
    app = await h.mkApp('Tickets');
    const tenant = await h.ctx.tenancy.createTenant(app.app, { name: 'ws', externalRef: 'ws-1' }, OWNER_ACTOR);
    const va = await app.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'A', incomingMode: 'claim', webrtc: true }).expect(201);
    vaId = va.body.voiceAccount.id as string;
    await h.markApplied();
  });
  afterEach(async () => {
    await h.closeAll();
  });

  it('issues a ticket that is stored only as a hash, with the URL carrying it', async () => {
    const t = await issue();
    expect(t.ticket).toMatch(WS_TICKET_RE);
    expect(t.url).toBe(`wss://203.0.113.7/rtc/ws?bzt=${t.ticket}`);
    expect(t.ttlSeconds).toBe(60);
    const rows = await h.db.col('rtc_ws_tickets').find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!._id).toBe(sha256hex(t.ticket));
    expect(JSON.stringify(rows)).not.toContain(t.ticket);
  });

  it('a ticket works exactly once', async () => {
    const t = await issue();
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: IP })).toBe(204);
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: IP })).toBe(401);
  });

  it('two concurrent upgrades with the same ticket: exactly one wins', async () => {
    const t = await issue();
    const r = await Promise.all([1, 2, 3, 4].map(() => tickets.authorize({ originalUri: url(t.ticket), clientIp: IP })));
    expect(r.filter((x) => x === 204)).toHaveLength(1);
    expect(r.filter((x) => x === 401)).toHaveLength(3);
  });

  it('refuses missing, malformed, unknown and expired tickets', async () => {
    expect(await tickets.authorize({ originalUri: '/rtc/ws', clientIp: IP })).toBe(401);
    expect(await tickets.authorize({ originalUri: url('nope'), clientIp: IP })).toBe(401);
    expect(await tickets.authorize({ originalUri: url(`bzw_${'A'.repeat(43)}`), clientIp: IP })).toBe(401);
    const t = await issue();
    await h.db.col('rtc_ws_tickets').updateMany({}, { $set: { expires_at: new Date(Date.now() - 1000) } });
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: IP })).toBe(401);
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: undefined })).toBe(403); // no usable client address: fail closed
  });

  it('an owner ticket is bound to the address that asked for it', async () => {
    const ep = await h.ctx.sip.createEndpoint({ username: 'webphone', extension: '1090', displayName: 'W', webrtc: true } as never, 'owner-1');
    const t = await tickets.issue({ kind: 'owner_endpoint', endpointId: ep.endpoint.id }, { boundIp: IP });
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: '198.51.100.99' })).toBe(401);
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: IP })).toBe(204); // the mismatched presenter did not burn it
    const t2 = await tickets.issue({ kind: 'owner_endpoint', endpointId: ep.endpoint.id }, { boundIp: IP });
    expect(await tickets.authorize({ originalUri: url(t2.ticket), clientIp: IP })).toBe(204);
  });

  it('stops working when the voice account, application or endpoint is disabled after issuing', async () => {
    const t1 = await issue();
    await h.db.col('voice_accounts').updateOne({ _id: vaId as never }, { $set: { desired_enabled: false } });
    expect(await tickets.authorize({ originalUri: url(t1.ticket), clientIp: IP })).toBe(403);
    await h.db.col('voice_accounts').updateOne({ _id: vaId as never }, { $set: { desired_enabled: true } });
    const t2 = await issue();
    await h.db.col('applications').updateOne({ _id: app.app._id as never }, { $set: { status: 'disabled' } }); // behind the listener's back: the upgrade re-checks
    expect(await tickets.authorize({ originalUri: url(t2.ticket), clientIp: IP })).toBe(403);
  });

  it('revokeFor deletes unused tickets only', async () => {
    const used = await issue();
    await tickets.authorize({ originalUri: url(used.ticket), clientIp: IP });
    await issue();
    await issue();
    expect(await tickets.revokeFor({ voiceAccountId: vaId })).toBe(2);
    expect(await h.db.col('rtc_ws_tickets').countDocuments()).toBe(1);
  });

  it('monitor mode lets unticketed connections through and counts them; it ends by itself', async () => {
    await tickets.updateSettings({ mode: 'monitor', monitorHours: 1 }, 'owner-1');
    expect(await tickets.authorize({ originalUri: '/rtc/ws', clientIp: IP })).toBe(204);
    expect(tickets.counters().unticketed).toBe(1);
    await h.db.col('server_settings').updateOne({ _id: 'rtc.ws_ticket' as never }, { $set: { 'value.monitorUntil': new Date(Date.now() - 1000).toISOString() } });
    (tickets as unknown as { settingsCache: unknown }).settingsCache = null;
    expect(await tickets.authorize({ originalUri: '/rtc/ws', clientIp: IP })).toBe(401);
    expect((await tickets.view()).effectiveMode).toBe('enforce');
  });

  it('settings: monitor needs a duration, ranges are validated, changes are audited', async () => {
    await expect(tickets.updateSettings({ mode: 'monitor' }, 'owner-1')).rejects.toMatchObject({ status: 422 });
    await expect(tickets.updateSettings({ mode: 'enforce', ttlSeconds: 5 }, 'owner-1')).rejects.toThrow();
    await expect(tickets.updateSettings({ mode: 'enforce', extra: 1 }, 'owner-1')).rejects.toThrow();
    await tickets.updateSettings({ mode: 'enforce', ttlSeconds: 120 }, 'owner-1');
    expect((await tickets.issue({ kind: 'voice_account', appId: app.app._id, voiceAccountId: vaId }, { boundIp: null })).ttlSeconds).toBe(120);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'rtc.ws_ticket.settings_updated' })).toBe(1);
  });

  it('ten refused attempts lock the address for 15 minutes: bad requests are refused, a fresh valid ticket still passes', async () => {
    for (let i = 0; i < 10; i++) expect(await tickets.authorize({ originalUri: url('bad'), clientIp: '203.0.113.50' })).toBe(401);
    const t = await issue();
    expect(await tickets.authorize({ originalUri: url('bad'), clientIp: '203.0.113.50' })).toBe(403);
    expect(await tickets.authorize({ originalUri: '/rtc/ws', clientIp: '203.0.113.50' })).toBe(403);
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: '203.0.113.50' })).toBe(204); // a shared NAT address is not blocked for valid tickets
    expect(await tickets.authorize({ originalUri: url(t.ticket), clientIp: '203.0.113.50' })).toBe(403); // used ticket from a locked address
    const t2 = await issue();
    expect(await tickets.authorize({ originalUri: url(t2.ticket), clientIp: IP })).toBe(204); // other addresses are unaffected
    await tickets.flush();
    expect(await h.db.col('security_bans').countDocuments({ source: 'ws_auth', state: 'active' })).toBe(1);
  });

  it('the hourly cap per application is enforced', async () => {
    await tickets.updateSettings({ mode: 'enforce', perAppPerHour: 10 }, 'owner-1');
    const now = new Date();
    // Ten tickets of other accounts of the application (issued earlier in the hour), so the per-account burst cap is not what answers.
    await h.db.col('rtc_ws_tickets').insertMany(Array.from({ length: 10 }, (_, i) => ({ _id: String(i).padStart(64, "0"), subject_kind: 'voice_account', subject_id: `other-${i}`, endpoint_username: `o${i}`, app_id: app.app._id, bound_ip: null, issued_at: new Date(now.getTime() - 600_000), expires_at: new Date(now.getTime() - 540_000), used_at: null, used_ip: null })) as never);
    await expect(issue()).rejects.toMatchObject({ status: 429 });
  });

  it('one voice account cannot hoard tickets: 6 per minute, the 7th is refused with 429', async () => {
    for (let i = 0; i < 6; i++) await issue();
    await expect(issue()).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
  });
});
