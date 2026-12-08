import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { OwnerAuthService, type Mailer } from './auth/owner-auth.service';
import type { AppConfig } from './config';
import { PgDb, type Db } from './database/db';
import { AuditLog } from './security/audit-log';
import { LoginThrottle } from './security/login-throttle';
import { SecretVault, deriveKey, loadKeyringFile, parseKeyring, generateKeyringJson, type MasterKeyring } from './security/secret-vault';

/** Everything the HTTP layer and the CLI need, built once per process. */
export interface AppContext {
  config: AppConfig;
  db: Db;
  keyring: MasterKeyring;
  vault: SecretVault;
  audit: AuditLog;
  throttle: LoginThrottle;
  auth: OwnerAuthService;
  now: () => Date;
}

/**
 * Email delivery before SMTP is configured. It is never reached in normal operation because the
 * email OTP factor is activated only after SMTP is verified; until then the console token is used.
 */
export class SmtpNotConfiguredMailer implements Mailer {
  async sendOtp(): Promise<void> {
    throw new Error('SMTP is not configured');
  }
}

export function defaultMigrationsDir(): string {
  // dist/app-context.js → ../../.. = release root (also works from src/ under ts-node/jest).
  const candidates = [join(__dirname, '..', '..', '..', 'database', 'migrations'), join(process.cwd(), 'database', 'migrations')];
  return candidates.find((c) => existsSync(c)) ?? candidates[0]!;
}

async function openDb(config: AppConfig): Promise<Db> {
  if (config.BETAZEN_DEV_PGLITE_DIR) {
    // Development-only path, refused in production by loadConfig().
    const { openDevPglite } = await import('./database/dev-pglite');
    return openDevPglite(config.BETAZEN_DEV_PGLITE_DIR);
  }
  return new PgDb({ connectionString: config.DATABASE_URL });
}

async function loadKeyring(config: AppConfig): Promise<MasterKeyring> {
  if (config.NODE_ENV !== 'production' && !existsSync(config.BETAZEN_MASTER_KEY_FILE)) {
    // Local development without an installed server: ephemeral keyring, never persisted.
    return parseKeyring(generateKeyringJson());
  }
  return loadKeyringFile(config.BETAZEN_MASTER_KEY_FILE);
}

export async function createAppContext(
  config: AppConfig,
  opts: { db?: Db; keyring?: MasterKeyring; mailer?: Mailer; now?: () => Date } = {},
): Promise<AppContext> {
  const now = opts.now ?? (() => new Date());
  const db = opts.db ?? (await openDb(config));
  const keyring = opts.keyring ?? (await loadKeyring(config));
  const vault = new SecretVault(db, keyring);
  const audit = new AuditLog(db, now);
  const throttle = new LoginThrottle(db, now);
  const auth = new OwnerAuthService(
    db,
    vault,
    audit,
    throttle,
    opts.mailer ?? new SmtpNotConfiguredMailer(),
    { otpHmacKey: deriveKey(keyring, 'email-otp-hmac'), recoveryHmacKey: deriveKey(keyring, 'recovery-code-hmac') },
    now,
  );
  return { config, db, keyring, vault, audit, throttle, auth, now };
}
