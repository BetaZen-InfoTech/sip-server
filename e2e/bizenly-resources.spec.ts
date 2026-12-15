import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

/**
 * Bizenly integration panel: Agencies, Workstations (provision, edit, suspend, reactivate), Channel Allocations, Usage and Billing, Operations.
 *
 * Runs in the repository harness like admin-panel.spec.ts (npx playwright test -c e2e --project=chromium): the local
 * harness (e2e/local-server.cjs) is started by Playwright. The file is self-contained: it resets the owner through the
 * harness console port, enrolls a fresh owner through the UI (token from the console port), keeps that one signed-in
 * session for all tests of the file, and creates its own Bizenly application. Against a remote target (E2E_BASE_URL)
 * it enrolls when the controller is not set up yet (E2E_TOKEN_CMD), otherwise it signs in with E2E_EMAIL, E2E_PASSWORD
 * and E2E_TOTP_SECRET and skips when they are missing.
 */
const REMOTE = !!process.env.E2E_BASE_URL;
const CONSOLE = `http://127.0.0.1:${process.env.E2E_CONSOLE_PORT ?? 4199}`;
const EMAIL = process.env.E2E_EMAIL ?? 'owner.e2e@betazeninfotech.com';
const PASSWORD = process.env.E2E_PASSWORD ?? `E2e-${Date.now()}-Long-Passphrase!`;
let secret = process.env.E2E_TOTP_SECRET ?? '';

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
function totp(key: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(key)).update(msg).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
let lastStep = 0;
/** A code for a 30 s step that has not been used yet (the server rejects replays). */
async function freshTotp(): Promise<string> {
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

/** Enrolls the owner through the UI; leaves the page signed in on the Overview. */
async function enroll(page: Page) {
  await page.getByLabel('Enrollment token').fill(await consoleToken('enrollment'));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Create the owner account' })).toBeVisible();
  await page.getByText("Can't scan? Enter the key manually").click();
  secret = ((await page.getByTestId('totp-secret').textContent()) ?? '').replace(/\s/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await page.getByLabel('Owner email').fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByLabel('6-digit code from the authenticator app').fill(await freshTotp());
  await page.getByRole('button', { name: 'Create owner account' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  await page.getByLabel('I stored these codes somewhere safe and offline.').check();
  await page.getByRole('button', { name: 'Continue to the dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

async function signIn(page: Page) {
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: "Verify it's you" })).toBeVisible();
  await page.getByLabel('Console code').fill(await consoleToken('console_login'));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByLabel('Authenticator app code').fill(await freshTotp());
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}

/** Completes the "Confirm it's you" dialog when it appears (the MFA of a fresh session is still recent, so it is usually absent). */
async function stepUpIfAsked(page: Page) {
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: "Confirm it's you" }) });
  if (!(await dialog.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false))) return;
  await dialog.getByLabel('Console code').fill(await consoleToken('console_login'));
  await dialog.getByRole('button', { name: 'Verify' }).click();
  await dialog.getByLabel('Authenticator app code').fill(await freshTotp());
  await dialog.getByRole('button', { name: 'Verify' }).click();
  await expect(dialog).toBeHidden();
}

/** One signed-in owner session for the whole file (a sign-in costs a fresh 30 s TOTP step each time). Server errors and page errors fail the test that caused them. */
let context: BrowserContext;
let page: Page;
const problems: string[] = [];

/** Opens a section from the Bizenly navigation: the side list on wide screens, the "Section" select on phones. */
async function openSection(key: string) {
  const link = page.getByTestId(`bizenly-nav-${key}`);
  if (await link.isVisible()) await link.click();
  else await page.getByTestId('bizenly-section-select').selectOption(key);
}

