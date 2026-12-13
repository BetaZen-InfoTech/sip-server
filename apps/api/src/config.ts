import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Runtime configuration from the environment (systemd EnvironmentFile=/etc/betazen-sip/api.env).
 * Secrets are never logged; `describeConfig` prints a redacted view.
 */
const schema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  BETAZEN_NODE_ID: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'lower-case letters, digits and hyphens, at most 40 characters').default('primary-node'),
  /** Service connection (least-privilege user). mongodb:// or mongodb+srv:// */
  MONGODB_URI: z
    .string()
    .regex(/^mongodb(\+srv)?:\/\//, 'must start with mongodb:// or mongodb+srv://')
    .optional(),
  /** Schema-owner connection, used only by `betazen-sip migrate` (installer); never by the service. */
  MONGODB_ADMIN_URI: z
    .string()
    .regex(/^mongodb(\+srv)?:\/\//, 'must start with mongodb:// or mongodb+srv://')
    .optional(),
  /** local = MongoDB installed and managed on this server; remote = operator-provided cluster. */
  BETAZEN_MONGODB_MODE: z.enum(['local', 'remote']).default('local'),
  /** Development only: run on a throw-away MongoDB replica set started in-process ("memory"). */
  BETAZEN_DEV_MONGODB: z.enum(['memory']).optional(),
  BETAZEN_MASTER_KEY_FILE: z.string().default('/etc/betazen-sip/master.key'),
  BETAZEN_RUNTIME_ENV_FILE: z.string().default('/etc/betazen-sip/runtime.env'),
  BETAZEN_TLS_CERT_FILE: z.string().default('/etc/betazen-sip/tls/server.crt'),
  BETAZEN_MIGRATIONS_DIR: z.string().optional(),
  ADMIN_LISTEN_HOST: z.string().default('127.0.0.1'),
  ADMIN_LISTEN_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  /** Public application API (/v1), published by Nginx on the API hostname. */
  PUBLIC_LISTEN_HOST: z.string().default('127.0.0.1'),
  PUBLIC_LISTEN_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /**
   * The ARI call runtime (Stasis application bz-calls), the CDR tailer and the recording retention
   * sweeper. Defaults to on in production and off elsewhere (tests, the local e2e server), so only
   * one process ever owns the application.
   */
  BETAZEN_CALL_RUNTIME: z.enum(['on', 'off']).optional(),
  /** cdr_custom output (see install.sh stage s117). */
  BETAZEN_CDR_FILE: z.string().default('/var/lib/betazen-cdr/betazen.csv'),
  /** Phase 10: content-addressed IVR prompt files (.sln16), shared read-only with Asterisk (ADR-37). */
  BETAZEN_PROMPTS_DIR: z.string().default('/var/lib/betazen-prompts'),
  /** Encrypted recordings (ADR-123): owned by the service user, created by the installer. */
  BETAZEN_RECORDINGS_DIR: z.string().default('/var/lib/betazen-recordings'),
  /** off: nothing new is encrypted and no plain recording is removed; recordings that are encrypted already stay readable. */
  BETAZEN_RECORDING_ENCRYPTION: z.enum(['on', 'off']).default('on'),
  /** Unix socket of the privileged agent (ADR-12). */
  BETAZEN_AGENT_SOCKET: z.string().default('/run/betazen-sip/agent.sock'),
  /** Phase 12: Prometheus text endpoint, always bound to 127.0.0.1 (0 = off). */
  BETAZEN_METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9464),
  BETAZEN_OPS_STATUS_DIR: z.string().default('/var/lib/betazen-ops'),
  BETAZEN_BACKUPS_DIR: z.string().default('/var/lib/betazen-backups'),
  BETAZEN_RELEASE_KEY_FILE: z.string().default('/etc/betazen-sip/release-signing.pub'),
  /** Phase 13: loopback listener nginx's auth_request asks before a WebRTC WebSocket upgrade (0 = off). */
  BETAZEN_WS_AUTH_HOST: z.string().default('127.0.0.1'),
  BETAZEN_WS_AUTH_PORT: z.coerce.number().int().min(0).max(65535).default(3002),
  /** Cookies carry the Secure flag and the __Host- prefix unless explicitly disabled (local HTTP dev only). */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof schema>;

/** Whether this process runs the call runtime and its background jobs. */
export function callRuntimeEnabled(cfg: Pick<AppConfig, 'NODE_ENV' | 'BETAZEN_CALL_RUNTIME'>): boolean {
  return (cfg.BETAZEN_CALL_RUNTIME ?? (cfg.NODE_ENV === 'production' ? 'on' : 'off')) === 'on';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`invalid configuration: ${fields}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production' && cfg.BETAZEN_DEV_MONGODB) {
    throw new Error('BETAZEN_DEV_MONGODB is for development only and is refused in production');
  }
  if (cfg.NODE_ENV === 'production' && !cfg.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE=false is refused in production');
  }
  if (!cfg.MONGODB_URI && !cfg.BETAZEN_DEV_MONGODB) {
    throw new Error('MONGODB_URI is required');
  }
  if (cfg.NODE_ENV === 'production') {
    // Both listeners sit behind Nginx (and the VPN restriction): never reachable on a public interface.
    for (const [name, host] of [['ADMIN_LISTEN_HOST', cfg.ADMIN_LISTEN_HOST], ['PUBLIC_LISTEN_HOST', cfg.PUBLIC_LISTEN_HOST], ['BETAZEN_WS_AUTH_HOST', cfg.BETAZEN_WS_AUTH_HOST]] as const) {
      if (!/^(127\.\d+\.\d+\.\d+|::1|\[::1\]|localhost)$/i.test(host)) throw new Error(`${name} must be a loopback address in production (found a non-loopback value)`);
    }
    if (cfg.MONGODB_URI) assertSafeMongoUri(cfg.MONGODB_URI);
    if (cfg.MONGODB_ADMIN_URI) assertSafeMongoUri(cfg.MONGODB_ADMIN_URI);
  }
  return cfg;
}

const LOOPBACK_HOST = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/i;

/**
 * Production rule: a MongoDB reached over the network must use TLS (mongodb+srv implies TLS).
 * Plain connections are only accepted to loopback, where the traffic never leaves the server.
 */
export function assertSafeMongoUri(uri: string): void {
  if (uri.startsWith('mongodb+srv://')) {
    if (/[?&](tls|ssl)=false\b/i.test(uri)) throw new Error('MONGODB_URI: TLS must not be disabled for a remote MongoDB');
    if (/[?&](tlsInsecure|tlsAllowInvalidCertificates|tlsAllowInvalidHostnames)=true\b/i.test(uri)) throw new Error('MONGODB_URI: certificate verification must not be disabled');
    return;
  }
  if (/[?&](tlsInsecure|tlsAllowInvalidCertificates|tlsAllowInvalidHostnames)=true\b|[?&]sslValidate=false\b/i.test(uri)) {
    throw new Error('MONGODB_URI: certificate verification must not be disabled');
  }
  const m = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(uri);
  const hosts = (m?.[1] ?? '').split(',');
  if (hosts.length === 0 || hosts.some((h) => !h)) throw new Error('MONGODB_URI: no host');
  const allLoopback = hosts.every((h) => LOOPBACK_HOST.test(h));
  if (!allLoopback && !/[?&](tls|ssl)=true\b/i.test(uri)) {
    throw new Error('MONGODB_URI: a remote MongoDB must be reached over TLS (add tls=true, or use mongodb+srv://)');
  }
}

/** Parses a KEY=VALUE file (used for runtime.env). Missing file → empty object. */
export function readEnvFile(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  return parseEnvText(text);
}

/**
 * KEY=VALUE lines from an inherited file descriptor. The installer and the root wrapper hand
 * secrets to the CLI this way (`3<file` or `3< <(printf ...)`), so they never appear in any
 * process's command line or environment listing.
 */
export function readEnvFd(fd: string | undefined): Record<string, string> {
  if (!fd) return {};
  if (!/^[3-9]$/.test(fd)) throw new Error('BETAZEN_SECRETS_FD must be a descriptor number 3-9');
  return parseEnvText(readFileSync(Number(fd), 'utf8'));
}

export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}
