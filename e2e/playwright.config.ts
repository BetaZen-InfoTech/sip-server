import { defineConfig, devices } from '@playwright/test';

/**
 * Local:  npx playwright test -c e2e     (starts e2e/local-server.cjs automatically)
 * Remote: E2E_BASE_URL=https://<server-ip> E2E_TOKEN_CMD='ssh root@<ip> betazen-sip {cmd}' npx playwright test -c e2e
 */
const remote = !!process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173',
    ignoreHTTPSErrors: remote, // the server uses a self-signed certificate until a domain is configured
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: remote
    ? undefined
    : {
        command: 'node e2e/local-server.cjs',
        cwd: '..',
        url: 'http://127.0.0.1:4173/admin/v1/health',
        reuseExistingServer: false,
        timeout: 60_000,
        stdout: 'pipe',
      },
});
