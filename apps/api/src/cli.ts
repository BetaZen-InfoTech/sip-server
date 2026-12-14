import 'reflect-metadata';
import { createAppContext, openStore, type AppContext } from './app-context';
import { AuthError } from './auth/owner-auth.service';
import { loadConfig, readEnvFd, readEnvFile, type AppConfig } from './config';
import { importLegacyPostgres } from './database/legacy-import';
import { migrate, migrationState } from './database/migrator';
import { redactMongoUri, type Store } from './database/mongo';
import { APP_ROLE, ensureAppRole } from './database/roles';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildOpenApi } from './public-api/openapi';
import { generateDart, generateTypeScript } from './public-api/sdk-codegen';
import { selfTest } from './system/self-test';

/**
 * Local console CLI (run as root through /usr/local/sbin/betazen-sip, which drops to the
 * betazen-api user). Console tokens are only ever shown here, never over HTTP.
 */
const USAGE = `Usage: betazen-sip <command>

  status                 Owner, sessions, database and audit-chain summary
  enroll-token           One-time token to create the owner account in the admin panel (1 h)
  login-token            One-time sign-in token used instead of email OTP until SMTP is set up (10 min)
  verify-audit           Recompute the audit-log hash chain
  self-test              Read every data source the admin panel uses (run by the installer
                         inside the service sandbox); exit 2 if any check fails
  email-otp status       Show whether email codes are active for sign-in
  email-otp off --confirm  Turn email codes off (back to console sign-in tokens), audited as local-console
  owner unlock           Clear the login brute-force locks if the owner is locked out (non-destructive)
  owner reset --confirm  Delete the owner account (sessions, MFA, recovery codes) to re-enroll
  domain-auto [<domain>] Installer: save <domain> as the base domain if none is saved yet, run the
                         same DNS check as the panel and print the hostnames ready for a certificate

  Installer / maintenance (need the schema-owner connection, MONGODB_ADMIN_URI):
  db-check               Connect and report version, replica set and transaction support
  migrate                Apply pending schema migrations (and the service role on local MongoDB)
  db-provision-user      Create/update the least-privilege service user (password from
                         BETAZEN_DB_APP_PASSWORD, user name from BETAZEN_DB_APP_USER)
  Secrets for these commands are read from the file descriptor in BETAZEN_SECRETS_FD.
  import-legacy-pg <dir> One-time import of a v0.2 PostgreSQL export (installer upgrade path)

  Development:
  sdk-generate --out-ts <file> --out-dart <file>
                         Regenerate the SDK model files from the /v1 OpenAPI document (no database needed)
`;

/** Environment: the service env FILE (path from the root wrapper), secrets from an inherited fd, then process env. */
const ENV: Record<string, string | undefined> = (() => {
  const fileEnv = process.env.BETAZEN_ENV_FILE ? readEnvFile(process.env.BETAZEN_ENV_FILE) : {};
  const secretEnv = readEnvFd(process.env.BETAZEN_SECRETS_FD);
  return { ...fileEnv, ...secretEnv, ...process.env };
})();

function config(): AppConfig {
  return loadConfig(ENV);
}

async function withContext<T>(fn: (ctx: AppContext) => Promise<T>, admin = false): Promise<T> {
  const ctx = await createAppContext(config(), { admin });
  try {
    return await fn(ctx);
  } finally {
    await ctx.store.close();
  }
}

