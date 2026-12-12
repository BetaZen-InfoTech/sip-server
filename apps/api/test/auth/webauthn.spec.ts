import { SoftAuthenticator, type SoftAlg } from '../support/soft-authenticator';
import { META, OWNER_EMAIL, OWNER_PASSWORD, makeSecurityHarness, type SecHarness } from '../support/p15-security-harness';

const HOST = 'admin.example.test';
const ORIGIN = `https://${HOST}`;

describe('WebAuthn security keys (SEC-04, ADR-79)', () => {
  let h: SecHarness;
  beforeEach(async () => {
    h = await makeSecurityHarness();
  });
  afterEach(async () => h.close());


  async function registerKey(session: Awaited<ReturnType<SecHarness['enroll']>>['session'], a: SoftAuthenticator, name = 'Key 1') {
    const opts = await h.sec.webauthn.registrationOptions(session, HOST);
    const cred = a.register({ challenge: opts.challenge, rpId: HOST, origin: ORIGIN });
    return h.sec.webauthn.verifyRegistration(session, { name, credential: cred }, HOST, META);
  }

  async function loginUntilSecondFactor() {
    const start = await h.auth.startLogin({ email: OWNER_EMAIL, password: OWNER_PASSWORD }, META);
    const { token } = await h.auth.issueConsoleToken('console_login');
    await h.auth.verifyPossession({ challengeToken: start.challengeToken, code: token }, META);
    return start.challengeToken;
  }

  it.each([-7, -8, -257] as SoftAlg[])('registers and signs in with algorithm %i', async (alg) => {
    const { session } = await h.enroll();
    const a = new SoftAuthenticator(alg);
    const view = await registerKey(session, a);
    expect(view).toMatchObject({ name: 'Key 1', alg });
    h.advance(31_000);
    const ct = await loginUntilSecondFactor();
    const opts = await h.sec.webauthn.assertionOptions(ct, HOST);
    const done = await h.auth.verifySecondFactor(
      { challengeToken: ct, method: 'webauthn', code: '', credential: a.assert({ challenge: opts.challenge, rpId: HOST, origin: ORIGIN }), requestHost: HOST },
      META,
    );
    expect(done.status).toBe('complete');
    expect(await h.db.col('audit_logs').countDocuments({ action: 'auth.login.webauthn' })).toBe(1);
  });

  it('is unavailable on a host that is not the relying party', async () => {
    const { session } = await h.enroll();
    await expect(h.sec.webauthn.registrationOptions(session, '203.0.113.5')).rejects.toMatchObject({ code: 'webauthn_unavailable' });
    h.state.adminHost = null;
    expect((await h.sec.webauthn.status(HOST)).available).toBe(false);
  });

  it('refuses a wrong origin, a reused challenge, and a bad signature', async () => {
    const { session } = await h.enroll();
    const a = new SoftAuthenticator(-7);
    await registerKey(session, a);
    h.advance(31_000);
    const ct = await loginUntilSecondFactor();
    const opts = await h.sec.webauthn.assertionOptions(ct, HOST);
    const bad = a.assert({ challenge: opts.challenge, rpId: HOST, origin: ORIGIN, override: { origin: 'https://evil.example' } });
    await expect(h.auth.verifySecondFactor({ challengeToken: ct, method: 'webauthn', code: '', credential: bad, requestHost: HOST }, META)).rejects.toBeDefined();
    // another key's signature over the same challenge
    const other = new SoftAuthenticator(-7);
    const forged = { ...other.assert({ challenge: opts.challenge, rpId: HOST, origin: ORIGIN }), id: a.id, rawId: a.id };
    await expect(h.auth.verifySecondFactor({ challengeToken: ct, method: 'webauthn', code: '', credential: forged, requestHost: HOST }, META)).rejects.toBeDefined();
  });

  it('refuses a counter that does not increase and audits it', async () => {
    const { session } = await h.enroll();
    const a = new SoftAuthenticator(-7);
    await registerKey(session, a);
    for (const [i, counter] of [5, 5].entries()) {
      h.advance(31_000);
      const ct = await loginUntilSecondFactor();
      const opts = await h.sec.webauthn.assertionOptions(ct, HOST);
      const cred = a.assert({ challenge: opts.challenge, rpId: HOST, origin: ORIGIN, counter });
      const p = h.auth.verifySecondFactor({ challengeToken: ct, method: 'webauthn', code: '', credential: cred, requestHost: HOST }, META);
      if (i === 0) await expect(p).resolves.toMatchObject({ status: 'complete' });
      else await expect(p).rejects.toBeDefined();
    }
    expect(await h.db.col('audit_logs').countDocuments({ action: 'auth.webauthn.counter_regression' })).toBe(1);
  });

  it('renames and removes keys, with limits', async () => {
    const { session } = await h.enroll();
    const v = await registerKey(session, new SoftAuthenticator(-7));
    expect((await h.sec.webauthn.rename(v.id, 'Office key', session.ownerId, META)).name).toBe('Office key');
    await h.sec.webauthn.remove(v.id, session.ownerId, META);
    expect(await h.sec.webauthn.count()).toBe(0);
    await expect(h.sec.webauthn.remove(v.id, session.ownerId, META)).rejects.toMatchObject({ status: 404 });
  });
});
