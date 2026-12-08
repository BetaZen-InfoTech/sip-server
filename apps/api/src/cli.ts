import 'reflect-metadata';
import { createAppContext, defaultMigrationsDir, type AppContext } from './app-context';
import { AuthError } from './auth/owner-auth.service';
import { loadConfig, readEnvFile } from './config';
import { migrate } from './database/migrator';

/**
 * Local console CLI (run as root through /usr/local/sbin/betazen-sip, which drops to the
 * betazen-api user). Console tokens are only ever shown here, never over HTTP.
 */
const USAGE = `Usage: betazen-sip <command>

  status                 Owner, sessions and audit-chain summary
  enroll-token           One-time token to create the owner account in the admin panel (1 h)
  login-token            One-time sign-in token used instead of email OTP until SMTP is set up (10 min)
  migrate                Apply pending database migrations
  verify-audit           Recompute the audit-log hash chain
  owner reset --confirm  Delete the owner account (sessions, MFA, recovery codes) to re-enroll
`;

async function withContext<T>(fn: (ctx: AppContext) => Promise<T>): Promise<T> {
  // The root wrapper passes the env file path instead of sourcing it into a shell.
  const fileEnv = process.env.BETAZEN_ENV_FILE ? readEnvFile(process.env.BETAZEN_ENV_FILE) : {};
  const ctx = await createAppContext(loadConfig({ ...fileEnv, ...process.env }));
  try {
    return await fn(ctx);
  } finally {
    await ctx.db.close();
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'migrate':
      return withContext(async (ctx) => {
        const r = await migrate(ctx.db, ctx.config.BETAZEN_MIGRATIONS_DIR ?? defaultMigrationsDir());
        console.log(r.applied.length ? `applied: ${r.applied.join(', ')}` : 'database is up to date');
        return 0;
      });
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
        const owner = await ctx.db.query<{ email: string; created_at: Date; status: string }>('SELECT email, created_at, status FROM owner_account LIMIT 1');
        const sessions = await ctx.db.query<{ n: string }>(
          'SELECT count(*) AS n FROM admin_sessions WHERE revoked_at IS NULL AND absolute_expires_at > now()',
        );
        const chain = await ctx.audit.verifyChain();
        const o = owner.rows[0];
        console.log(`owner:          ${o ? `${o.email} (${o.status}, since ${new Date(o.created_at).toISOString()})` : 'not enrolled - run: betazen-sip enroll-token'}`);
        console.log(`email OTP:      ${(await ctx.auth.isEmailOtpActive()) ? 'active' : 'inactive (console sign-in tokens in use)'}`);
        console.log(`open sessions:  ${sessions.rows[0]?.n ?? 0}`);
        console.log(`audit chain:    ${chain.ok ? `intact (${chain.checked} entries)` : `BROKEN at entry ${chain.brokenAtId}`}`);
        return chain.ok ? 0 : 2;
      });
    case 'verify-audit':
      return withContext(async (ctx) => {
        const chain = await ctx.audit.verifyChain();
        console.log(chain.ok ? `audit chain intact (${chain.checked} entries)` : `audit chain BROKEN at entry ${chain.brokenAtId}`);
        return chain.ok ? 0 : 2;
      });
    case 'owner':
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
