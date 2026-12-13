import { expect, test, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

/**
 * End-to-end owner journey in a real browser: enrollment → dashboard → sign-out → MFA sign-in →
 * recovery-code sign-in → step-up → session management → audit integrity. Fails on any console
 * error or CSP violation.
 */

const REMOTE = !!process.env.E2E_BASE_URL;
/**
 * A remote target with its own throw-away database (scripts/e2e-server.sh): every test runs,
 * including those that create data. E2E_AGE_MFA_CMD ages the open sessions' MFA time there.
 */
const DISPOSABLE = !REMOTE || process.env.E2E_DISPOSABLE === '1';
const CONSOLE = `http://127.0.0.1:${process.env.E2E_CONSOLE_PORT ?? 4199}`;
const EMAIL = process.env.E2E_EMAIL ?? 'owner.e2e@betazeninfotech.com';
const PASSWORD = process.env.E2E_PASSWORD ?? `E2e-${Date.now()}-Long-Passphrase!`;

// ------------------------------------------------------------------ helpers

function base32Decode(s: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/[\s=]/g, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totp(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

let lastStep = 0;
/** A code for a 30 s step that has not been used yet (the server rejects replays). */
async function freshTotp(secret: string): Promise<string> {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    if (step > lastStep) {
      lastStep = step;
      return totp(secret, step);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function consoleToken(purpose: 'enrollment' | 'console_login'): Promise<string> {
  if (REMOTE) {
    const cmd = process.env.E2E_TOKEN_CMD!.replace('{cmd}', purpose === 'enrollment' ? 'enroll-token' : 'login-token');
    const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const m = /^\s{2}(\S{20,})\s*$/m.exec(out);
    if (!m) throw new Error('could not parse the console token output');
    return m[1]!;
  }
  const r = await fetch(`${CONSOLE}/token/${purpose}`, { method: 'POST' });
  if (!r.ok) throw new Error(`console token: ${r.status} ${await r.text()}`);
  return ((await r.json()) as { token: string }).token;
}

/** Moves every open session's last MFA time past the 5-minute step-up window. */
async function ageMfa(): Promise<void> {
  if (REMOTE) {
    execSync(process.env.E2E_AGE_MFA_CMD!, { stdio: ['ignore', 'pipe', 'pipe'] });
    return;
  }
  const r = await fetch(`${CONSOLE}/sessions/age-mfa`, { method: 'POST' });
  if (!r.ok) throw new Error(`age-mfa: ${r.status}`);
}

const SHOTS = process.env.E2E_SCREENSHOTS;
async function snap(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  page.on('console', (m) => {
    // Playwright's own injected helper stylesheet (used for its WebKit actionability/screenshot handling) is refused by
    // the strict style-src and reported by WebKit at line 0. The app ships no inline styles and is clean on Chromium and
    // Firefox, which report every violation; all other CSP violations are still failures on WebKit.
    if (webkit && m.type() === 'error' && /Refused to apply a stylesheet/.test(m.text()) && m.location().lineNumber === 0) return;
    // 401/403/4xx responses the UI handles on purpose are logged by Chrome as resource errors; ignore those.
    if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => {
    // WebKit reports a same-origin API request that a reload cancels as "… due to access control checks", even
    // though api() catches the rejection. A same-origin /admin/v1 request cannot fail a real CORS check, so only
    // that exact WebKit message is ignored; every other page error is still a failure.
    if (webkit && /\/admin\/v1\/\S* due to access control checks\.$/.test(e.message)) return;
    problems.push(`pageerror: ${e.message}`);
  });
  // A server error is a bug wherever it happens, even when the page hides it.
  page.on('response', (r) => {
    if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return problems;
}

async function signIn(page: Page, secret: string, second: { recoveryCode?: string } = {}) {
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: "Verify it's you" })).toBeVisible();
  await page.getByLabel('Console code').fill(await consoleToken('console_login'));
  await page.getByRole('button', { name: 'Verify' }).click();
  if (second.recoveryCode) {
    await page.getByRole('button', { name: /Use a recovery code/ }).click();
    await page.getByLabel('Recovery code').fill(second.recoveryCode);
  } else {
    await page.getByLabel('Authenticator app code').fill(await freshTotp(secret));
  }
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

/** Opens a page from the navigation; on phones the sidebar is behind the menu button. */
async function openPage(page: Page, name: string) {
  // After a reload the shell may not be rendered yet; deciding on the menu button before then skips opening it.
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  const menu = page.getByRole('button', { name: 'Menu' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation').first().getByRole('link', { name, exact: true }).click();
}

/** Completes the "Confirm it's you" dialog. With `expected`, the dialog must appear; otherwise it is optional (the MFA may still be fresh). */
async function stepUpIfAsked(page: Page, secret: string, expected: boolean) {
  // Only the step-up dialog counts: a form dialog that is still closing is not a verification prompt.
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: "Confirm it's you" }) });
  if (expected) await expect(dialog).toBeVisible();
  else if (!(await dialog.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false))) return;
  await dialog.getByLabel('Console code').fill(await consoleToken('console_login'));
  await dialog.getByRole('button', { name: 'Verify' }).click();
  await dialog.getByLabel('Authenticator app code').fill(await freshTotp(secret));
  await dialog.getByRole('button', { name: 'Verify' }).click();
  await expect(dialog).toBeHidden();
}

async function openApp(page: Page, name: string) {
  await openPage(page, 'Applications');
  await page.getByRole('button', { name: new RegExp(name) }).first().click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

// ------------------------------------------------------------------ the journey

test.describe.serial('owner admin panel', () => {
  let secret = '';
  let recoveryCodes: string[] = [];

  test('first visit enrolls the owner with QR + TOTP and shows recovery codes once', async ({ page }) => {
    const problems = watchConsole(page);
    // WebKit's cookie jar (as exposed by Playwright) does not report SameSite, so it is read from the Set-Cookie header.
    const setCookies: string[] = [];
    page.on('response', (r) => {
      void r.headerValue('set-cookie').then((v) => v && setCookies.push(v)).catch(() => undefined);
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Set up this controller' })).toBeVisible();
    await snap(page, '01-enroll-token');

    // A wrong token is refused with a clear message.
    await page.getByLabel('Enrollment token').fill('definitely-not-a-valid-token');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toContainText(/invalid, used or expired/i);

    await page.getByLabel('Enrollment token').fill(await consoleToken('enrollment'));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Create the owner account' })).toBeVisible();
    await expect(page.getByTestId('totp-qr').locator('svg')).toBeVisible();
    await page.getByText("Can't scan? Enter the key manually").click();
    secret = ((await page.getByTestId('totp-secret').textContent()) ?? '').replace(/\s/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await snap(page, '02-enroll-account');

    await page.getByLabel('Owner email').fill(EMAIL);
    // Too short → blocked by the browser before anything is sent.
    await page.getByLabel('Password', { exact: true }).fill('short');
    expect(await page.getByLabel('Password', { exact: true }).evaluate((el: HTMLInputElement) => el.validity.tooShort || !el.checkValidity())).toBe(true);
    // Long but weak → the server's policy check answers, nothing is created.
    await page.getByLabel('Password', { exact: true }).fill('aaaaaaaaaaaaaaaa');
    await page.getByLabel('Confirm password').fill('aaaaaaaaaaaaaaaa');
    await page.getByLabel('6-digit code from the authenticator app').fill(await freshTotp(secret));
    await page.getByRole('button', { name: 'Create owner account' }).click();
    await expect(page.getByRole('alert')).toContainText('Password does not meet the policy: use more distinct characters');
    // Mismatched confirmation is caught in the browser.
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(`${PASSWORD}x`);
    await page.getByLabel('6-digit code from the authenticator app').fill('123456'); // cleared after the failed attempt
    await page.getByRole('button', { name: 'Create owner account' }).click();
    await expect(page.getByRole('alert')).toContainText('do not match');

    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByLabel('6-digit code from the authenticator app').fill(await freshTotp(secret));
    await page.getByRole('button', { name: 'Create owner account' }).click();

    await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
    recoveryCodes = (await page.getByTestId('recovery-codes').locator('li').allTextContents()).map((s) => s.trim());
    expect(recoveryCodes).toHaveLength(10);
    await snap(page, '03-recovery-codes');
    const proceed = page.getByRole('button', { name: 'Continue to the dashboard' });
    await expect(proceed).toBeDisabled();
    await page.getByLabel('I stored these codes somewhere safe and offline.').check();
    await proceed.click();

    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(page.getByTestId('owner-email')).toHaveText(EMAIL);
    await expect(page.getByText('CPU load (1 / 5 / 15 min)')).toBeVisible();
    await snap(page, '04-overview');

    // The session cookie is HttpOnly: page scripts cannot read it.
    const visible = await page.evaluate(() => document.cookie);
    expect(visible).not.toMatch(/bz_session/);
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => /bz_session$/.test(c.name))!;
    expect(session.httpOnly).toBe(true);
    expect(setCookies.find((c) => /bz_session=/.test(c)) ?? '').toMatch(/SameSite=Strict/i);
    expect(problems).toEqual([]);
  });

  test('pages render live data: setup center, sessions, audit integrity', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Setup Center');
    await expect(page.getByRole('heading', { name: 'Setup Center' })).toBeVisible();
    await page.getByRole('tab', { name: 'Checklist' }).click(); // Phase 15: the wizard is the default tab
    await expect(page.getByTestId('setup-owner.mfa')).toContainText('Done');
    await expect(page.getByTestId('setup-smtp.email_otp')).toContainText('Action required');
    await expect(page.getByTestId('setup-telephony.trunks')).toContainText('Action required');
    await expect(page.getByTestId('setup-integrations.whatsapp')).toContainText('Optional, not set up');
    await snap(page, '05-setup');

    await openPage(page, 'Sessions');
    await expect(page.getByTestId('session-row').first()).toBeVisible();
    await expect(page.getByText('This browser')).toBeVisible();
    await snap(page, '06-sessions');

    await openPage(page, 'Audit log');
    await expect(page.getByTestId('audit-row').first()).toBeVisible();
    await page.getByLabel('Action filter').fill('auth.owner');
    // Append-only log: earlier enrollments/resets stay visible, newest first.
    await expect(page.getByTestId('audit-row').first()).toContainText('auth.owner.enrolled');
    await expect(async () => {
      const actions = await page.getByTestId('audit-row').locator('td:nth-child(3)').allTextContents();
      expect(actions.length).toBeGreaterThan(0);
      expect(actions.every((a) => a.startsWith('auth.owner'))).toBe(true);
    }).toPass();
    await page.getByLabel('Action filter').fill('');
    await page.getByLabel('Result filter').selectOption('denied');
    await expect(page.getByText('No entries match.')).toBeVisible();
    await page.getByLabel('Result filter').selectOption('');
    await page.getByRole('button', { name: 'Verify integrity' }).click();
    await expect(page.getByTestId('chain-result')).toContainText('Hash chain intact');
    await snap(page, '07-audit');

    // Deep link survives a reload.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('wrong password is rejected generically; recovery code sign-in works once', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password').fill('this-is-the-wrong-password');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');

    await signIn(page, secret, { recoveryCode: recoveryCodes[0] });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    // The same recovery code cannot be used twice.
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Console code').fill(await consoleToken('console_login'));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.getByRole('button', { name: /Use a recovery code/ }).click();
    await page.getByLabel('Recovery code').fill(recoveryCodes[0]!);
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('alert')).toContainText('Code is not valid');
    expect(problems).toEqual([]);
  });

  test('sensitive action asks for step-up verification, then succeeds', async ({ page }) => {
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await ageMfa();

    await openPage(page, 'Security');
    page.once('dialog', (d) => void d.accept()); // "Generate new recovery codes?" confirmation
    await page.getByRole('button', { name: 'Generate new recovery codes' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
    await dialog.getByLabel('Console code').fill(await consoleToken('console_login'));
    await dialog.getByRole('button', { name: 'Verify' }).click();
    await dialog.getByLabel('Authenticator app code').fill(await freshTotp(secret));
    await dialog.getByRole('button', { name: 'Verify' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);

    // Session was rotated on step-up, and the panel keeps working.
    await openPage(page, 'Overview');
    await expect(page.getByText('CPU load (1 / 5 / 15 min)')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('domains, applications (credential shown once), guides and jobs', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Domains & SSL');
    await expect(page.getByRole('heading', { name: 'Domains & SSL' })).toBeVisible();
    // Before any domain is typed, the records are already listed: Name and Content do not depend on it.
    await expect(page.getByTestId('host-sip-admin')).toContainText('sip-admin.<your-domain>');
    await expect(page.getByTestId('host-sip-api')).toContainText('DNS only');
    await expect(page.getByTestId('dns-records-unsaved')).toContainText('Type and Save your domain');
    await page.getByLabel('Base domain').fill('Example.com');
    await page.getByLabel('Public IPv4 override (optional)').fill('203.0.114.10');
    // The records to create show while typing, before saving: type, name, content, TTL, proxy status.
    await expect(page.getByTestId('dns-records-unsaved')).toContainText('click Save');
    const preview = page.getByTestId('host-sip-admin');
    for (const text of ['sip-admin.example.com', '203.0.114.10', '300', 'DNS only', 'Save first']) await expect(preview).toContainText(text);
    await expect(page.getByTestId('host-sip')).toHaveCount(0); // optional roles are off until ticked
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId('dns-records-unsaved')).toHaveCount(0);
    await expect(page.getByTestId('host-sip-admin')).toContainText('sip-admin');
    await expect(page.getByTestId('host-sip-admin')).toContainText('203.0.114.10');
    await expect(page.getByTestId('host-sip-admin')).toContainText('Not checked');
    await expect(page.getByText(/must point to this server/)).toBeVisible();
    // Real DNS from wherever the API runs: the example names do not point here.
    await page.getByRole('button', { name: 'Check DNS now' }).click();
    await expect(page.getByTestId('host-sip-admin')).not.toContainText('Not checked', { timeout: 45_000 });
    const [zone] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'BIND zone' }).click()]);
    expect(zone.suggestedFilename()).toBe('betazen-dns.zone');
    // Read-only privileged job: API (in its sandbox) → agent socket → sudo helper. On a server it
    // must succeed; the local harness has no agent, so there it ends as a failed job (not a 5xx).
    await page.getByRole('button', { name: 'Check certificates on the server' }).click();
    await expect(page.getByTestId('job-log')).toContainText(REMOTE ? 'succeeded' : /succeeded|failed/, { timeout: 60_000 });
    await snap(page, '08-domains');
    // Reload: the saved domain comes back from the server.
    await page.reload();
    await expect(page.getByTestId('host-sip-admin')).toContainText('sip-admin.example.com');

    await openPage(page, 'Applications');
    await page.getByRole('button', { name: 'New application' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Bizenly e2e');
    await page.getByLabel('Bizenly application ID').fill('bz-e2e-1');
    await page.getByLabel('Workstation IDs (comma separated)').fill('ws-1, ws-2');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Bizenly e2e' })).toBeVisible();
    await expect(page.getByText('ws-1, ws-2')).toBeVisible();
    await page.getByLabel('Credential label').fill('e2e');
    await page.getByRole('button', { name: 'Create credential' }).click();
    await expect(page.getByTestId('secret-client_secret')).toHaveText(/^bzs_[A-Za-z0-9_-]{40,}$/);
    await snap(page, '09-application-credential');
    await page.getByRole('button', { name: 'I have stored it safely' }).click();
    await expect(page.getByTestId('secret-client_secret')).toHaveCount(0);
    await expect(page.getByText('never used')).toBeVisible();
    // Private targets are refused for webhooks.
    await page.getByRole('tab', { name: 'Webhooks' }).click();
    await page.getByLabel('Endpoint URL (https)').fill('https://127.0.0.1/hook');
    await page.getByRole('button', { name: 'Add webhook' }).click();
    await expect(page.getByRole('alert')).toContainText(/private, loopback/i);
    await page.getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByRole('button', { name: 'Activate' })).toHaveCount(0);

    // Without a trusted hostname the guides open on the live domain setup (same workflow as Domains & SSL).
    await openPage(page, 'Integration guides');
    await expect(page.getByTestId('domain-status')).toContainText('No domain yet');
    await expect(page.getByTestId('host-sip-admin')).toContainText('203.0.114.10');
    await expect(page.getByRole('button', { name: 'Check DNS now' })).toBeVisible();
    await expect(page).toHaveURL(/#\/guides$/);
    const guideNav = page.getByRole('navigation', { name: 'Guides' });
    await guideNav.getByRole('button', { name: 'API quick start' }).click();
    await expect(page).toHaveURL(/#\/guides\/api$/);
    await expect(page.getByText(/whose certificate is self-signed, so HTTPS clients reject it/)).toBeVisible();
    await page.getByRole('button', { name: 'Set up domain & SSL' }).click();
    await expect(page.getByTestId('host-sip-admin')).toBeVisible();
    await snap(page, '10-guides-domain-setup');
    await page.reload();
    await expect(page.getByTestId('host-sip-admin')).toBeVisible(); // #/guides/dns survives a reload
    await guideNav.getByRole('button', { name: 'WhatsApp Business Calling (Meta)' }).click();
    await expect(page.getByText('wa.meta.vc')).toBeVisible();
    await guideNav.getByRole('button', { name: 'Verifying webhooks' }).click();
    await expect(page.getByText('Python (Flask)')).toBeVisible();

    await openPage(page, 'Jobs');
    await expect(page.getByRole('heading', { name: 'Command Center' })).toBeVisible();
    // The inventory job from the domains page is listed; expanding it shows its full log.
    await page.getByRole('button', { name: /Certificate inventory/ }).first().click();
    await expect(page.getByTestId('job-log')).toContainText(REMOTE ? 'succeeded' : /succeeded|failed/);
    // Command Center (UI-14): server-side filters, the combined run view and the manual command catalog.
    await page.getByLabel('Status').selectOption('queued');
    await expect(page.getByTestId('jobs-empty')).toBeVisible();
    await page.getByLabel('Status').selectOption('');
    await expect(page.getByTestId('jobs-list')).toBeVisible();
    await page.getByRole('tab', { name: 'Upgrades, restores and changes' }).click();
    await expect(page.getByText('This view only reads it', { exact: false })).toBeVisible();
    await page.getByRole('tab', { name: 'Manual commands' }).click();
    await expect(page.getByTestId('manual-commands-note')).toContainText('never runs them');
    await expect(page.getByTestId('manual-commands').getByText('sudo ss -tulpn')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('certificate: real DNS check, Let\'s Encrypt staging certificate served, then removed', async ({ page }) => {
    // Opt-in, real server only: E2E_TLS_BASE_DOMAIN=<a-b-c-d>.sslip.io (resolves to the server's IP).
    const base = process.env.E2E_TLS_BASE_DOMAIN;
    test.skip(!REMOTE || !DISPOSABLE || !base, 'needs a disposable server instance and E2E_TLS_BASE_DOMAIN');
    test.setTimeout(420_000);
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Domains & SSL');
    await page.getByLabel('Base domain').fill(base!);
    await page.getByLabel('Public IPv4 override (optional)').fill('');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId('host-sip-admin')).toContainText(`sip-admin.${base}`);
    await page.getByRole('button', { name: 'Check DNS now' }).click();
    await expect(page.getByTestId('host-sip-admin')).toContainText('Points here', { timeout: 60_000 });
    await expect(page.getByTestId('host-sip-api')).toContainText('Points here');

    // Staging is preselected while nothing is active.
    await expect(page.getByLabel(/Test run with the Let's Encrypt staging service/)).toBeChecked();
    await page.getByRole('button', { name: 'Run staging test' }).click();
    const log = page.getByTestId('job-log');
    await expect(log).toContainText(/succeeded|failed/, { timeout: 300_000 });
    await snap(page, '11-tls-staging-job');
    await expect(log).toContainText('succeeded');
    await expect(page.getByText('staging (not trusted)')).toBeVisible();

    // The guides know about it.
    await openPage(page, 'Integration guides');
    await expect(page.getByTestId('domain-status')).toContainText('Staging certificate only');

    // And it can be removed again (also restores the server to IP-only).
    await openPage(page, 'Domains & SSL');
    page.once('dialog', (d) => void d.accept()); // confirmation
    await page.getByRole('button', { name: 'Stop serving hostnames' }).click();
    await expect(page.getByTestId('job-log')).toContainText(/succeeded|failed/, { timeout: 120_000 });
    await expect(page.getByTestId('job-log')).toContainText('succeeded');
    await expect(page.getByText('none yet')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('SIP: handoff trunk, bulk numbers, business hours and channel sections are present and read-only until used', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'SIP');
    await expect(page.getByTestId('sip-handoff-trunk')).toBeVisible();
    await expect(page.getByTestId('sip-did-bulk')).toBeVisible();
    // Nothing can be checked or imported before a trunk and numbers are chosen.
    await expect(page.getByTestId('bulk-check')).toBeDisabled();
    await expect(page.getByTestId('bulk-import')).toBeDisabled();
    await expect(page.getByTestId('sip-did-routing')).toBeVisible();
    await expect(page.getByTestId('sip-channels')).toBeVisible();
    await expect(page.getByTestId('sip-channels')).toContainText('All calls');
    expect(problems).toEqual([]);
  });

  test('SIP: endpoints, trunk, DID, preview and apply', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    page.on('dialog', (d) => void d.accept()); // confirmation for apply / delete
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'SIP');
    await expect(page.getByRole('heading', { name: 'SIP', exact: true })).toBeVisible();
    await expect(page.getByTestId('sip-status')).toBeVisible();

    // Endpoint: the password is generated by the server and shown exactly once.
    await page.getByLabel('Endpoint username').fill('e2e-phone');
    await page.getByLabel('Extension').fill('1201');
    await page.getByLabel('Display name').fill('E2E Phone');
    await page.getByRole('button', { name: 'Create endpoint' }).click();
    const pw = page.getByTestId('secret-password');
    await expect(pw).toHaveText(/^[A-Za-z0-9]{24}$/);
    const password = (await pw.textContent()) ?? '';
    await expect(page.getByTestId('softphone-settings')).toContainText('5060');
    await expect(page.getByTestId('softphone-settings')).toContainText('e2e-phone');
    await page.getByRole('button', { name: 'I have stored it safely' }).click();
    await expect(page.getByTestId('secret-password')).toHaveCount(0);
    await expect(page.getByTestId('endpoint-e2e-phone')).toContainText('1201');

    // IP-authenticated trunk using documentation addresses (RFC 5737).
    await page.getByLabel('Trunk name').fill('e2e-trunk');
    await page.getByLabel('Carrier SIP host').fill('203.0.113.10');
    await page.getByLabel('Carrier source networks (CIDR)').fill('192.0.2.0/24');
    await page.getByRole('button', { name: 'Create trunk' }).click();
    await expect(page.getByTestId('trunk-e2e-trunk')).toContainText('203.0.113.10:5060');

    // DID routed to the endpoint.
    await page.getByLabel('DID number (E.164)').fill('+919876543210');
    await page.getByLabel('DID trunk').selectOption({ label: 'e2e-trunk' });
    await page.getByLabel('Inbound route').selectOption({ label: '1201 (e2e-phone)' });
    await page.getByRole('button', { name: 'Create number' }).click();
    await expect(page.getByTestId('did-+919876543210')).toContainText('1201 (e2e-phone)');
    await expect(page.getByText('Pending changes')).toBeVisible();

    // Preview shows the endpoint, never the plain password.
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByTestId('preview-pjsip')).toContainText('e2e-phone');
    await expect(page.getByTestId('preview-dialplan')).toContainText('1201');
    await expect(page.getByTestId('preview-firewall')).toContainText('192.0.2.0/24');
    expect(await page.getByTestId('sip-preview').innerText()).not.toContain(password);
    await snap(page, '10-sip-preview');

    // Apply: on a server the agent applies it; the local harness has no agent, so the job ends as failed.
    await page.getByRole('button', { name: 'Apply configuration' }).click();
    await expect(page.getByTestId('apply-job').getByTestId('job-log')).toContainText(REMOTE ? 'succeeded' : /succeeded|failed/, { timeout: 90_000 });
    await expect(page.getByTestId('version-table')).toContainText(/applied|failed/);
    expect(await page.locator('main').innerText()).not.toContain(password);

    // Deleting the DID works (the endpoint is then no longer referenced by it).
    await page.getByTestId('did-+919876543210').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('did-+919876543210')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('Applications: policy, tenant, voice account (password once, pending apply), number allocation', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    // Where the MFA time can be aged the dialog must appear on the first sensitive action; elsewhere it is optional.
    const canAge = !REMOTE || !!process.env.E2E_AGE_MFA_CMD;
    if (canAge) await ageMfa();
    let expectDialog = canAge;
    const stepUp = async () => {
      await stepUpIfAsked(page, secret, expectDialog);
      expectDialog = false;
    };

    // A number to allocate (the SIP test deleted its own).
    await openPage(page, 'SIP');
    await page.getByLabel('DID number (E.164)').fill('+919876500001');
    await page.getByLabel('DID trunk').selectOption({ label: 'e2e-trunk' });
    await page.getByRole('button', { name: 'Create number' }).click();
    await stepUp();
    await expect(page.getByTestId('did-+919876500001')).toBeVisible();

    await openApp(page, 'Bizenly e2e');
    await expect(page.getByRole('tablist', { name: 'Application sections' })).toBeVisible();

    // Policy: client-side validation first, then a save that needs step-up.
    await page.getByRole('tab', { name: 'Policy & quotas' }).click();
    await expect(page.getByTestId('app-policy')).toBeVisible();
    await page.getByLabel('Maximum voice accounts').fill('abc');
    await page.getByRole('button', { name: 'Save policy' }).click();
    await expect(page.getByText('Whole number from 0 to 10000.')).toBeVisible();
    await page.getByLabel('Maximum voice accounts').fill('5');
    await page.getByLabel('Maximum concurrent calls').fill('2');
    await page.getByLabel('First extension').fill('2000');
    await page.getByLabel('Last extension').fill('2009');
    await page.getByLabel('Allowed destination prefixes').fill('+91');
    await page.getByRole('button', { name: 'Save policy' }).click();
    await stepUp();
    await expect(page.getByTestId('policy-saved')).toBeVisible();
    await page.reload();
    await openApp(page, 'Bizenly e2e');
    await page.getByRole('tab', { name: 'Policy & quotas' }).click();
    await expect(page.getByLabel('Maximum voice accounts')).toHaveValue('5');
    await expect(page.getByLabel('First extension')).toHaveValue('2000');
    await expect(page.getByTestId('auto-apply')).toContainText('Global setting');

    // Tenant from the mapped workstations.
    await page.getByRole('tab', { name: 'Tenants' }).click();
    await expect(page.getByTestId('tenants-empty')).toBeVisible();
    await page.getByLabel('Tenant name').fill('Workstation One');
    await page.getByLabel('Workstation ID').selectOption('ws-1');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await stepUp();
    await expect(page.getByTestId('tenant-ws-1')).toContainText('usable');

    // Voice account: the SIP password is shown once and the account waits for the owner's apply.
    await page.getByRole('tab', { name: 'Voice accounts' }).click();
    await expect(page.getByTestId('voice-accounts-empty')).toBeVisible();
    await page.getByLabel('Voice account tenant').selectOption({ label: 'Workstation One' });
    await page.getByLabel('Voice account name').fill('Agent One');
    await page.getByRole('button', { name: 'Create voice account' }).click();
    await stepUp();
    const pw = page.getByTestId('secret-sip_password');
    await expect(pw).toHaveText(/^\S{12,}$/);
    const password = (await pw.textContent()) ?? '';
    await expect(page.getByTestId('voice-account-secret')).toContainText('cannot be shown again');
    await page.getByRole('button', { name: 'I have stored it safely' }).click();
    await expect(page.getByTestId('secret-sip_password')).toHaveCount(0);
    await expect(page.getByTestId('voice-account-table')).toContainText('pending apply');
    await expect(page.getByRole('link', { name: 'Apply SIP configuration' })).toBeVisible();
    expect(await page.locator('main').innerText()).not.toContain(password);
    // Disable needs a confirmation (no step-up); the account then offers Enable.
    page.once('dialog', (d) => void d.accept());
    await page.getByTestId('voice-account-table').getByRole('button', { name: 'Disable' }).click();
    await expect(page.getByTestId('voice-account-table').getByRole('button', { name: 'Enable' })).toBeVisible();
    await page.getByTestId('voice-account-table').getByRole('button', { name: 'Enable' }).click();
    await stepUp();
    await expect(page.getByTestId('voice-account-table').getByRole('button', { name: 'Disable' })).toBeVisible();

    // The SIP page labels the application's endpoint and refuses its deletion there.
    await openPage(page, 'SIP');
    await expect(page.getByTestId('endpoint-table')).toContainText('Application: Bizenly e2e');
    await expect(page.getByTestId('endpoint-table').getByRole('row', { name: /Application: Bizenly e2e/ }).getByRole('button', { name: 'Delete' })).toBeDisabled();

    // Number allocation and release.
    await openApp(page, 'Bizenly e2e');
    await page.getByRole('tab', { name: 'Numbers' }).click();
    await expect(page.getByTestId('numbers-empty')).toBeVisible();
    await page.getByLabel('Number to allocate').selectOption('+919876500001');
    await page.getByRole('button', { name: 'Allocate number' }).click();
    await stepUp();
    await expect(page.getByTestId('did-alloc-+919876500001')).toBeVisible();
    page.once('dialog', (d) => void d.accept());
    await page.getByTestId('did-alloc-+919876500001').getByRole('button', { name: 'Release' }).click();
    await expect(page.getByTestId('did-alloc-+919876500001')).toHaveCount(0);
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on application tabs').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('Applications: incoming-call policy validates and saves; voice account WebRTC and claim mode show as badges; push form rejects bad keys', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    const canAge = !REMOTE || !!process.env.E2E_AGE_MFA_CMD;
    if (canAge) await ageMfa();
    let expectDialog = canAge;
    const stepUp = async () => {
      await stepUpIfAsked(page, secret, expectDialog);
      expectDialog = false;
    };

    await openApp(page, 'Bizenly e2e');
    await page.getByRole('tab', { name: 'Policy & quotas' }).click();
    await expect(page.getByTestId('ring-policy')).toBeVisible();
    // Client-side validation of the ring fields: nothing is sent.
    await page.getByLabel('Ring timeout (seconds)').fill('5');
    await page.getByLabel('Join timeout (seconds)').fill('abc');
    await page.getByRole('button', { name: 'Save policy' }).click();
    await expect(page.getByText('Whole number of seconds from 10 to 120.')).toBeVisible();
    await expect(page.getByText('Whole number of seconds from 5 to 60.')).toBeVisible();
    await page.getByLabel('Ring timeout (seconds)').fill('40');
    await page.getByLabel('Join timeout (seconds)').fill('25');
    await page.getByLabel('Reconnect window (seconds)').fill('45');
    await page.getByRole('button', { name: 'Save policy' }).click();
    await stepUp();
    await expect(page.getByTestId('policy-saved')).toBeVisible();
    await page.reload();
    await openApp(page, 'Bizenly e2e');
    await page.getByRole('tab', { name: 'Policy & quotas' }).click();
    await expect(page.getByLabel('Ring timeout (seconds)')).toHaveValue('40');
    await expect(page.getByLabel('Reconnect window (seconds)')).toHaveValue('45');
    // Direct push without stored credentials is flagged before saving.
    await page.getByLabel('Direct push from this server').check();
    await expect(page.getByTestId('direct-push-warning')).toBeVisible();
    await page.getByLabel('Direct push from this server').uncheck();

    // Voice account: WebRTC and claim mode through the edit form.
    await page.getByRole('tab', { name: 'Voice accounts' }).click();
    await expect(page.getByTestId('voice-account-table')).toBeVisible();
    await page.getByTestId('voice-account-table').getByRole('button', { name: 'Edit' }).first().click();
    const form = page.getByTestId('voice-account-edit');
    await form.getByLabel('WebRTC (browser or mobile app').check();
    await form.getByLabel('Incoming call mode').selectOption('claim');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await stepUp();
    await expect(page.getByTestId('voice-account-table')).toContainText('WebRTC');
    await expect(page.getByTestId('voice-account-table')).toContainText('incoming: claim');
    // No webhook subscribes to call.ringing and direct push is off, so the panel warns the account would ring nowhere.
    await expect(page.getByTestId('voice-account-table')).toContainText('no ring notification route');

    // Push tab: nothing is stored here; invalid keys are refused in the browser.
    await page.getByRole('tab', { name: 'Push' }).click();
    await expect(page.getByTestId('app-push')).toBeVisible();
    await expect(page.getByTestId('push-test-empty')).toBeVisible();
    await page.getByLabel('Service-account JSON').fill('this is not json');
    await page.getByRole('button', { name: 'Save Firebase key' }).click();
    await expect(page.getByText('This is not valid JSON.')).toBeVisible();
    await page.getByLabel('Service-account JSON').fill('{"type":"service_account","project_id":"p","client_email":"a@b.c","private_key":"nope"}');
    await page.getByRole('button', { name: 'Save Firebase key' }).click();
    await expect(page.getByText('The JSON has no private_key.')).toBeVisible();
    await page.getByLabel('APNs key ID').fill('short');
    await page.getByRole('button', { name: 'Save APNs key' }).click();
    await expect(page.getByText('Exactly 10 capital letters or digits.').first()).toBeVisible();
    await expect(page.getByText('Paste the .p8 key including the BEGIN/END PRIVATE KEY lines.')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on the Push tab').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('WebRTC & Devices: honest status, settings validation, apply needs confirmation and step-up, empty lists, unavailable softphone', async ({ page }) => {
    test.skip(!DISPOSABLE, 'changes settings; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    const canAge = !REMOTE || !!process.env.E2E_AGE_MFA_CMD;
    if (canAge) await ageMfa();

    await openPage(page, 'WebRTC & Devices');
    await expect(page.getByRole('heading', { name: 'WebRTC & Devices', level: 1 })).toBeVisible();
    await expect(page.getByTestId('rtc-status')).toBeVisible();
    // The local harness has no TURN relay installed: the page must say so instead of showing fake success.
    if (!REMOTE) {
      await expect(page.getByTestId('rtc-not-installed')).toBeVisible();
      await expect(page.getByTestId('rtc-status')).toContainText('not installed');
    }

    // Settings: the credential lifetime is validated before anything is sent.
    await page.getByLabel('Credential lifetime (seconds)').fill('10');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Whole number of seconds from 900 to 86400.')).toBeVisible();
    await page.getByLabel('Credential lifetime (seconds)').fill('7200');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByTestId('rtc-settings-saved')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Credential lifetime (seconds)')).toHaveValue('7200');

    // Apply: range validation, then a declined confirmation sends nothing, then the confirmed request asks for step-up.
    await page.getByLabel('Relay port range start').fill('12000');
    await page.getByLabel('Relay port range end').fill('12200');
    await page.getByRole('button', { name: 'Apply TURN settings' }).click();
    await expect(page.getByText('The relay range must not overlap the RTP range 10000-20000.')).toBeVisible();
    await page.getByLabel('Relay port range start').fill('49152');
    await page.getByLabel('Relay port range end').fill('49999');
    let applyRequests = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/admin/v1/rtc/apply') applyRequests++;
    });
    page.once('dialog', (d) => void d.dismiss());
    await page.getByRole('button', { name: 'Apply TURN settings' }).click();
    await page.waitForTimeout(500);
    expect(applyRequests).toBe(0);
    if (canAge) {
      page.once('dialog', (d) => void d.accept());
      await page.getByRole('button', { name: 'Apply TURN settings' }).click();
      await stepUpIfAsked(page, secret, true);
      // Where nothing is installed the server answers with a clear error instead of a job; either way the outcome is visible.
      await expect(page.getByTestId('rtc-apply-started').or(page.getByTestId('rtc-apply').getByRole('alert'))).toBeVisible();
    }

    // Probes list names every check even before the first run.
    await expect(page.getByTestId('probe-stun')).toBeVisible();
    await expect(page.getByTestId('probe-nginxWss')).toBeVisible();

    await page.getByRole('tab', { name: 'Devices' }).click();
    await expect(page.getByTestId('rtc-devices')).toBeVisible();
    await expect(page.getByTestId('devices-empty').or(page.getByTestId('device-table'))).toBeVisible();
    await page.getByRole('tab', { name: 'Ring sessions' }).click();
    await expect(page.getByTestId('rtc-ring')).toBeVisible();
    await expect(page.getByTestId('ring-empty').or(page.getByTestId('ring-table'))).toBeVisible();
    await page.getByRole('tab', { name: 'Softphone (test)' }).click();
    if (!REMOTE) await expect(page.getByTestId('softphone-unavailable')).toContainText('not installed');
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on WebRTC & Devices').toBeLessThanOrEqual(1);
    // Applying TURN settings where nothing is installed is answered with an honest 503; that is the outcome asserted above.
    expect(problems.filter((p) => !/^HTTP 503 POST \/admin\/v1\/rtc\/apply$/.test(p) && !/status of 503/.test(p))).toEqual([]);
  });

  test('WebRTC & Devices: browser softphone registers, echo call carries audio, forced relay uses a relay path', async ({ page, browserName }) => {
    test.skip(!process.env.E2E_RTC_ENDPOINT_ID || !process.env.E2E_RTC_PASSWORD, 'needs a server with WebRTC installed: set E2E_BASE_URL, E2E_RTC_ENDPOINT_ID and E2E_RTC_PASSWORD');
    test.skip(browserName !== 'chromium', 'Firefox and WebKit cannot supply a synthetic microphone in Playwright; verified by hand on those browsers');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'WebRTC & Devices');
    await page.getByRole('tab', { name: 'Softphone (test)' }).click();
    const connect = async (relay: boolean) => {
      await page.getByLabel('WebRTC endpoint').selectOption(process.env.E2E_RTC_ENDPOINT_ID!);
      await page.getByLabel('Endpoint password').fill(process.env.E2E_RTC_PASSWORD!);
      if (relay) await page.getByLabel('Force TURN relay').check();
      await page.getByRole('button', { name: 'Connect & register' }).click();
      await expect(page.getByTestId('rtc-softphone').getByText('registered', { exact: true })).toBeVisible({ timeout: 20_000 });
      await page.getByRole('button', { name: 'Call echo test (600)' }).click();
      await expect(page.getByTestId('softphone-stats')).toBeVisible({ timeout: 20_000 });
      // Audio flows both ways: the received counter leaves zero.
      await expect(page.getByTestId('softphone-stats').locator('div', { hasText: /^Received/ }).first()).not.toHaveText(/^Received0 B$/, { timeout: 20_000 });
    };
    await connect(false);
    await page.getByRole('button', { name: 'Hang up' }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await connect(true);
    await expect(page.getByTestId('softphone-stats')).toContainText('relay');
    await page.getByRole('button', { name: 'Hang up' }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    expect(problems).toEqual([]);
  });

  test('Applications: webhook secret rotation with overlap, then ending the overlap', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    const stepUp = () => stepUpIfAsked(page, secret, false);

    await openApp(page, 'Bizenly e2e');
    await page.getByRole('tab', { name: 'Webhooks' }).click();
    await page.getByLabel('Endpoint URL (https)').fill('https://hooks.example.invalid/x');
    await page.getByRole('button', { name: 'Add webhook' }).click();
    await stepUp();
    await expect(page.getByTestId('secret-signing_secret')).toBeVisible();
    await page.getByRole('button', { name: 'I have stored it safely' }).click();
    await expect(page.getByText('https://hooks.example.invalid/x')).toBeVisible();

    await page.getByRole('button', { name: 'Rotate secret' }).click();
    await expect(page.getByTestId('rotate-dialog')).toBeVisible();
    await expect(page.getByTestId('rotate-dialog').getByRole('combobox')).toHaveValue('24'); // default overlap
    await page.getByRole('button', { name: 'Rotate now' }).click();
    await stepUp();
    await expect(page.getByTestId('secret-signing_secret')).toBeVisible();
    await expect(page.getByTestId('app-secret')).toContainText('previous secret also works until');
    await page.getByRole('button', { name: 'I have stored it safely' }).click();
    const previous = page.locator('[data-testid^="previous-secret-"]');
    await expect(previous).toContainText('Previous signing secret also valid until');
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'End overlap now' }).click();
    await expect(previous).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('Applications: a failing webhook is retried, becomes dead, shows its event and can be replayed', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE, 'needs the fast retry options of the local harness; the real server retries for hours (checked live instead)');
    test.setTimeout(120_000);
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openApp(page, 'Bizenly e2e');
    await page.getByRole('tab', { name: 'Webhooks' }).click();
    await page.getByRole('button', { name: 'Send test' }).click();
    await expect(page.getByTestId('webhook-test-result')).toBeVisible({ timeout: 30_000 });

    await page.getByRole('tab', { name: 'Deliveries' }).click();
    await expect(page.getByTestId('worker-status')).toContainText('worker running');
    // The unresolvable host fails every attempt; with the harness's two attempts it ends as a dead letter.
    const dead = page.getByTestId('dispatch-dead').first();
    await expect(dead).toBeVisible({ timeout: 60_000 });
    await expect(dead).toContainText('webhook.test');
    await expect(dead).toContainText('test');
    await expect(dead).toContainText('all attempts used');
    await page.getByLabel('Filter by state').selectOption('dead');
    await expect(page.getByTestId('dispatch-dead').first()).toBeVisible();

    await page.getByRole('button', { name: 'Details' }).first().click();
    await expect(page.locator('pre').first()).toContainText('"event": "webhook.test"');

    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Replay', exact: true }).first().click();
    await expect(page.getByTestId('deliveries-notice')).toContainText('Queued for delivery again');
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('Applications: usage tab shows today, API reference lists POST /v1/calls with its scope', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    const appsExist = DISPOSABLE; // the earlier tests created the application there
    if (appsExist) {
      await openApp(page, 'Bizenly e2e');
      await page.getByRole('tab', { name: 'Usage' }).click();
      await expect(page.getByTestId('app-usage')).toContainText('billing amounts arrive in Phase 12');
      if (!REMOTE) {
        // The failed webhook attempts of the previous test are flushed to today's row within 10 s.
        const today = new Date().toISOString().slice(0, 10);
        await expect(async () => {
          await page.getByRole('button', { name: 'Refresh' }).click();
          await expect(page.getByTestId(`usage-${today}`)).toBeVisible({ timeout: 1500 });
        }).toPass({ timeout: 45_000 });
        await expect(page.getByTestId('usage-totals')).toBeVisible();
      } else {
        await expect(page.getByTestId('usage-table').or(page.getByTestId('usage-empty'))).toBeVisible();
      }
    }

    await openPage(page, 'API reference');
    await expect(page.getByRole('heading', { name: 'API reference' })).toBeVisible();
    await expect(page.getByText('There is no')).toBeVisible();
    const op = page.locator('[data-testid^="op-"]').filter({ hasText: '/v1/calls' }).filter({ hasText: 'POST' }).filter({ hasText: 'calls:write' }).first();
    await expect(op).toBeVisible();
    await expect(op).toContainText('idempotent');
    await op.getByRole('button').first().click();
    await expect(op.getByText('curl', { exact: true })).toBeVisible();
    await expect(page.getByTestId('api-websocket')).toBeVisible();
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on API reference').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('Calls: runtime state, empty tabs and CDR status without Asterisk', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Calls');
    await expect(page.getByRole('heading', { name: 'Calls', exact: true })).toBeVisible();
    // The local harness has no Asterisk: the runtime says so instead of pretending to be connected.
    await expect(page.getByTestId('runtime-status')).toContainText('ARI not configured');
    await expect(page.getByTestId('calls-live')).toContainText('No calls right now');
    await expect(page.getByTestId('originate')).toBeVisible();
    await expect(page.getByTestId('trunk-channels')).toBeVisible();

    await page.getByRole('tab', { name: 'History' }).click();
    await expect(page.getByTestId('calls-history')).toContainText('No calls match');
    await page.getByRole('tab', { name: 'Recordings' }).click();
    await expect(page.getByTestId('calls-recordings')).toContainText('No recordings yet');
    await page.getByRole('tab', { name: 'CDR' }).click();
    await expect(page.getByTestId('cdr-status')).toContainText('not configured');
    await expect(page.getByTestId('calls-cdr')).toContainText('No call detail records match');
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByTestId('recording-policy')).toBeVisible();
    await expect(page.getByTestId('kill-switch')).toContainText('outbound allowed');
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on Calls').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('Calls: policy save needs step-up and persists; block needs none, unblock does', async ({ page }) => {
    test.skip(!DISPOSABLE, 'changes settings; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    page.on('dialog', (d) => void d.accept()); // window.confirm for the kill switch
    await page.goto('/');
    await signIn(page, secret);
    await ageMfa();

    const stepUp = async () => {
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: "Confirm it's you" })).toBeVisible();
      await dialog.getByLabel('Console code').fill(await consoleToken('console_login'));
      await dialog.getByRole('button', { name: 'Verify' }).click();
      await dialog.getByLabel('Authenticator app code').fill(await freshTotp(secret));
      await dialog.getByRole('button', { name: 'Verify' }).click();
      await expect(dialog).toBeHidden();
    };

    await openPage(page, 'Calls');
    await page.getByRole('tab', { name: 'Settings' }).click();

    // Emergency block: no verification dialog even though the last MFA is old.
    await page.getByRole('button', { name: 'Block all outbound calls' }).click();
    await expect(page.getByTestId('kill-switch')).toContainText('outbound blocked');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Unblock asks for a fresh verification.
    await page.getByRole('button', { name: 'Unblock outbound calls' }).click();
    await stepUp();
    await expect(page.getByTestId('kill-switch')).toContainText('outbound allowed');

    // The recording policy needs a fresh verification and persists.
    await ageMfa();
    await page.getByLabel('Recording mode').selectOption('on_demand');
    await page.getByLabel('Keep recordings (days)').fill('30');
    await page.getByRole('button', { name: 'Save recording policy' }).click();
    await stepUp();
    await expect(page.getByTestId('recording-policy').getByText('Saved.')).toBeVisible();
    await page.reload();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByLabel('Recording mode')).toHaveValue('on_demand');
    await expect(page.getByLabel('Keep recordings (days)')).toHaveValue('30');
    expect(problems).toEqual([]);
  });

  // ---------------------------------------------------------------- Phase 10: IVR, AI providers, agents, translation
  // Written for the post-merge browser run; these tests were NOT run when they were added.

  /** A short 8 kHz mono PCM WAV (a quiet tone) for prompt upload tests. */
  function testWav(): Buffer {
    const rate = 8000;
    const n = rate / 2;
    const data = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 6000), i * 2);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(36 + data.length, 4);
    h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(rate, 24);
    h.writeUInt32LE(rate * 2, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  }

  test('IVR: create a flow, see the validation error, upload a prompt, publish, roll back, simulate, view numbers', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    const stepUp = () => stepUpIfAsked(page, secret, false);

    await openPage(page, 'IVR');
    await expect(page.getByRole('heading', { name: 'IVR', exact: true })).toBeVisible();
    await expect(page.getByTestId('ivr-empty')).toBeVisible();

    await page.getByRole('button', { name: 'New flow' }).click();
    await page.getByLabel('Flow name').fill('E2E Support');
    await page.getByRole('button', { name: 'Create flow' }).click();
    await stepUp();
    await expect(page.getByTestId('flow-title')).toHaveText('E2E Support');
    await expect(page.getByTestId('flow-preview')).toBeVisible();

    // The welcome prompt has no audio yet: the checks say so and publishing is refused.
    await expect(page.getByTestId('issue-list')).toContainText('prompt_missing');
    await page.getByRole('tab', { name: 'Versions' }).click();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();

    // Upload a generated WAV for the welcome prompt.
    await page.getByRole('tab', { name: 'Prompts' }).click();
    await expect(page.getByTestId('prompt-welcome')).toBeVisible();
    await expect(page.getByTestId('prompt-cell-welcome-en')).toContainText('no audio');
    await page.getByLabel('WAV file for welcome en').setInputFiles({ name: 'welcome.wav', mimeType: 'audio/wav', buffer: testWav() });
    await expect(page.getByTestId('prompt-cell-welcome-en')).toContainText('audio (uploaded)');
    // Speech generation is BLOCKED without a provider key; the page says so instead of pretending.
    await expect(page.getByTestId('tts-blocked')).toBeVisible();

    // Add a menu node on the Design tab; it must not break validation of unrelated nodes.
    await page.getByRole('tab', { name: 'Design' }).click();
    await page.getByLabel('New node name').fill('main_menu');
    await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('menu');
    await page.getByRole('button', { name: 'Add node' }).click();
    await expect(page.getByTestId('node-form-main_menu')).toBeVisible();
    await expect(page.getByTestId('issue-list')).toContainText('main_menu'); // its prompt has no audio
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Saved. A draft with errors')).toBeVisible();

    // Remove it again so the flow can be published with the audio that exists.
    await page.getByRole('button', { name: 'Delete node' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete node' }).click();

    // AI-01: the voicemail, ring group, API tool and call-back nodes have forms; speech input, WhatsApp and SMS are listed as blocked with the reason.
    await expect(page.getByTestId('blocked-node-types')).toContainText('speech-to-text provider key');
    for (const [type, name] of [['voicemail', 'vm_node'], ['queue', 'q_node'], ['api_tool', 'tool_node'], ['callback', 'cb_node']] as const) {
      await page.getByLabel('New node name').fill(name);
      await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption(type);
      await page.getByRole('button', { name: 'Add node' }).click();
      await expect(page.getByTestId(`node-form-${name}`)).toBeVisible();
      await page.getByRole('button', { name: 'Delete node' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete node' }).click();
    }
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByTestId('no-issues')).toBeVisible();

    // Publish twice, then roll back to the first version.
    await page.getByRole('tab', { name: 'Versions' }).click();
    for (let i = 0; i < 2; i++) {
      await page.getByLabel('Note for this version (optional)').fill(`e2e ${i + 1}`);
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
      await stepUp();
      await expect(page.getByTestId(`version-${i + 1}`)).toBeVisible();
    }
    await expect(page.getByTestId('version-2')).toContainText('live');
    await page.getByTestId('version-1').getByRole('button', { name: 'Roll back to this' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Roll back' }).click();
    await stepUp();
    await expect(page.getByTestId('version-1')).toContainText('live');

    // Simulator: the flow plays the welcome message and hangs up.
    await page.getByRole('tab', { name: 'Simulator' }).click();
    await page.getByRole('button', { name: 'Run simulation' }).click();
    await expect(page.getByTestId('sim-result')).toContainText('hangup');

    // Numbers and runs views render real states.
    await page.getByRole('tab', { name: 'Numbers' }).click();
    await expect(page.getByTestId('ivr-bindings').getByTestId('bindings-table').or(page.getByTestId('bindings-empty'))).toBeVisible();
    await page.getByRole('tab', { name: 'Runs' }).click();
    await expect(page.getByTestId('runs-empty')).toBeVisible();

    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on the IVR editor').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('AI providers: a provider without a key is BLOCKED; setting the key asks for verification', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'AI providers');
    await expect(page.getByRole('heading', { name: 'AI providers', exact: true })).toBeVisible();
    await expect(page.getByTestId('ai-status')).toBeVisible();
    await expect(page.getByTestId('ai-compliance')).toContainText('Data-processing acknowledgment');
    await expect(page.getByTestId('providers-empty')).toBeVisible();

    await page.getByRole('button', { name: 'Add provider' }).first().click();
    await page.getByLabel('Name', { exact: true }).fill('OpenAI e2e');
    await page.getByRole('dialog').getByRole('button', { name: 'Add provider' }).click();
    const row = page.getByTestId('provider-OpenAI e2e');
    await expect(row).toContainText('BLOCKED: no key');
    // No key: testing is disabled instead of failing later.
    await expect(row.getByRole('button', { name: 'Test', exact: true })).toBeDisabled();
    await expect(row.getByRole('button', { name: 'Deep test' })).toBeDisabled();

    // The key is write-only and needs a fresh verification. Fake key, never sent anywhere: no test is run.
    await ageMfa();
    await row.getByRole('button', { name: 'Set key' }).click();
    await page.getByRole('textbox', { name: 'API key' }).fill('sk-test-not-a-key');
    await page.getByRole('button', { name: 'Save key' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(row).not.toContainText('BLOCKED: no key');
    expect(await page.locator('main').innerText()).not.toContain('sk-test-not-a-key');
    await row.getByRole('button', { name: 'Remove key' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove key' }).click();
    await stepUpIfAsked(page, secret, false);
    await expect(row).toContainText('BLOCKED: no key');

    // The media self-test card reports honestly when Asterisk is not connected.
    await expect(page.getByTestId('ai-media')).toBeVisible();
    await expect(page.getByTestId('ai-settings')).toBeVisible();
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on AI providers').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  test('AI agents: a new agent whose provider has no key shows BLOCKED and cannot be published', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'AI agents');
    await expect(page.getByTestId('voice_agent-empty')).toBeVisible();
    await page.getByRole('button', { name: 'New AI agent' }).click();
    await page.getByLabel('Name', { exact: true }).fill('E2E Agent');
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await expect(page.getByTestId('agent-title')).toHaveText('E2E Agent');
    await expect(page.getByTestId('agent-editor')).toBeVisible();

    // Choose the realtime pipeline with the key-less provider from the previous test.
    await page.getByLabel('Pipeline type').selectOption('realtime');
    await page.getByRole('combobox', { name: /^Realtime provider/ }).selectOption({ label: 'OpenAI e2e (BLOCKED: no key)' });
    await page.getByLabel('Realtime model').fill('gpt-realtime');
    await expect(page.getByTestId('agent-key-blocked')).toBeVisible();

    // Publishing is refused with the BLOCKED reason (or is disabled while other errors remain).
    await page.getByRole('tab', { name: 'Versions & publish' }).click();
    await expect(page.getByTestId('agent-versions-empty')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled(); // unsaved changes
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('Translation and AI sessions render their empty states', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Translation');
    await expect(page.getByRole('heading', { name: 'Translation', exact: true })).toBeVisible();
    await expect(page.getByTestId('translator-empty')).toBeVisible();
    await expect(page.getByTestId('sessions-empty-translator')).toBeVisible();

    await openPage(page, 'AI sessions & usage');
    await expect(page.getByTestId('sessions-empty-voice_agent')).toBeVisible();
    await page.getByRole('tab', { name: 'Translation sessions' }).click();
    await expect(page.getByTestId('sessions-empty-translator')).toBeVisible();
    await page.getByRole('tab', { name: 'Usage' }).click();
    await expect(page.getByTestId('usage-empty')).toBeVisible();

    await openPage(page, 'Integration guides');
    await page.getByRole('button', { name: 'IVR, AI agents and translation' }).click();
    await expect(page.getByTestId('guide-ai')).toBeVisible();
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow on AI sessions or the guide').toBeLessThanOrEqual(1);
    expect(problems).toEqual([]);
  });

  // ---------------------------------------------------------------- Phase 12 (monitoring, billing, backups, updates, recovery, compliance)

  const noOverflow = async (page: Page, where: string) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on ${where}`).toBeLessThanOrEqual(1);
  };

  test('Monitoring: live tiles or "not measured", charts and call quality tabs; Alerts: rule edit needs step-up, SMTP shows BLOCKED', async ({ page }) => {
    test.skip(!DISPOSABLE, 'changes an alert rule; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Monitoring');
    await expect(page.getByRole('heading', { name: 'Monitoring', exact: true })).toBeVisible();
    // The harness has no Asterisk: either metric tiles or an explicit "not measured"/empty state, never a fake zero.
    await expect(page.getByTestId('monitoring-live')).toBeVisible();
    await expect(page.getByTestId('monitoring-live')).toContainText(/not measured|No samples yet|Metrics endpoint/);
    await page.getByRole('tab', { name: 'Charts' }).click();
    await expect(page.getByTestId('monitoring-charts')).toBeVisible();
    await page.getByRole('tab', { name: 'Call quality' }).click();
    await expect(page.getByTestId('monitoring-quality')).toBeVisible();
    await noOverflow(page, 'Monitoring');

    await openPage(page, 'Alerts');
    await expect(page.getByRole('heading', { name: 'Alerts', exact: true })).toBeVisible();
    await expect(page.getByTestId('alerts-firing')).toBeVisible();
    await page.getByRole('tab', { name: 'Rules' }).click();
    await expect(page.getByTestId('alerts-rules')).toBeVisible();
    await ageMfa();
    await page.getByRole('button', { name: /^Edit / }).first().click();
    await page.getByLabel('Hold before firing (seconds)').fill('120');
    await page.getByRole('button', { name: 'Save rule' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(page.getByRole('form', { name: /^Edit rule/ })).toHaveCount(0);
    await page.getByRole('button', { name: /^Edit / }).first().click();
    await expect(page.getByLabel('Hold before firing (seconds)')).toHaveValue('120');

    await page.getByRole('tab', { name: 'Notifications' }).click();
    await expect(page.getByTestId('smtp-blocked')).toContainText('BLOCKED');
    await noOverflow(page, 'Alerts');
    expect(problems).toEqual([]);
  });

  test('Billing: price rate card draft, simulate, activate (step-up), clone; invoice preview shows the disclaimer', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'Billing');
    await expect(page.getByRole('heading', { name: 'Billing', exact: true })).toBeVisible();
    await expect(page.getByTestId('billing-summary')).toBeVisible();

    await page.getByRole('tab', { name: 'Rate cards' }).click();
    const name = `E2E price ${Date.now()}`;
    await page.getByRole('button', { name: 'New rate card' }).click();
    await page.getByLabel('Card name').fill(name);
    // A malformed rate is refused client-side before any request.
    await page.getByLabel('Rule 1 rate').fill('abc');
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'rate is a decimal' })).toBeVisible();
    await page.getByLabel('Rule 1 rate').fill('0.4500');
    await page.getByRole('button', { name: 'Create draft' }).click();
    const card = page.getByTestId('rate-card-list').getByRole('button', { name: new RegExp(name) });
    await expect(card).toBeVisible();
    await card.click();

    await ageMfa();
    await page.getByRole('button', { name: 'Activate', exact: true }).click();
    await page.getByRole('button', { name: 'Activate card' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(page.getByTestId('rate-card-list').getByText('active', { exact: true }).first()).toBeVisible();

    // Simulate against the now-active card: 60 s at 0.45 per minute.
    await page.getByRole('form', { name: 'Simulate rating' }).getByRole('combobox', { name: /^Direction/ }).selectOption('outbound');
    await page.getByRole('button', { name: 'Simulate', exact: true }).click();
    await expect(page.getByTestId('simulate-result')).toContainText('0.45');

    await page.getByRole('button', { name: 'Clone as new draft' }).click();
    await expect(page.getByTestId('rate-card-list')).toContainText('v2');

    // Invoice preview: zero lines and the "not a tax invoice" disclaimer.
    await page.getByRole('tab', { name: 'Invoices' }).click();
    const appSelect = page.getByRole('form', { name: 'Preview usage statement' }).getByLabel('Application');
    if ((await appSelect.locator('option').count()) > 1) {
      await appSelect.selectOption({ index: 1 });
      const d = new Date();
      d.setUTCMonth(d.getUTCMonth() - 1);
      await page.getByLabel('Period (YYYY-MM)').first().fill(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
      await page.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(page.getByTestId('invoice-preview')).toBeVisible();
      await expect(page.getByTestId('invoice-no-lines')).toBeVisible();
      await expect(page.getByTestId('invoice-disclaimer')).toContainText('Not a tax invoice');
    }
    await noOverflow(page, 'Billing');
    expect(problems).toEqual([]);
  });

  test('Backups: validation, owner passphrase needs step-up, "Back up now" without an agent is an error; Update Center is BLOCKED without a key', async ({ page }) => {
    test.skip(!DISPOSABLE, 'changes settings; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Backups');
    await expect(page.getByRole('heading', { level: 1, name: 'Backups', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Schedule and retention' }).click();
    await page.getByLabel('Back up automatically every day').check();
    await page.getByLabel('Time of day (UTC, HH:MM)').fill('25:99');
    await page.getByRole('button', { name: 'Save schedule' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'HH:MM' })).toBeVisible();

    await page.getByRole('tab', { name: 'Encryption keys' }).click();
    await page.getByLabel('Backup passphrase').fill('too short');
    await page.getByLabel('Repeat passphrase').fill('too short');
    await page.getByRole('button', { name: /owner passphrase/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'at least 16' })).toBeVisible();
    await ageMfa();
    const strong = `E2e-Backup-${Date.now()}-Passphrase!`;
    await page.getByLabel('Backup passphrase').fill(strong);
    await page.getByLabel('Repeat passphrase').fill(strong);
    await page.getByRole('button', { name: /owner passphrase/i }).click();
    await stepUpIfAsked(page, secret, true);

    await page.getByRole('tab', { name: 'Off-site' }).click();
    await expect(page.getByTestId('offsite-blocked')).toContainText('BLOCKED');

    // No backup tools (age, mongodump) in the harness: the panel says BLOCKED and refuses to start, never a fake started backup.
    await page.getByRole('tab', { name: 'Backups', exact: true }).click();
    await expect(page.getByText('Backup tools are missing on the server')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back up now' })).toBeDisabled();
    await expect(page.getByText(/Backup .* started/)).toHaveCount(0);
    await noOverflow(page, 'Backups');

    await openPage(page, 'Update Center');
    await expect(page.getByTestId('signing-key-blocked')).toContainText('BLOCKED');
    await expect(page.getByRole('button', { name: 'Check release address' })).toBeDisabled();
    await noOverflow(page, 'Update Center');
    expect(problems).toEqual([]);
  });

  test('Recovery: checks render and a confirmation needs step-up; Compliance: opt-out add, find, remove; erasure needs the typed phrase', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Recovery Center');
    await expect(page.getByRole('heading', { name: 'Recovery Center', exact: true })).toBeVisible();
    await expect(page.getByTestId('recovery-checks')).toBeVisible();
    await expect(page.getByTestId('check-console.access')).toBeVisible();
    await ageMfa();
    await page.getByTestId('check-console.access').getByRole('button', { name: 'I did this' }).click();
    await page.getByLabel('Note (optional, 300 characters at most)').fill('e2e: console login tested');
    await page.getByRole('button', { name: 'Record confirmation' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(page.getByTestId('check-console.access')).toContainText('confirmed by you');
    await expect(page.getByTestId('runbook-lost_server')).toBeVisible();
    await noOverflow(page, 'Recovery Center');

    await openPage(page, 'Compliance');
    await expect(page.getByRole('heading', { name: 'Compliance', exact: true })).toBeVisible();
    await expect(page.getByText('Technical controls only')).toBeVisible();
    await page.getByRole('tab', { name: 'Opt-out list' }).click();
    const num = `+9198${String(Date.now()).slice(-8)}`;
    await page.getByLabel('Phone number (E.164)').fill('not-a-number');
    await page.getByRole('button', { name: 'Add to opt-out list' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'international form' })).toBeVisible();
    await page.getByLabel('Phone number (E.164)').fill(num);
    await page.getByRole('button', { name: 'Add to opt-out list' }).click();
    await page.getByLabel('Search by number').fill(num);
    await expect(page.getByTestId('optout-table')).toContainText(num);
    page.once('dialog', (d) => void d.accept());
    await ageMfa();
    await page.getByRole('button', { name: `Remove ${num}` }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(page.getByTestId('optouts-empty')).toBeVisible();

    await page.getByRole('tab', { name: 'Data requests' }).click();
    await page.getByLabel('Request type').selectOption('erasure');
    await page.getByLabel('Phone number (E.164)').fill(num);
    await page.getByRole('button', { name: 'Continue' }).click();
    const panel = page.getByRole('form', { name: /^Erase call data/ });
    await expect(panel).toBeVisible();
    await panel.getByLabel('Confirmation phrase').fill('ERASE 0000');
    await expect(panel.getByRole('button', { name: 'Erase', exact: true })).toBeDisabled();
    await noOverflow(page, 'Compliance');
    expect(problems).toEqual([]);
  });

  // ---------------------------------------------------------------- Phase 11 (WhatsApp calling, Bizenly, WAapi). Written, not run before the merge.

  test('WhatsApp calling: honest BLOCKED states without Meta credentials, wizard validation, QR WAapi cannot be chosen, credentials and IP ranges need step-up, SIP page shows the Meta trunk as managed', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    const stamp = String(Date.now());

    // Applications to choose from: an official-number app and a QR-linked WAapi app.
    await openPage(page, 'Applications');
    await page.getByRole('button', { name: 'New application' }).click();
    await page.getByLabel('Name', { exact: true }).fill(`WA calling ${stamp}`);
    await page.getByLabel('Kind').selectOption('meta_whatsapp');
    await page.getByLabel('WhatsApp Business Account (WABA) ID').fill('100200300');
    await page.getByLabel('Phone number ID').fill('400500600');
    await page.getByLabel('Business phone number (E.164)').fill('+919800000011');
    await page.getByLabel('Calling direction').selectOption('inbound');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: `WA calling ${stamp}` })).toBeVisible();
    await expect(page.getByTestId('meta-app-link')).toBeVisible();

    await page.getByRole('button', { name: 'New application' }).click();
    await page.getByLabel('Name', { exact: true }).fill(`WAapi QR ${stamp}`);
    await page.getByLabel('Kind').selectOption('waapi');
    await page.getByLabel('WAapi account ID').fill(`qr-${stamp}`);
    await page.getByLabel('WhatsApp connection').selectOption('qr_session');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: `WAapi QR ${stamp}` })).toBeVisible();
    await page.getByRole('tab', { name: 'WAapi' }).click();
    await expect(page.getByTestId('waapi-qr-notice')).toContainText('cannot place or receive WhatsApp calls');

    // The page: empty list, BLOCKED ranges and TLS, no fake data.
    await openPage(page, 'WhatsApp calling');
    await expect(page.getByRole('heading', { name: 'WhatsApp calling (Meta)', exact: true })).toBeVisible();
    await expect(page.getByTestId('meta-connections-empty')).toBeVisible();
    await page.getByRole('tab', { name: 'Meta IP ranges' }).click();
    await expect(page.getByTestId('meta-ip-blocked')).toContainText('BLOCKED');
    await page.getByRole('tab', { name: 'TLS' }).click();
    await expect(page.getByTestId('meta-tls')).toContainText('BLOCKED');
    await page.getByRole('tab', { name: 'Guide' }).click();
    await expect(page.getByTestId('meta-guide')).toContainText('Meta documentation used');
    await noOverflow(page, 'WhatsApp calling');

    // Wizard: prerequisites, validation messages, QR app disabled.
    await page.getByRole('tab', { name: 'Connections' }).click();
    await page.getByRole('button', { name: 'Connect a number' }).first().click();
    await expect(page.getByTestId('meta-step-prereq')).toContainText('Meta approval');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByTestId('meta-qr-note')).toContainText('QR code');
    await expect(page.getByRole('option', { name: /WAapi QR .*not supported/ })).toBeDisabled();
    await page.getByLabel('Application').selectOption({ label: `WA calling ${stamp} (WhatsApp Business Calling)` });
    await page.getByLabel('WhatsApp Business Account (WABA) ID').fill('12ab');
    await page.getByLabel('Phone number ID').fill('4005');
    await page.getByLabel('Business phone number (E.164)').fill('9800000011');
    await page.getByRole('button', { name: 'Create connection' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'The WABA ID is 5 to 32 digits' })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'international form' })).toBeVisible();
    await page.getByLabel('WhatsApp Business Account (WABA) ID').fill('100200300');
    await page.getByLabel('Phone number ID').fill('400500600');
    await page.getByLabel('Business phone number (E.164)').fill('+919800000011');
    await page.getByLabel('Connection name').fill(`E2E number ${stamp}`);
    await page.getByRole('button', { name: 'Create connection' }).click();

    // Credentials step: nothing is stored without step-up; shape is validated first.
    await expect(page.getByTestId('meta-step-credentials')).toContainText('BLOCKED: not set');
    await page.getByLabel('Access token').fill('short');
    await page.getByRole('button', { name: 'Store credentials' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'access token looks wrong' })).toBeVisible();
    page.once('dialog', (d) => void d.accept());
    await ageMfa();
    await page.getByLabel('Access token').fill('EAAG-test-token-not-real');
    await page.getByLabel('App secret').fill('0123456789abcdef0123456789abcdef');
    await page.getByRole('button', { name: 'Store credentials' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(page.getByTestId('meta-step-credentials')).toContainText('set');
    await expect(page.getByTestId('meta-step-credentials')).not.toContainText('EAAG-test-token-not-real');

    // Verifying against the real Graph API with a fake token must fail visibly, never succeed.
    await page.getByRole('button', { name: '4. Verify with Meta' }).click();
    await page.getByRole('button', { name: 'Run checks with Meta' }).click();
    await expect(page.getByTestId('meta-checks').or(page.getByRole('alert')).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('meta-step-verify')).not.toContainText('Verified with Meta');

    // SIP step is BLOCKED (no hostname, TLS or ranges) and cannot be started.
    await page.getByRole('button', { name: '7. SIP at Meta' }).click();
    await expect(page.getByTestId('meta-sip-blocked')).toContainText('BLOCKED');
    await expect(page.getByRole('button', { name: 'Configure SIP at Meta' })).toBeDisabled();
    await page.getByRole('button', { name: '9. Enable calling' }).click();
    await expect(page.getByTestId('meta-enable-blocked')).toBeVisible();
    await page.getByRole('button', { name: '11. Activate' }).click();
    await expect(page.getByRole('button', { name: 'Activate connection' })).toBeDisabled();

    // IP ranges: a malformed manual list is refused locally; a valid one needs step-up and is then shown as confirmed.
    await page.getByRole('button', { name: 'Close wizard' }).click();
    await page.getByRole('tab', { name: 'Meta IP ranges' }).click();
    await page.getByRole('button', { name: 'Enter a list manually' }).click();
    await page.getByLabel('Networks (IPv4 CIDR, one per line or comma separated)').fill('10.0.0.0/4');
    await page.getByRole('button', { name: 'Confirm manual list' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'prefix length of 8 to 32' })).toBeVisible();
    page.once('dialog', (d) => void d.accept());
    await ageMfa();
    await page.getByLabel('Networks (IPv4 CIDR, one per line or comma separated)').fill('192.0.2.0/24');
    await page.getByRole('button', { name: 'Confirm manual list' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(page.getByTestId('meta-ip-confirmed')).toContainText('confirmed');

    // The connection list and the SIP page: the Meta trunk is listed as managed, not editable.
    await page.getByRole('tab', { name: 'Connections' }).click();
    await expect(page.getByTestId('meta-conn-400500600')).toContainText('Pending');
    await page.getByRole('button', { name: `E2E number ${stamp}` }).click();
    await expect(page.getByTestId('meta-detail')).toBeVisible();
    await expect(page.getByTestId('meta-blockers')).toContainText('BLOCKED');
    await page.getByRole('tab', { name: 'Permissions' }).click();
    await expect(page.getByTestId('meta-permissions-empty')).toBeVisible();
    await page.getByLabel("User's WhatsApp number (E.164)").fill('12345');
    await page.getByRole('button', { name: 'Send permission request' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'international form' })).toBeVisible();
    await page.getByRole('tab', { name: 'Activity' }).click();
    await expect(page.getByTestId('meta-activity-events-empty')).toBeVisible();
    await noOverflow(page, 'WhatsApp connection detail');

    await openPage(page, 'SIP');
    await expect(page.locator('[data-testid^="trunk-managed-wa-"]').first()).toContainText('managed by its connection');
    await expect(page.locator('[data-testid^="trunk-wa-"]').first().getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await noOverflow(page, 'SIP with a Meta trunk');
    expect(problems).toEqual([]);
  });

  test('Bizenly tab: mapping validation, profile, binding tester; WAapi official/QR explanation', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    const stamp = String(Date.now());

    await openPage(page, 'Applications');
    await page.getByRole('button', { name: 'New application' }).click();
    await page.getByLabel('Name', { exact: true }).fill(`Bizenly p11 ${stamp}`);
    await page.getByLabel('Bizenly application ID').fill(`bz-p11-${stamp}`);
    await page.getByLabel('Workstation IDs (comma separated)').fill('ws-a1');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: `Bizenly p11 ${stamp}` })).toBeVisible();
    await page.getByRole('tab', { name: 'Bizenly' }).click();
    await expect(page.getByTestId('bizenly-tab')).toBeVisible();
    await expect(page.getByTestId('bizenly-legacy')).toContainText('ws-a1');

    // Mapping editor: the same workstation twice is refused before any request; a storefront needs a mapped workstation.
    const mapping = page.getByTestId('bizenly-mapping');
    await mapping.getByRole('button', { name: 'Add agency' }).click();
    await mapping.getByLabel('Agency 1 ID').fill('ag-1');
    await mapping.getByLabel('Agency 1 workstation IDs').fill('ws-a1, ws-b1');
    await mapping.getByRole('button', { name: 'Save mapping' }).click();
    await expect(page.getByTestId('mapping-problems')).toContainText('appears more than once');
    await mapping.getByRole('button', { name: 'Move into the agencies list below' }).click();
    await mapping.getByLabel('Agency 1 ID').fill('ag-1');
    await mapping.getByLabel('Agency 1 workstation IDs').fill('ws-b1');
    await mapping.getByLabel('Agency 2 ID').fill('ag-1');
    await mapping.getByRole('button', { name: 'Save mapping' }).click();
    await expect(page.getByTestId('mapping-problems')).toContainText('listed twice');
    await mapping.getByRole('button', { name: 'Remove agency 1' }).click();
    await mapping.getByRole('button', { name: 'Add storefront' }).click();
    await mapping.getByLabel('Storefront 1 hostname').fill('not a host');
    await mapping.getByRole('button', { name: 'Save mapping' }).click();
    await expect(page.getByTestId('mapping-problems')).toContainText('not a valid hostname');
    await mapping.getByLabel('Storefront 1 hostname').fill('shop.example.com');
    await mapping.getByLabel('Storefront 1 workstation').selectOption('ws-a1');
    page.once('dialog', (d) => void d.accept());
    await ageMfa();
    await mapping.getByRole('button', { name: 'Save mapping' }).click();
    await stepUpIfAsked(page, secret, true);
    await expect(mapping.getByText('saved')).toBeVisible();

    // Profile: an invalid limit is refused locally; loosening binding asks for a confirmation.
    const profile = page.getByRole('form', { name: 'Bizenly profile' });
    await profile.getByLabel('Voice accounts per workstation (optional)').fill('0');
    await profile.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'whole number from 1 to 10000' })).toBeVisible();

    // Binding tester: an unmapped workstation is reported with its code; a mapped one is accepted. No token is issued.
    const tester = page.getByRole('form', { name: 'Binding test' });
    await tester.getByLabel('Workstation ID').fill('ws-unknown');
    await tester.getByRole('button', { name: 'Test binding' }).click();
    await expect(page.getByTestId('binding-error-code')).toHaveText('workstation_not_mapped');
    await tester.getByLabel('Workstation ID').fill('ws-a1');
    await tester.getByRole('button', { name: 'Test binding' }).click();
    // The workstation is mapped but no tenant exists for it yet (create it first): the tester says so instead of accepting.
    await expect(page.getByTestId('binding-result')).toContainText('tenant_not_mapped');
    await noOverflow(page, 'Bizenly tab');
    expect(problems).toEqual([]);
  });

  // ---------------------------------------------------------------- Phase 15 (setup wizard, server, SSH, security, configuration, diagnostics, documentation)

  test('Setup wizard: 14 steps with honest statuses, defer and resume an optional step, readiness report without secrets', async ({ page }) => {
    test.skip(!DISPOSABLE, 'changes a wizard step; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'Setup Center');
    await expect(page.getByTestId('wizard')).toBeVisible();
    await expect(page.locator('[data-testid^="step-"]')).toHaveCount(14);
    await expect(page.getByTestId('wizard-progress')).toContainText('of 14 steps ready');
    // The management VPN module exists now (Phase 5): with nothing configured the step says so, never green and never an error.
    await expect(page.getByTestId('step-management_vpn')).toContainText('Not configured');
    await expect(page.getByTestId('step-production_gate')).not.toContainText('Ready');
    await noOverflow(page, 'Setup wizard');

    const step = page.getByTestId('step-mobile');
    await step.getByRole('button', { name: /Mobile calling/ }).click();
    await step.getByRole('button', { name: 'Defer this step' }).click();
    await expect(step.getByRole('button', { name: 'Defer', exact: true })).toBeDisabled(); // a reason is required
    await step.getByLabel(/Why are you deferring/).fill('e2e: no mobile app yet');
    await step.getByRole('button', { name: 'Defer', exact: true }).click();
    await expect(step).toContainText('Deferred');
    await step.getByRole('button', { name: 'Resume' }).click();
    await expect(step.getByRole('button', { name: 'Defer this step' })).toBeVisible();

    await page.getByRole('tab', { name: 'Readiness report' }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Markdown' }).click()]);
    expect(download.suggestedFilename()).toMatch(/^betazen-readiness-.*\.md$/);
    const path = await download.path();
    const text = path ? (await import('node:fs')).readFileSync(path, 'utf8') : '';
    expect(text).toContain('Server readiness');
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(PASSWORD);
    expect(problems).toEqual([]);
  });

  test('Server and SSH pages: states without a privileged snapshot, uninstall plan, key validation, typed phrase before hardening', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Server');
    await expect(page.getByRole('heading', { name: 'Server', exact: true })).toBeVisible();
    await expect(page.getByTestId('server-overview')).toBeVisible();
    await expect(page.getByTestId('disks')).toBeVisible();
    await page.getByRole('tab', { name: 'Listening ports' }).click();
    await expect(page.getByTestId('ports-table').or(page.getByTestId('ports-table-empty'))).toBeVisible();
    await page.getByRole('tab', { name: 'Services' }).click();
    await expect(page.getByTestId('services-table')).toBeVisible();
    await page.getByRole('tab', { name: 'Uninstall' }).click();
    await expect(page.getByTestId('uninstall')).toContainText('install.sh --uninstall');
    await expect(page.getByTestId('uninstall')).toContainText('VPS SSH (root)');
    await noOverflow(page, 'Server');

    await openPage(page, 'SSH & root');
    await expect(page.getByRole('heading', { name: 'SSH & root', exact: true })).toBeVisible();
    await expect(page.getByTestId('ssh')).toBeVisible();
    await page.getByLabel('Public key').fill('this is not a key');
    await page.getByRole('button', { name: 'Add key' }).click();
    await expect(page.getByTestId('ssh-key-error')).toContainText('Not a supported public key');
    await page.getByLabel('Public key').fill('-----BEGIN OPENSSH PRIVATE KEY-----');
    await page.getByRole('button', { name: 'Add key' }).click();
    await expect(page.getByTestId('ssh-key-error')).toContainText('PRIVATE key');
    await page.getByRole('tab', { name: 'Hardening' }).click();
    await expect(page.getByTestId('ssh-hardening')).toBeVisible();
    // Nothing can be applied before a login was verified and the console recovery was acknowledged.
    await expect(page.getByRole('button', { name: 'Apply hardening…' })).toBeDisabled();
    await noOverflow(page, 'SSH & root');
    expect(problems.filter((p) => !/^HTTP 503 /.test(p))).toEqual([]);
  });

  test('Security: email OTP, security keys and alert mails show BLOCKED without their external input', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'Security');
    await expect(page.getByTestId('email-otp-card')).toBeVisible();
    await expect(page.getByTestId('email-otp-blocked')).toContainText('BLOCKED');
    await expect(page.getByTestId('security-keys-card')).toBeVisible();
    // The test origin is an IP or localhost, never the production admin hostname.
    await expect(page.getByTestId('webauthn-blocked')).toContainText('BLOCKED');
    await expect(page.getByTestId('webauthn-empty')).toBeVisible();
    await expect(page.getByTestId('alerts-smtp-blocked')).toContainText('BLOCKED');
    await expect(page.getByTestId('security-alert-history').or(page.getByTestId('security-alert-history-empty'))).toBeVisible();
    await noOverflow(page, 'Security');
    expect(problems).toEqual([]);
  });

  test('Configuration Center: Validate shows the impact, secret operations need the typed phrase (written, not run)', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'Configuration Center');
    await expect(page.getByTestId('config-sets-table')).toBeVisible();
    // the Phase 5 sets are listed
    await page.getByPlaceholder('Search sets').fill('WireGuard');
    await expect(page.getByRole('button', { name: /^Open WireGuard VPN/ })).toBeVisible();
    await page.getByPlaceholder('Search sets').fill('');
    // Validate on a set shows affected services and the call count
    // Only the generated Asterisk set can be validated here; the Phase 5 sets are managed by their own pages.
    await page.getByRole('button', { name: /^Open Asterisk generated configuration/ }).click();
    await page.getByRole('button', { name: 'Validate' }).click();
    await expect(page.getByTestId('validate-impact')).toContainText('Services affected');
    await expect(page.getByTestId('validate-impact')).toContainText('Calls in progress');
    await page.getByRole('button', { name: 'Back to sets' }).click();
    // every file has an export button; secret files export a hash only
    await page.getByRole('button', { name: /^Open Firewall and admin access/ }).click();
    await expect(page.getByRole('button', { name: 'Validate' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Download ufw\.user_rules$/ })).toBeVisible();
    await page.getByRole('button', { name: 'Back to sets' }).click();
    // secrets tab: nothing is sent until the phrase is typed
    await page.getByRole('tab', { name: 'Secrets and keys' }).click();
    await expect(page.getByTestId('config-secrets')).toBeVisible();
    await expect(page.getByTestId('vault-status')).toContainText('Current key version');
    await page.getByRole('button', { name: 'Rotate ARI' }).click();
    const confirm = page.getByTestId('rotate-confirm');
    await expect(confirm.getByRole('button', { name: 'Rotate', exact: true })).toBeDisabled();
    await confirm.getByLabel('Confirmation phrase').fill('rotate ari');
    await expect(confirm.getByRole('button', { name: 'Rotate', exact: true })).toBeDisabled();
    await confirm.getByLabel('Confirmation phrase').fill('ROTATE ARI');
    await expect(confirm.getByRole('button', { name: 'Rotate', exact: true })).toBeEnabled();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('rotate-confirm')).toHaveCount(0);
    await noOverflow(page, 'Configuration Center secrets');
    expect(problems).toEqual([]);
  });

  test('Configuration Center: sets, files with drift states, drift tab; Diagnostics: a run shows results by category', async ({ page }) => {
    test.skip(!DISPOSABLE, 'starts a diagnostics run; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Configuration Center');
    await expect(page.getByTestId('config-sets-table')).toBeVisible();
    await page.getByRole('button', { name: /^Open / }).first().click();
    await expect(page.getByTestId('config-set')).toBeVisible();
    await expect(page.getByTestId('config-files')).toBeVisible();
    if (await page.getByTestId('config-revisions').isVisible()) {
      await page.getByTestId('config-revisions').getByRole('button', { name: 'Diff' }).first().click();
      await expect(page.getByTestId('diff').or(page.getByTestId('diff-empty'))).toBeVisible();
    }
    await page.getByRole('button', { name: 'Back to sets' }).click();
    await page.getByRole('tab', { name: 'Drift' }).click();
    await expect(page.getByTestId('config-drift')).toBeVisible();
    await expect(page.getByTestId('drift-never').or(page.getByTestId('drift-counts')).first()).toBeVisible();
    await noOverflow(page, 'Configuration Center');

    await openPage(page, 'Diagnostics');
    await expect(page.getByTestId('diag-empty')).toBeVisible();
    await page.getByRole('button', { name: 'Run all' }).click();
    await expect(page.getByTestId('diag-run')).toBeVisible();
    await expect(page.getByTestId('diag-cat-network')).toBeVisible({ timeout: 100_000 });
    await expect(page.getByTestId('diag-summary')).toContainText('pass');
    await expect(page.getByTestId('diag-history')).toBeVisible();
    await noOverflow(page, 'Diagnostics');
    expect(problems.filter((p) => !/^HTTP 503 /.test(p))).toEqual([]);
  });

  test('Documentation Center: search finds a runbook, code blocks render, raw HTML stays text; supervision settings are off by default', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Documentation');
    await expect(page.getByTestId('docs-list')).toBeVisible();
    await page.getByTestId('docs-search').fill('hardening');
    await expect(page.getByTestId('docs-results')).toContainText('SSH keys and hardening');
    await page.getByTestId('docs-results').getByRole('link', { name: 'SSH keys and hardening' }).click();
    await expect(page.getByTestId('doc-body').getByRole('heading', { name: 'SSH keys and hardening', level: 1 })).toBeVisible();
    // This runbook has inline code only; fenced code blocks are checked on the Installation guide below.
    await expect(page.getByTestId('doc-body').locator('code').first()).toBeVisible();
    await page.getByTestId('docs-search').fill('zzzqqq-no-such-term');
    await expect(page.getByTestId('docs-no-results')).toBeVisible();
    await page.getByTestId('docs-search').fill('');
    await page.goto('/#/docs/INSTALLATION');
    await expect(page.getByTestId('doc-body').locator('pre').first()).toBeVisible();

    // Deep link, and a document that contains HTML-looking text.
    await page.goto('/#/docs/runbooks/README');
    await expect(page.getByTestId('doc-body')).toContainText('<script>alert(1)</script>');
    await expect(page.locator('[data-testid="doc-body"] script')).toHaveCount(0);
    await page.goto('/#/docs/no/such/doc');
    await expect(page.getByTestId('doc-missing')).toBeVisible();
    await noOverflow(page, 'Documentation');

    // Call supervision is off until the owner acknowledges the notice (no supervisor controls without a live call).
    await openPage(page, 'Calls');
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByTestId('supervision-policy')).toBeVisible();
    await expect(page.getByLabel('Allow call supervision')).not.toBeChecked();
    await expect(page.getByTestId('supervisor-controls')).toHaveCount(0);
    await noOverflow(page, 'Calls settings');
    expect(problems).toEqual([]);
  });

  // ---------------------------------------------------------------- Phase 5 (network, VPN, firewall, hardware, downloads)

  test('Network & VPN, Planner and Firewall: honest empty states, client-side validation, server-side guards', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Network & VPN');
    await expect(page.getByRole('heading', { name: 'Network & VPN', exact: true })).toBeVisible();
    // Without the privileged agent in the harness: either a snapshot or the explicit "no discovery" state, never invented values.
    await expect(page.getByTestId('addresses')).toBeVisible();
    await expect(page.getByTestId('addresses').getByRole('button', { name: 'Discover now' })).toBeVisible();
    await expect(page.getByTestId('admin-access')).toContainText('Current mode');
    await expect(page.getByTestId('net-tools')).toBeVisible();
    await page.getByTestId('net-tools').getByRole('button', { name: 'Route lookup' }).click();
    await expect(page.getByTestId('net-tools')).toContainText('Enter an IPv4 address');
    await noOverflow(page, 'Network & VPN');

    await openPage(page, 'Network Planner');
    await expect(page.getByRole('heading', { name: 'Network Planner', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Add range' }).click();
    await page.getByLabel('Name').fill('Office LAN e2e');
    await page.getByLabel('Purpose').selectOption('office_lan');
    await page.getByLabel('Network (CIDR)').fill('192.168.88.5/24');
    await expect(page.getByTestId('calc')).toContainText('192.168.88.0');
    await page.getByRole('button', { name: 'Declare range' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Host bits' })).toBeVisible();
    await page.getByLabel('Network (CIDR)').fill('192.168.88.0/24');
    await page.getByRole('button', { name: 'Declare range' }).click();
    await expect(page.getByRole('tab', { name: 'Ranges' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('allocations')).toContainText('192.168.88.0/24');
    // The same range again overlaps: the server refuses it with its findings.
    await page.getByRole('tab', { name: 'Add range' }).click();
    await page.getByLabel('Name').fill('Duplicate');
    await page.getByLabel('Purpose').selectOption('office_lan');
    await page.getByLabel('Network (CIDR)').fill('192.168.88.0/25');
    await page.getByRole('button', { name: 'Declare range' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /overlap/i })).toBeVisible();
    await noOverflow(page, 'Network Planner');

    await openPage(page, 'Firewall');
    await expect(page.getByRole('heading', { name: 'Firewall', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: /^Your rules/ }).click();
    await page.getByLabel('Action').selectOption('deny');
    await page.getByLabel('Port or range').fill('22');
    await page.getByRole('button', { name: 'Add rule' }).click();
    await expect(page.getByTestId('rule-error')).toContainText('needs a source');
    await page.getByLabel('From', { exact: true }).fill('203.0.113.0/24');
    await page.getByRole('button', { name: 'Add rule' }).click();
    // The SSH-port deny guard needs the discovered SSH ports and runs at preview time; adding only saves the rule.
    await expect(page.getByTestId('rule-error')).toHaveCount(0);
    await expect(page.getByRole('cell', { name: '203.0.113.0/24', exact: true })).toBeVisible();
    await page.getByLabel('Action').selectOption('allow');
    await page.getByLabel('Port or range').fill('27017');
    await page.getByLabel('From', { exact: true }).fill('');
    await page.getByRole('button', { name: 'Add rule' }).click();
    await expect(page.getByTestId('rule-error')).toContainText('never opened');
    await noOverflow(page, 'Firewall');
    expect(problems.filter((p) => !/status of (409|422|503)/.test(p) && !/^HTTP (503|409|422) /.test(p))).toEqual([]);
  });

  test('Hardware, MikroTik, VPN and Downloads: carrier fields start empty and marked, files show where they run, step-up guards secrets', async ({ page }) => {
    test.skip(!DISPOSABLE, 'creates data; run against the local harness or a throw-away server instance');
    test.skip(REMOTE && !process.env.E2E_AGE_MFA_CMD, 'needs a way to age the session past the step-up window');
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);

    await openPage(page, 'Hardware Connection Center');
    await expect(page.getByRole('heading', { name: 'Hardware Connection Center', exact: true })).toBeVisible();
    await expect(page.getByTestId('no-devices')).toBeVisible();
    await page.getByLabel('Model').selectOption({ index: 0 });
    await page.getByLabel('Your label for it').fill('CRS326-e2e');
    await page.getByLabel('Operating system').selectOption('routeros');
    await page.getByLabel('RouterOS version').fill('7.15.2');
    await page.getByRole('button', { name: 'Add device' }).click();
    await expect(page.getByTestId('devices')).toContainText('CRS326-e2e');
    await page.getByRole('tab', { name: 'Diagram' }).click();
    await expect(page.getByTestId('wiring')).toBeVisible();
    await page.getByRole('tab', { name: 'Labels' }).click();
    await expect(page.getByTestId('no-labels')).toBeVisible();
    await page.getByRole('tab', { name: 'Operator handoffs' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Jio e2e');
    await page.getByRole('button', { name: 'Add handoff' }).click();
    await page.getByRole('button', { name: 'Open wizard' }).click();
    // Nothing is prefilled from the operator, and every carrier value is marked as supplied by the carrier.
    const form = page.getByTestId('carrier-form');
    await expect(form.getByTestId('cf-customerIp').getByRole('textbox')).toHaveValue('');
    await expect(form.getByTestId('cf-customerIp')).toContainText('From the carrier');
    await expect(form.getByTestId('cf-gateway').getByRole('textbox')).toHaveValue('');
    await expect(page.getByTestId('readiness')).toContainText(/missing|awaiting|not configured/i);
    await noOverflow(page, 'Hardware Connection Center');

    await openPage(page, 'MikroTik Manager');
    await expect(page.getByRole('heading', { name: 'MikroTik Manager', exact: true })).toBeVisible();
    await page.getByTestId('mt-CRS326-e2e').getByRole('button', { name: 'Open' }).click();
    await page.getByRole('button', { name: 'Generate files' }).click();
    await expect(page.getByTestId('generated')).toContainText('/import file-name=');
    await expect(page.getByTestId('generated').getByTestId('runs-on').first()).toContainText('MikroTik Terminal');
    await expect(page.getByTestId('api-blocked')).toContainText('BLOCKED');
    // Default generation reports skipped files instead of failing; a switch without a management VLAN is warned about before stage 2.
    await expect(page.getByTestId('no-mgmt-warning')).toContainText('no management VLAN');
    await page.getByRole('checkbox', { name: /Enable VLAN filtering/ }).check();
    await expect(page.getByTestId('stage2-ack')).toBeVisible();
    await page.getByRole('button', { name: 'Generate files' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'lock-out risk' })).toBeVisible();
    await page.getByTestId('stage2-ack').getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Generate files' }).click();
    await expect(page.getByTestId('gen-warning')).toContainText('no management VLAN');
    // Verify by paste offers the commands to run and sends the API kinds (value), never the command text.
    const kindSel = page.getByLabel('Which command');
    await expect(kindSel.locator('option[value="bridges"]')).toHaveText('/interface/bridge/print terse');
    await expect(kindSel.locator('option[value="bridge_vlans"]')).toHaveText('/interface/bridge/vlan/print terse');
    await expect(kindSel.locator('option[value="bridge_ports"]')).toHaveText('/interface/bridge/port/print terse');
    await expect(kindSel.locator('option', { hasText: '/interface/print terse' })).toHaveCount(0);
    await kindSel.selectOption('bridge_vlans');
    await page.getByLabel('Pasted device output').fill(' 0 bridge=bridge vlan-ids=10 tagged=bridge untagged=ether2');
    const verifyReq = page.waitForRequest((r) => r.url().includes('/verify') && r.method() === 'POST');
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
    expect(JSON.parse((await verifyReq).postData() ?? '{}')).toMatchObject({ source: 'paste', pastes: [{ kind: 'bridge_vlans' }] });
    await noOverflow(page, 'MikroTik Manager');

    // Management VLAN and address of the switch: validated in the panel, saved, and the warning goes away.
    await openPage(page, 'Hardware Connection Center');
    await page.getByRole('tab', { name: 'Ports' }).click();
    await page.getByLabel('Device', { exact: true }).selectOption({ label: 'CRS326-e2e' });
    await expect(page.getByTestId('mgmt-missing')).toBeVisible();
    await page.getByLabel('Management VLAN').fill('10');
    await page.getByLabel('Management address').fill('192.168.10.2');
    await page.getByRole('button', { name: 'Save management settings' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'IPv4 with prefix' })).toBeVisible();
    await page.getByLabel('Management address').fill('192.168.10.2/24');
    await page.getByRole('button', { name: 'Save management settings' }).click();
    await expect(page.getByTestId('mgmt-editor')).toContainText('Management settings saved');
    await openPage(page, 'MikroTik Manager');
    await page.getByTestId('mt-CRS326-e2e').getByRole('button', { name: 'Open' }).click();
    await expect(page.getByTestId('no-mgmt-warning')).toHaveCount(0);

    await openPage(page, 'VPN Manager');
    await expect(page.getByRole('heading', { name: 'VPN Manager', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Add peer' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Laptop e2e');
    await page.getByLabel('Peer public key').fill('not-a-key');
    await page.getByRole('button', { name: 'Add peer' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'public key' })).toBeVisible();
    await noOverflow(page, 'VPN Manager');

    await openPage(page, 'Downloads Center');
    await expect(page.getByRole('heading', { name: 'Downloads Center', exact: true })).toBeVisible();
    await expect(page.getByTestId('artifact-list')).toBeVisible();
    // The generated RouterOS file is listed with its checksum and the place where it runs.
    await expect(page.getByTestId('artifacts')).toContainText('sha256');
    await expect(page.getByTestId('artifacts').getByTestId('runs-on').first()).toBeVisible();
    await page.getByLabel('Interface name').fill('eth0');
    await page.getByLabel('Additional addresses (CIDR)').fill('not-an-address');
    await page.getByRole('button', { name: 'Generate file' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'prefix' })).toBeVisible();
    await noOverflow(page, 'Downloads Center');
    expect(problems.filter((p) => !/status of (409|422|503)/.test(p) && !/^HTTP (503|409|422) /.test(p))).toEqual([]);
  });

  test('every page loads without an error, also straight from its address', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    for (const name of ['Overview', 'Setup Center', 'Server', 'SSH & root', 'Configuration Center', 'Diagnostics', 'Domains & SSL', 'Network & VPN', 'Network Planner', 'VPN Manager', 'Firewall', 'Hardware Connection Center', 'MikroTik Manager', 'Downloads Center', 'SIP', 'SIP security', 'Calls', 'IVR', 'AI providers', 'AI agents', 'Translation', 'AI sessions & usage', 'Monitoring', 'Alerts', 'Billing', 'Backups', 'Update Center', 'Recovery Center', 'Compliance', 'Applications', 'WebRTC & Devices', 'WhatsApp calling', 'API reference', 'Integration guides', 'Documentation', 'Jobs', 'Sessions', 'Audit log', 'Security']) {
      await openPage(page, name);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.reload();
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('[role="alert"].bg-rose-50'), `error banner on ${name}`).toHaveCount(0);
      // No page may scroll sideways (phones): wide content must scroll inside its own container.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow on ${name}`).toBeLessThanOrEqual(1);
    }
    expect(problems).toEqual([]);
  });

  // ---------------------------------------------------------------- Phase 13 (security hardening guide)

  test('Security and testing guide: what the owner must do, the direct-mode warning, and every guide fits the screen', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await signIn(page, secret);
    await openPage(page, 'Integration guides');
    await page.getByRole('button', { name: 'Security and testing' }).click();
    const guide = page.getByTestId('guide-security');
    await expect(guide).toBeVisible();
    await expect(guide.getByRole('heading', { name: 'What only you can do' })).toBeVisible();
    await expect(guide.getByText('Approve an AI disclosure text.')).toBeVisible();
    await expect(guide.getByText('Set spend caps.')).toBeVisible();
    await expect(guide.getByText('direct dialplan mode')).toBeVisible();
    await expect(guide.getByText('scripts/security/npm-audit.sh')).toBeVisible();
    // Troubleshooting entries open and close without leaving the page.
    await guide.getByText('WebRTC phone says the secure WebSocket refused the connection').click();
    await expect(guide.getByText('Ten wrong tickets from one address lock that address out for 15 minutes.')).toBeVisible();
    await expect(page.locator('[role="alert"].bg-rose-50')).toHaveCount(0);
    await noOverflow(page, 'the security guide');

    // Every guide of the list renders without an error banner and without sideways scrolling (phones included).
    const nav = page.getByRole('navigation', { name: 'Guides' });
    const names = (await nav.getByRole('button').allInnerTexts()).map((s) => s.trim()).filter(Boolean);
    expect(names).toContain('Security and testing');
    for (const name of names) {
      await nav.getByRole('button', { name, exact: true }).click();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('[role="alert"].bg-rose-50'), `error banner in guide ${name}`).toHaveCount(0);
      await noOverflow(page, `guide ${name}`);
    }
    expect(problems).toEqual([]);
  });

  test('signing out another session ends it; a revoked session returns to sign-in', async ({ browser }) => {
    const a = await browser.newContext({ ignoreHTTPSErrors: REMOTE });
    const b = await browser.newContext({ ignoreHTTPSErrors: REMOTE });
    const pa = await a.newPage();
    const pb = await b.newPage();
    const problemsA = watchConsole(pa);
    const problemsB = watchConsole(pb);
    await pa.goto('/');
    await signIn(pa, secret);
    await pb.goto('/');
    await signIn(pb, secret);

    await openPage(pa, 'Sessions');
    pa.once('dialog', (d) => void d.accept()); // confirmation
    await pa.getByRole('button', { name: 'Sign out all other sessions' }).click();
    await expect(pa.getByText(/other sessions? signed out/)).toBeVisible();

    await openPage(pb, 'Setup Center');
    await expect(pb.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(pb.getByText('Your session ended. Please sign in again.')).toBeVisible();
    await a.close();
    await b.close();
    expect([...problemsA, ...problemsB]).toEqual([]);
  });
});
