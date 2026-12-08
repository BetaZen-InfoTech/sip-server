import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Runtime configuration from the environment (systemd EnvironmentFile=/etc/betazen-sip/api.env).
 * Secrets are never logged; `describeConfig` prints a redacted view.
 */
const schema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  BETAZEN_NODE_ID: z.string().default('primary-node'),
  DATABASE_URL: z.string().optional(),
  /** Development only: run on an embedded PGlite database in this directory instead of PostgreSQL. */
  BETAZEN_DEV_PGLITE_DIR: z.string().optional(),
  BETAZEN_MASTER_KEY_FILE: z.string().default('/etc/betazen-sip/master.key'),
  BETAZEN_RUNTIME_ENV_FILE: z.string().default('/etc/betazen-sip/runtime.env'),
  BETAZEN_TLS_CERT_FILE: z.string().default('/etc/betazen-sip/tls/server.crt'),
  BETAZEN_MIGRATIONS_DIR: z.string().optional(),
  ADMIN_LISTEN_HOST: z.string().default('127.0.0.1'),
  ADMIN_LISTEN_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  /** Cookies carry the Secure flag and the __Host- prefix unless explicitly disabled (local HTTP dev only). */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`invalid configuration: ${fields}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production' && cfg.BETAZEN_DEV_PGLITE_DIR) {
    throw new Error('BETAZEN_DEV_PGLITE_DIR is for development only and is refused in production');
  }
  if (cfg.NODE_ENV === 'production' && !cfg.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE=false is refused in production');
  }
  if (!cfg.DATABASE_URL && !cfg.BETAZEN_DEV_PGLITE_DIR) {
    throw new Error('DATABASE_URL is required');
  }
  return cfg;
}

/** Parses a KEY=VALUE file (used for runtime.env). Missing file → empty object. */
export function readEnvFile(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}
