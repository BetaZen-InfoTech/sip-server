import { MetaGraphClient, MetaGraphError } from '../../src/integrations/meta/graph-client';
import { merge, sha256OfCidrs } from '../../src/integrations/meta/ip-ranges.service';
import { bicBlocked, computeBlockers, maskWa, nextState, scrub, usernameFor, type MetaConnectionDoc, type MetaFacts } from '../../src/integrations/meta/model';
import { APP_SECRET, PNID, TOKEN, fakeGraph } from './meta-world';
import { createHmac } from 'node:crypto';

const facts = (over: Partial<MetaFacts> = {}): MetaFacts => ({ verified: false, failure: null, sipConfigured: false, answered: false, activated: false, disabled: false, credentialsChanged: false, ...over });

describe('Meta connection state machine', () => {
  it('rises one proven step at a time and never skips evidence', () => {
    const cur = { state: 'pending' as const, last_good_state: 'pending' as const };
    expect(nextState(cur, facts()).state).toBe('pending');
    expect(nextState(cur, facts({ verified: true })).state).toBe('verified');
    expect(nextState(cur, facts({ verified: true, sipConfigured: true })).state).toBe('configured');
    expect(nextState(cur, facts({ verified: true, sipConfigured: true, answered: true })).state).toBe('tested');
    expect(nextState(cur, facts({ verified: true, sipConfigured: true, answered: true, activated: true })).state).toBe('active');
    // activation without a test call, or a call without SIP configuration, proves nothing
    expect(nextState(cur, facts({ verified: true, activated: true, answered: true })).state).toBe('verified');
    expect(nextState(cur, facts({ verified: true, sipConfigured: true, activated: true })).state).toBe('configured');
  });

  it('disables, errors and recovers only up to the last good state', () => {
    const all = facts({ verified: true, sipConfigured: true, answered: true, activated: true });
    expect(nextState({ state: 'active', last_good_state: 'active' }, { ...all, disabled: true }).state).toBe('disabled');
    expect(nextState({ state: 'active', last_good_state: 'active' }, { ...all, failure: 'token_invalid' })).toEqual({ state: 'error', blockers: ['token_invalid'] });
    expect(nextState({ state: 'error', last_good_state: 'configured' }, all).state).toBe('configured');
    expect(nextState({ state: 'disabled', last_good_state: 'active' }, all).state).toBe('configured');
    expect(nextState({ state: 'active', last_good_state: 'active' }, { ...all, credentialsChanged: true }).state).toBe('pending');
  });
});

describe('Meta blockers from stored facts', () => {
  const doc = (over: Partial<MetaConnectionDoc> = {}): MetaConnectionDoc =>
    ({
      state: 'pending', blockers: [], route: { kind: 'none' }, sip: { hostname: null }, secrets: { token_id: null, app_secret_id: null, verify_token_id: 'v', sip_password_id: null }, evidence: { webhook_verified_at: null }, capabilities: null,
      ...over,
    }) as unknown as MetaConnectionDoc;
  const ctx = { sipMetaHostEnabled: false, apiHost: null, tlsHost: null, ipRangesConfirmed: false, runtimeMode: 'controlled' as const, trunkApplied: null, hasToken: false, hasAppSecret: false };

  it('names every missing prerequisite and nothing else once they are in place', () => {
    expect(computeBlockers(doc(), ctx)).toEqual(expect.arrayContaining(['credentials_missing', 'app_secret_missing', 'sip_host_missing', 'api_host_missing', 'tls_not_ready', 'meta_ip_ranges_missing', 'webhook_not_verified', 'route_missing']));
    const ok = computeBlockers(doc({ sip: { hostname: 'sip-meta.example.com' } as never, route: { kind: 'ivr', flow_id: 'f' }, evidence: { webhook_verified_at: new Date() } as never }), { ...ctx, sipMetaHostEnabled: true, apiHost: 'api.example.com', tlsHost: 'sip-meta.example.com', ipRangesConfirmed: true, hasToken: true, hasAppSecret: true });
    expect(ok).toEqual([]);
  });

  it('reports an unapplied trunk only after SIP was configured and refuses direct mode', () => {
    expect(computeBlockers(doc({ state: 'verified' }), { ...ctx, trunkApplied: false })).not.toContain('sip_apply_pending');
    expect(computeBlockers(doc({ state: 'configured', secrets: { sip_password_id: 'p' } as never }), { ...ctx, trunkApplied: false })).toContain('sip_apply_pending');
    expect(computeBlockers(doc(), { ...ctx, runtimeMode: 'direct' })).toContain('runtime_direct_mode');
  });
});