async function startSession(browser: Browser, baseURL: string | undefined) {
  context = await browser.newContext({ baseURL, ignoreHTTPSErrors: REMOTE });
  page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
    if (process.env.E2E_LOG_HTTP && r.status() >= 400) void r.text().then((t) => console.log(`HTTP ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname} ${t.slice(0, 300)}`), () => undefined);
  });
  if (!REMOTE) await fetch(`${CONSOLE}/owner/reset`, { method: 'POST' }); // a clean owner: the secret of an earlier spec file is unknown here
  await page.goto('/');
  const setup = page.getByRole('heading', { name: 'Set up this controller' });
  const login = page.getByRole('heading', { name: 'Sign in' });
  await expect(setup.or(login)).toBeVisible();
  if (await setup.isVisible()) await enroll(page);
  else if (secret) await signIn(page);
  else test.skip(true, 'the owner is already enrolled on this target: set E2E_EMAIL, E2E_PASSWORD and E2E_TOTP_SECRET');
}

/** Creates the Bizenly application of this file through the panel (Applications > New application). */
/** Id of the application this file created: every section is opened with it, because a bare section name selects the first Bizenly application, which may belong to another spec file. */
let appId = '';
const bz = (path: string) => `/#/integrations/bizenly/${appId}/${path}`;

