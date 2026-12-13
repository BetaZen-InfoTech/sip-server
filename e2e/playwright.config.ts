import { defineConfig, devices } from '@playwright/test';

/**
 * Local:  npx playwright test -c e2e     (starts e2e/local-server.cjs automatically)
 * Remote: E2E_BASE_URL=https://<server-ip> E2E_TOKEN_CMD='ssh root@<ip> betazen-sip {cmd}' npx playwright test -c e2e
 */
const remote = !!process.env.E2E_BASE_URL;
/** Local harness port. Several runs can go side by side when each gets its own E2E_PORT, E2E_CONSOLE_PORT and E2E_OUTPUT_DIR. */
const port = Number(process.env.E2E_PORT) || 4173;
/**
 * The local harness is plain http on 127.0.0.1 and normally sets Secure (__Host-) cookies, which Chromium and
 * Firefox accept for loopback. WebKit refuses Secure cookies over http, so when a run includes a WebKit project
 * the harness (test-only, never deployed) issues non-Secure cookies. Override with E2E_COOKIE_SECURE=true|false.
 */
const webkitRun = process.argv.some((a) => /webkit|mobile-safari/.test(a)) || !process.argv.some((a) => /--project/.test(a));
const cookieSecure = process.env.E2E_COOKIE_SECURE ?? (webkitRun ? 'false' : 'true');

/** Chromium only: a synthetic microphone so the WebRTC softphone test needs no prompt and no hardware (Firefox and WebKit have no equivalent here). */
const fakeMicrophone = {
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
};

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  // A loaded machine (other builds running) can raise both limits: E2E_TEST_TIMEOUT_MS, E2E_EXPECT_TIMEOUT_MS.
  timeout: Number(process.env.E2E_TEST_TIMEOUT_MS) || 120_000,
  expect: { timeout: Number(process.env.E2E_EXPECT_TIMEOUT_MS) || 10_000 },
  reporter: [['list']],
  ...(process.env.E2E_OUTPUT_DIR ? { outputDir: process.env.E2E_OUTPUT_DIR } : {}),
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`,
    ignoreHTTPSErrors: remote, // the server uses a self-signed certificate until a domain is configured
    // A click or fill that finds nothing fails by itself and names the locator, instead of using up the whole test.
    actionTimeout: Number(process.env.E2E_ACTION_TIMEOUT_MS) || 60_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...fakeMicrophone } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'], ...fakeMicrophone } },
    { name: 'mobile-safari', use: { ...devices['iPhone 14'] } },
  ],
  webServer: remote
    ? undefined
    : {
        command: 'node e2e/local-server.cjs',
        cwd: '..',
        url: `http://127.0.0.1:${port}/admin/v1/health`,
        reuseExistingServer: false,
        timeout: 150_000,
        stdout: 'pipe',
        env: { ...(process.env as Record<string, string>), E2E_COOKIE_SECURE: cookieSecure },
      },
});