describe('Meta helpers', () => {
  it('keeps personal data and secrets out of text', () => {
    expect(maskWa('+919811122233')).toBe('***2233');
    expect(scrub(`failed with EAAGabcdefghijkl and Bearer abcdefghijkl12345 at https://x/?access_token=SECRET1&appsecret_proof=abc&ok=1`)).not.toMatch(/EAAGabcdefghijkl|abcdefghijkl12345|SECRET1/);
    expect(scrub('x'.repeat(1000)).length).toBe(300);
  });
  it('knows the countries without business-initiated calling and both username forms', () => {
    for (const n of ['+14155550100', '+201001234567', '+84901234567', '+2348012345678']) expect(bicBlocked(n)).toBe(true);
    expect(bicBlocked('+919800012345')).toBe(false);
    expect(usernameFor('+919800012345', 'e164_noplus')).toBe('919800012345');
    expect(usernameFor('+919800012345', 'e164')).toBe('+919800012345');
  });
});

describe('Meta IP ranges', () => {
  it('merges siblings, drops contained prefixes and hashes order independently', () => {
    expect(merge(['10.0.0.0/25', '10.0.0.128/25', '10.0.0.0/24', '192.0.2.0/24', '192.0.2.5'])).toEqual(['10.0.0.0/24', '192.0.2.0/24']);
    expect(merge(['10.0.0.0/25', '10.0.0.128/25'])).toEqual(['10.0.0.0/24']);
    expect(sha256OfCidrs(['10.0.0.0/24', '192.0.2.0/24'])).toBe(sha256OfCidrs(['192.0.2.0/24', '10.0.0.0/24']));
    expect(merge(['999.1.1.1/24', 'nonsense'])).toEqual([]);
  });
});

describe('Meta Graph client', () => {
  it('sends the token in a header with an appsecret_proof and never in the URL', async () => {
    const g = fakeGraph();
    const c = new MetaGraphClient({ version: 'v26.0', token: TOKEN, appSecret: APP_SECRET, transport: g.transport });
    await c.getPhoneNumber(PNID);
    const l = g.log[0]!;
    expect(l.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(l.query.get('appsecret_proof')).toBe(createHmac('sha256', APP_SECRET).update(TOKEN).digest('hex'));
    expect(JSON.stringify([...l.query.entries()])).not.toContain(TOKEN);
  });

  it('maps Graph errors without leaking the token and classifies them', async () => {
    const g = fakeGraph();
    g.state.fail = { status: 400, code: 190, message: `Invalid token ${TOKEN} Bearer abcdefghij12345` };
    const c = new MetaGraphClient({ version: 'v26.0', token: TOKEN, appSecret: null, transport: g.transport });
    const err = await c.getPhoneNumber(PNID).catch((e) => e);
    expect(err).toBeInstanceOf(MetaGraphError);
    expect(err.tokenInvalid).toBe(true);
    expect(err.message).not.toContain('abcdefghij12345');
    g.state.fail = { status: 403, code: 200, message: 'Permissions error' };
    expect((await c.getWaba('1234567').catch((e) => e)).permissionMissing).toBe(true);
  });

  it('refuses unsafe versions and path segments, and reads the SIP password only when asked', async () => {
    const g = fakeGraph();
    expect(() => new MetaGraphClient({ version: 'v26.0/../x', token: TOKEN, appSecret: null, transport: g.transport })).toThrow();
    const c = new MetaGraphClient({ version: 'v26.0', token: TOKEN, appSecret: null, transport: g.transport });
    await expect(c.getPhoneNumber('../etc')).rejects.toThrow();
    g.state.servers = [{ hostname: 'sip-meta.example.com', port: '5061' }];
    expect((await c.getSettings(PNID, false)).servers[0]!.password).toBeNull();
    expect((await c.getSettings(PNID, true)).servers[0]!.password).toBeTruthy();
  });

  it('turns a network failure into a typed error', async () => {
    const c = new MetaGraphClient({ version: 'v26.0', token: TOKEN, appSecret: null, transport: async () => { throw new Error('boom ' + TOKEN); } });
    const err = await c.getWaba('1234567').catch((e) => e);
    expect(err).toMatchObject({ kind: 'network' });
    expect(err.message).not.toContain(TOKEN);
  });
});
