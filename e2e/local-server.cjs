/**
 * LOCAL TEST HARNESS ONLY (never deployed). Emulates the production layout on one origin:
 *   - static admin-web build with the same security headers/CSP as the Nginx site
 *   - the real admin API (apps/api/dist) on a throw-away real MongoDB replica set (in-process)
 *   - a loopback-only "console" port that issues console tokens, standing in for the
 *     root-only `betazen-sip enroll-token|login-token` CLI on the server
 *
 * Usage: node e2e/local-server.cjs   (after building apps/api and apps/admin-web)
 */
require('reflect-metadata');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '..', 'apps', 'api')] }));
// E2E_API_DIST: a run can load its own build of the API (a sibling of apps/api/dist, so relative lookups keep working).
const api = process.env.E2E_API_DIST ? path.resolve(process.env.E2E_API_DIST) : path.join(__dirname, '..', 'apps', 'api', 'dist');
const { loadConfig } = require(path.join(api, 'config'));
const { createAppContext } = require(path.join(api, 'app-context'));
const { migrate } = require(path.join(api, 'database', 'migrator'));
const { createAdminApp } = require(path.join(api, 'http', 'admin-app'));

const PORT = Number(process.env.E2E_PORT ?? 4173);
const CONSOLE_PORT = Number(process.env.E2E_CONSOLE_PORT ?? 4199);
// Must match deploy/nginx/betazen-admin.conf.
// connect-src carries wss://<host> (nginx: `wss://$host`) so the panel softphone can open its WebSocket.
const cspFor = (host) =>
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://" + host + "; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const PERMISSIONS_POLICY = 'camera=(), microphone=(self), geolocation=(), payment=()';

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'betazen-e2e-'));
  const config = loadConfig({
    NODE_ENV: 'development',
    BETAZEN_DEV_MONGODB: 'memory',
    BETAZEN_MASTER_KEY_FILE: path.join(dataDir, 'no-master.key'),
    BETAZEN_RUNTIME_ENV_FILE: path.join(dataDir, 'no-runtime.env'),
    BETAZEN_TLS_CERT_FILE: path.join(dataDir, 'no-server.crt'),
    COOKIE_SECURE: process.env.E2E_COOKIE_SECURE ?? 'true',
    BETAZEN_CALL_RUNTIME: 'off',
  });
  // Fast webhook retries so the Deliveries test sees a dead letter in seconds (Phase 8 events module).
  // Phase 10: IVR prompt audio goes to a throw-away folder (never the production /var/lib/betazen-prompts).
  const promptsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'betazen-e2e-prompts-'));
  const ctx = await createAppContext(config, { events: { backoffBaseMs: 200, backoffCapMs: 400, maxAttempts: 2, pollMs: 200 }, voice: { promptsDir } });
  await migrate(ctx.store);
  // The background services the API process starts in main.ts; guarded so the harness also runs against older builds.
  ctx.events?.worker?.start();
  ctx.usage?.start?.();
  ctx.callRequests?.startSweeper?.();
  ctx.voice?.start?.();
  ctx.ai?.start?.();
  const admin = await createAdminApp(ctx, { logger: ['error', 'warn'] });

  const web = express();
  web.disable('x-powered-by');
  // E2E_WEB_DIST: a run can serve its own build of the panel (parallel runs must not share a folder that is being rebuilt).
  const dist = process.env.E2E_WEB_DIST ? path.resolve(process.env.E2E_WEB_DIST) : path.join(__dirname, '..', 'apps', 'admin-web', 'dist');
  const headers = (req, res) => {
    res.setHeader('Content-Security-Policy', cspFor(req.headers.host ?? 'localhost'));
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
  };
  web.use((req, res, next) => (req.path.startsWith('/admin/v1') ? next() : (headers(req, res), next())));
  web.use(express.static(dist, { index: 'index.html' }));
  web.get(/^\/(?!admin\/v1).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  web.use(admin.getHttpAdapter().getInstance());
  const webServer = web.listen(PORT, '127.0.0.1', () => console.log(`e2e web+api on http://127.0.0.1:${PORT}`));
  // Like the nginx in front of the real panel: keep idle connections open well past Node's 5 s default. WebKit (Windows)
  // cannot resend a POST body on a connection the server just closed ("rewinding of the data stream failed").
  webServer.keepAliveTimeout = 65_000;
  webServer.headersTimeout = 66_000;

  const consoleApp = express();
  consoleApp.post('/token/:purpose', async (req, res) => {
    try {
      const purpose = req.params.purpose === 'enrollment' ? 'enrollment' : 'console_login';
      res.json(await ctx.auth.issueConsoleToken(purpose));
    } catch (e) {
      res.status(409).json({ error: e.message });
    }
  });
  consoleApp.post('/owner/reset', async (_req, res) => res.json({ removed: await ctx.auth.resetOwner() }));
  // Simulates the passage of time past the 5-minute step-up window for open sessions.
  consoleApp.post('/sessions/age-mfa', async (_req, res) => {
    const r = await ctx.store.col('admin_sessions').updateMany({ revoked_at: null }, { $set: { mfa_verified_at: new Date(Date.now() - 10 * 60_000) } });
    res.json({ updated: r.modifiedCount });
  });
  consoleApp.listen(CONSOLE_PORT, '127.0.0.1', () => console.log(`e2e console on http://127.0.0.1:${CONSOLE_PORT}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
