import { existsSync } from 'node:fs';
import { OwnerAuthService, type Mailer } from './auth/owner-auth.service';
import type { AppConfig } from './config';
import { MongoStore, type Store } from './database/mongo';
import { AuditLog } from './security/audit-log';
import { LoginThrottle } from './security/login-throttle';
import { SecretVault, deriveKey, loadKeyringFile, parseKeyring, generateKeyringJson, type MasterKeyring } from './security/secret-vault';

/** Everything the HTTP layer and the CLI need, built once per process. */
export interface AppContext {
  config: AppConfig;
  store: Store;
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

/** Opens the configured database. `admin` selects the schema-owner connection (installer only). */
export async function openStore(config: AppConfig, opts: { admin?: boolean } = {}): Promise<Store> {
  if (config.BETAZEN_DEV_MONGODB) {
    // Development-only path, refused in production by loadConfig().
    const { openDevMongo } = await import('./database/dev-mongo');
    return openDevMongo();
  }
  const uri = opts.admin ? (config.MONGODB_ADMIN_URI ?? config.MONGODB_URI) : config.MONGODB_URI;
  return MongoStore.connect(uri!);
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
  opts: { store?: Store; admin?: boolean; keyring?: MasterKeyring; mailer?: Mailer; now?: () => Date } = {},
): Promise<AppContext> {
  const now = opts.now ?? (() => new Date());
  const store = opts.store ?? (await openStore(config, { admin: opts.admin }));
  const keyring = opts.keyring ?? (await loadKeyring(config));
  const vault = new SecretVault(store, keyring);
  const audit = new AuditLog(store, now);
  const throttle = new LoginThrottle(store, now);
  const auth = new OwnerAuthService(
    store,
    vault,
    audit,
    throttle,
    opts.mailer ?? new SmtpNotConfiguredMailer(),
    { otpHmacKey: deriveKey(keyring, 'email-otp-hmac'), recoveryHmacKey: deriveKey(keyring, 'recovery-code-hmac') },
    now,
  );
  return { config, store, keyring, vault, audit, throttle, auth, now };
}