async function withAdminStore<T>(fn: (store: Store, cfg: AppConfig) => Promise<T>): Promise<T> {
  const cfg = config();
  const store = await openStore(cfg, { admin: true });
  try {
    return await fn(store, cfg);
  } finally {
    await store.close();
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'db-check':
      return withAdminStore(async (store, cfg) => {
        const info = await store.info();
        console.log(`database:     MongoDB ${info.version} (${cfg.BETAZEN_MONGODB_MODE}) at ${info.host}`);
        console.log(`topology:     ${info.replicaSet ? `replica set ${info.replicaSet}` : info.sharded ? 'sharded cluster' : 'standalone'}`);
        console.log(`transactions: ${info.transactions ? 'supported' : 'NOT supported'}`);
        console.log(`database:     ${store.db.databaseName}`);
        if (!info.transactions) {
          console.error('error: MongoDB must be a replica set or sharded cluster (transactions are required)');
          return 3;
        }
        const major = Number(info.version.split('.')[0]);
        if (!(major >= 7)) {
          console.error('error: MongoDB 7.0 or newer is required');
          return 3;
        }
        return 0;
      });
    case 'migrate':
      return withAdminStore(async (store, cfg) => {
        const r = await migrate(store);
        console.log(r.applied.length ? `applied: ${r.applied.join(', ')}` : 'database is up to date');
        if (cfg.BETAZEN_MONGODB_MODE === 'local' && cfg.MONGODB_ADMIN_URI) {
          await ensureAppRole(store.db);
          console.log(`role ${APP_ROLE} up to date`);
        }
        return 0;
      });
    case 'db-provision-user':
      return withAdminStore(async (store) => {
        const name = ENV.BETAZEN_DB_APP_USER ?? 'betazen_api';
        const password = ENV.BETAZEN_DB_APP_PASSWORD;
        if (!password || password.length < 24) {
          console.error('error: BETAZEN_DB_APP_PASSWORD (24+ characters) is required');
          return 64;
        }
        await ensureAppRole(store.db, { name, password });
        console.log(`service user ${name} has role ${APP_ROLE} on ${store.db.databaseName}`);
        return 0;
      });
    case 'import-legacy-pg':
      if (!rest[0]) break;
      return withAdminStore(async (store) => {
        const r = await importLegacyPostgres(store, rest[0]!);
        if (r.skipped) {
          console.log('legacy PostgreSQL data was already imported');
          return 0;
        }
        console.log(
          `imported: owner ${r.owner ? 'yes' : 'no'}, ${r.secrets} secrets, ${r.recoveryCodes} recovery codes, ${r.auditEntries} audit entries, ${r.settings} settings`,
        );
        return 0;
      });
    case 'sdk-generate': {
      const arg = (name: string) => {
        const i = rest.indexOf(name);
        return i >= 0 ? rest[i + 1] : undefined;
      };
      const ts = arg('--out-ts');
      const dart = arg('--out-dart');
      if (!ts && !dart) break;
      const doc = buildOpenApi();
      for (const [file, text] of [[ts, ts ? generateTypeScript(doc) : ''], [dart, dart ? generateDart(doc) : '']] as const) {
        if (!file) continue;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
        console.log(`wrote ${file}`);
      }
      return 0;
    }
    case 'enroll-token':
    case 'login-token':
      return withContext(async (ctx) => {
        const purpose = cmd === 'enroll-token' ? 'enrollment' : 'console_login';
        const t = await ctx.auth.issueConsoleToken(purpose);
        console.log(`${purpose === 'enrollment' ? 'Enrollment' : 'Sign-in'} token (single use, expires ${t.expiresAt.toISOString()}):\n\n  ${t.token}\n`);
        console.log(purpose === 'enrollment' ? 'Open the admin panel and paste it on the "Create owner" screen.' : 'Paste it on the admin panel sign-in screen when asked for the console code.');
        return 0;
      });
    case 'status':
      return withContext(async (ctx) => {
        const owner = await ctx.auth.ownerProfile();
        const sessions = await ctx.auth.countOpenSessions();
        const chain = await ctx.audit.verifyChain();
        const info = await ctx.store.info();
        const schema = await migrationState(ctx.store);
        console.log(`owner:          ${owner ? `${owner.email} (${owner.status}, since ${owner.createdAt.toISOString()})` : 'not enrolled - run: betazen-sip enroll-token'}`);
        console.log(`email OTP:      ${(await ctx.auth.isEmailOtpActive()) ? 'active' : 'inactive (console sign-in tokens in use)'}`);
        console.log(`open sessions:  ${sessions}`);
        console.log(`database:       MongoDB ${info.version} (${ctx.config.BETAZEN_MONGODB_MODE}) ${redactMongoUri(info.host)}, ${info.replicaSet ? `rs ${info.replicaSet}` : 'no replica set'}`);
        console.log(`schema:         ${schema.pending.length ? `PENDING ${schema.pending.join(', ')}` : `current (${schema.applied.length} migrations)`}`);
        console.log(`audit chain:    ${chain.ok ? `intact (${chain.checked} entries)` : `BROKEN at entry ${chain.brokenAtId}`}`);
        return chain.ok ? 0 : 2;
      });
    case 'self-test':
      return withContext(async (ctx) => {
        const results = await selfTest(ctx);
        for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.detail ? `: ${r.detail}` : ''}`);
        const failed = results.filter((r) => !r.ok).length;
        console.log(failed ? `${failed} check(s) failed` : `all ${results.length} checks passed`);
        return failed ? 2 : 0;
      });
    case 'verify-audit':
      return withContext(async (ctx) => {
        const chain = await ctx.audit.verifyChain();
        console.log(chain.ok ? `audit chain intact (${chain.checked} entries)` : `audit chain BROKEN at entry ${chain.brokenAtId}`);
        return chain.ok ? 0 : 2;
      });
    case 'domain-auto':
      // Output for the installer, one fact per line: "base <domain>", "email <owner email>",
      // "host <role> <fqdn> <dns status> <ready|not-ready>". Exit 0 also when nothing is ready.
      return withContext(async (ctx) => {
        const wanted = rest[0];
        const saved = await ctx.domains.baseDomain();
        if (wanted && !saved) {
          await ctx.domains.update({ baseDomain: wanted }, 'installer');
        } else if (wanted && saved && saved !== wanted.toLowerCase().replace(/\.$/, '')) {
          console.error(`note: base domain ${saved} is already saved in the admin panel; --domain=${wanted} is ignored`);
        }
        const base = await ctx.domains.baseDomain();
        if (!base) return 0;
        console.log(`base ${base}`);
        const owner = await ctx.auth.ownerProfile();
        if (owner?.email) console.log(`email ${owner.email}`);
        try {
          await ctx.domains.verify('installer');
        } catch (err) {
          console.error(`note: DNS check not run: ${err instanceof Error ? err.message : String(err)}`);
        }
        const o = await ctx.domains.overview();
        for (const h of o.hosts) {
          if (!h.enabled || !h.fqdn) continue;
          console.log(`host ${h.role} ${h.fqdn} ${h.dnsStatus} ${h.certReady ? 'ready' : 'not-ready'}`);
        }
        return 0;
      });
    case 'email-otp':
      if (rest[0] === 'status') {
        return withContext(async (ctx) => {
          const v = await ctx.p15.security.emailOtp.view();
          console.log(`email OTP:      ${v.active ? `active since ${v.activatedAt ?? 'unknown'}` : 'inactive (console sign-in tokens in use)'}`);
          console.log(`SMTP:           ${v.smtp.configured ? `configured, ${v.smtp.verifiedAt ? `verified ${v.smtp.verifiedAt}` : 'not verified'}` : 'not configured'}`);
          if (v.lastFallback) console.log(`last fallback:  ${v.lastFallback.at} (${v.lastFallback.count} total) - the email could not be sent and the console token was used`);
          return 0;
        });
      }
      if (rest[0] === 'off') {
        if (rest[1] !== '--confirm') {
          console.error('This turns email codes off for owner sign-in. Re-run with --confirm.');
          return 64;
        }
        return withContext(async (ctx) => {
          const changed = await ctx.p15.security.emailOtp.deactivateFromConsole();
          console.log(changed ? 'email codes are off; sign in with: betazen-sip login-token' : 'email codes were already off');
          return 0;
        });
      }
      break;
    case 'owner':
      if (rest[0] === 'unlock') {
        return withContext(async (ctx) => {
          await ctx.auth.unlockLogin();
          console.log('login brute-force locks cleared; the owner can sign in again');
          return 0;
        });
      }
      if (rest[0] !== 'reset') break;
      if (rest[1] !== '--confirm') {
        console.error('This deletes the owner account, all sessions, MFA and recovery codes. Re-run with --confirm.');
        return 64;
      }
      return withContext(async (ctx) => {
        const removed = await ctx.auth.resetOwner();
        console.log(removed ? 'owner removed; create a new one with: betazen-sip enroll-token' : 'no owner account exists');
        return 0;
      });
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(USAGE);
      return 0;
  }
  process.stderr.write(USAGE);
  return 64;
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof AuthError ? `error: ${err.message}` : `error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