async function createBizenlyApp(name: string, bizenlyId: string, workstations: string) {
  await page.goto('/#/applications');
  await page.getByRole('button', { name: 'New application' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Bizenly application ID').fill(bizenlyId);
  await page.getByLabel('Workstation IDs (comma separated)').fill(workstations);
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/admin/v1/applications');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  appId = ((await res.json()) as { id: string }).id;
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test.describe.serial('bizenly resources: agencies, workstations, channels, usage, operations', () => {

  test.beforeAll(async ({ browser, baseURL }) => {
    await startSession(browser, baseURL);
  });
  test.afterAll(async () => {
    await context?.close();
  });
  test.afterEach(async ({}, testInfo) => {
    // The tests use one shared page, so Playwright's own failure screenshot would show an unused page.
    if (testInfo.status !== testInfo.expectedStatus && page) await testInfo.attach('shared-page', { path: await page.screenshot({ fullPage: true, path: testInfo.outputPath('shared-page.png') }).then(() => testInfo.outputPath('shared-page.png')), contentType: 'image/png' });
    if (testInfo.status !== testInfo.expectedStatus && page) console.log('alerts on the page:', JSON.stringify(await page.getByRole('alert').allTextContents().catch(() => [])));
    expect(problems.splice(0)).toEqual([]);
  });
  const stamp = Date.now();
  const WS = `ws-res-${stamp}`;
  const WS2 = `ws-res2-${stamp}`;

  test('create a Bizenly application with a mapped workstation', async () => {
    await createBizenlyApp(`Bizenly resources ${stamp}`, `bz-res-${stamp}`, `${WS}, ${WS2}`);
  });

  test('every section opens and shows its main table or empty state', async () => {
    await page.goto(bz('agencies'));
    await expect(page.getByTestId('bizenly-agencies')).toBeVisible();
    await expect(page.getByTestId('bizenly-agencies-table').or(page.getByTestId('agencies-empty'))).toBeVisible();
    await openSection('workstations');
    await expect(page.getByTestId('bizenly-workstations')).toBeVisible();
    await expect(page.getByTestId('workstation-provision')).toBeVisible();
    await openSection('channels');
    await expect(page.getByTestId('bizenly-channels')).toBeVisible();
    await expect(page.getByTestId('channels-trunk-capacity')).toBeVisible();
    await openSection('usage');
    await expect(page.getByTestId('bizenly-usage')).toBeVisible();
    await openSection('operations');
    await expect(page.getByTestId('bizenly-operations')).toBeVisible();
    await expect(page.getByTestId('bizenly-operations-table').or(page.getByTestId('operations-empty'))).toBeVisible();
  });

  test('provision, suspend and reactivate a workstation', async () => {
    await page.goto(bz('workstations'));
    await page.getByTestId('workstation-provision').click();
    // Validation first: an empty id is refused in the browser.
    await page.getByTestId('provision-submit').click();
    await expect(page.getByTestId('provision-validation')).toBeVisible();
    await page.getByTestId('provision-workstation-id').fill(WS);
    await page.getByLabel('Display name').first().fill('Resources e2e');
    await page.getByTestId('provision-submit').click();
    await stepUpIfAsked(page);
    await expect(page.getByTestId('workstations-notice')).toBeVisible();
    await page.getByTestId('workstations-search').fill(WS);
    await expect(page.getByTestId('bizenly-workstations-table')).toContainText(WS);

    await page.getByTestId(`workstation-open-${WS}`).click();
    await expect(page.getByTestId('bizenly-workstation-detail')).toBeVisible();
    await expect(page.getByTestId('workstation-resources')).toBeVisible();

    await page.getByTestId('workstation-suspend').click();
    await page.getByTestId('workstation-suspend-confirm').getByRole('button', { name: 'Suspend workstation' }).click();
    await expect(page.getByTestId('workstation-flash')).toContainText('suspended');
    await page.getByTestId('workstation-reactivate').click();
    await page.getByTestId('workstation-reactivate-confirm').getByRole('button', { name: 'Reactivate workstation' }).click();
    await stepUpIfAsked(page);
    await expect(page.getByTestId('workstation-flash')).toContainText('reactivated');

  });

  test('channel allocation: capacity validation, then a saved allocation and release', async () => {
    await page.goto(bz('channels'));
    await page.getByTestId('channel-add').click();
    await page.getByTestId('channel-add-select').selectOption(WS);
    await page.getByTestId('channel-channels').fill('99999999');
    await expect(page.getByTestId('channel-validation')).toBeVisible();
    await page.getByTestId('channel-channels').fill('0');
    await page.getByTestId('channel-save').click();
    await expect(page.getByTestId('channels-flash')).toContainText('saved');
    await expect(page.getByTestId('bizenly-channels-table')).toContainText(WS);
    await page.getByTestId(`channel-release-${WS}`).click();
    await page.getByTestId('channel-release-confirm').getByRole('button', { name: 'Release channels' }).click();
    await expect(page.getByTestId('channels-flash')).toContainText('released');
  });

  test('usage is read from the server and validated; decommission shows operation progress', async () => {
    await page.goto(bz('usage'));
    // A start date after the end date is stopped by the date inputs' own min/max; a range over 400 days reaches the panel's check.
    await page.getByTestId('usage-from').fill('2020-01-01');
    await page.getByTestId('usage-to').fill(new Date().toISOString().slice(0, 10));
    await page.getByTestId('usage-show').click();
    await expect(page.getByTestId('usage-validation')).toBeVisible();
    await page.getByTestId('usage-from').fill(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
    await page.getByTestId('usage-to').fill(new Date().toISOString().slice(0, 10));
    await page.getByTestId('usage-show').click();
    await expect(page.getByTestId('usage-shown')).toBeVisible();
    await expect(page.getByTestId('usage-billing')).toBeVisible();

    await page.goto(bz(`workstations/${WS}`));
    await page.getByTestId('workstation-decommission').click();
    const confirm = page.getByTestId('workstation-decommission-confirm');
    await expect(confirm.getByRole('button', { name: 'Decommission permanently' })).toBeDisabled();
    await confirm.getByLabel('Confirmation phrase').fill(WS);
    await confirm.getByRole('button', { name: 'Decommission permanently' }).click();
    await stepUpIfAsked(page);
    await expect(page.getByTestId('workstation-operation')).toBeVisible();
    await page.goto(bz('operations'));
    await expect(page.getByTestId('bizenly-operations-table')).toContainText('workstation decommission');
  });

  // Last on purpose: the panel's edit form always sends agencyName, which the API refuses (422) for a workstation without an agency.
  test('edit a workstation that has no agency', async () => {
    const ws2 = WS2;
    await page.goto(bz('workstations'));
    await page.getByTestId('workstation-provision').click();
    await page.getByTestId('provision-workstation-id').fill(ws2);
    await page.getByTestId('provision-submit').click();
    await stepUpIfAsked(page);
    await expect(page.getByTestId('workstations-notice')).toBeVisible();
    await page.goto(bz(`workstations/${ws2}`));
    await expect(page.getByTestId('bizenly-workstation-detail')).toBeVisible();
    await page.getByTestId('workstation-edit').click();
    await page.getByTestId('workstation-edit-form').getByLabel('Display name').fill('Resources e2e renamed');
    await page.getByTestId('workstation-edit-save').click();
    await expect(page.getByTestId('workstation-flash')).toContainText('saved');
    await expect(page.getByRole('heading', { name: 'Resources e2e renamed' })).toBeVisible();
  });
});
