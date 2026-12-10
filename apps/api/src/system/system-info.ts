import { execFile } from 'node:child_process';
import { connect as tlsConnect } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readEnvFile } from '../config';

const execFileP = promisify(execFile);

/**
 * Real host and service facts for the dashboard (no fabricated values: anything that cannot be
 * measured is reported as `null` / "unknown" with the reason).
 */

export const MANAGED_SERVICES = ['asterisk', 'mongod', 'redis-server', 'nginx', 'fail2ban', 'betazen-api', 'betazen-agent'] as const;

/**
 * Services this server runs: mongod only when MongoDB is installed locally, coturn only when the installer enabled
 * TURN (TURN_ENABLED=1 in runtime.env).
 */
export function managedServices(config: { BETAZEN_MONGODB_MODE: 'local' | 'remote'; BETAZEN_RUNTIME_ENV_FILE?: string }): string[] {
  const list: string[] = MANAGED_SERVICES.filter((s) => s !== 'mongod' || config.BETAZEN_MONGODB_MODE === 'local');
  if (config.BETAZEN_RUNTIME_ENV_FILE && readEnvFile(config.BETAZEN_RUNTIME_ENV_FILE).TURN_ENABLED === '1') list.push('coturn');
  return list;
}

export type ServiceState = 'active' | 'inactive' | 'failed' | 'activating' | 'deactivating' | 'unknown';

export async function serviceStates(names: readonly string[] = MANAGED_SERVICES): Promise<Record<string, ServiceState>> {
  const out: Record<string, ServiceState> = {};
  await Promise.all(
    names.map(async (name) => {
      try {
        const { stdout } = await execFileP('systemctl', ['is-active', name], { timeout: 3000 });
        out[name] = normalizeState(stdout);
      } catch (err) {
        // is-active exits non-zero for inactive/failed units but still prints the state.
        const stdout = (err as { stdout?: string }).stdout;
        out[name] = typeof stdout === 'string' && stdout.trim() ? normalizeState(stdout) : 'unknown';
      }
    }),
  );
  return out;
}

function normalizeState(s: string): ServiceState {
  const v = s.trim().split('\n')[0];
  return v === 'active' || v === 'inactive' || v === 'failed' || v === 'activating' || v === 'deactivating' ? v : 'unknown';
}

export interface AriStatus {
  reachable: boolean;
  version?: string;
  activeChannels?: number;
  error?: string;
}

/** Talks to Asterisk ARI on loopback using the credentials in runtime.env. */
export async function ariStatus(runtimeEnvFile: string, timeoutMs = 3000): Promise<AriStatus> {
  const env = readEnvFile(runtimeEnvFile);
  if (!env.ARI_URL || !env.ARI_USER || !env.ARI_PASSWORD) return { reachable: false, error: 'ARI is not configured' };
  const base = env.ARI_URL.replace(/\/+$/, '');
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(`${base}/`)) {
    return { reachable: false, error: 'ARI_URL must point to loopback' };
  }
  const headers = { authorization: `Basic ${Buffer.from(`${env.ARI_USER}:${env.ARI_PASSWORD}`).toString('base64')}` };
  try {
    const info = await fetch(`${base}/asterisk/info?only=system`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!info.ok) {
      await info.body?.cancel().catch(() => undefined);
      return { reachable: false, error: `ARI responded ${info.status}` };
    }
    const body = (await info.json()) as { system?: { version?: string } };
    const ch = await fetch(`${base}/channels`, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!ch.ok) await ch.body?.cancel().catch(() => undefined);
    const channels = ch.ok ? ((await ch.json()) as unknown[]) : null;
    return {
      reachable: true,
      version: body.system?.version,
      activeChannels: Array.isArray(channels) ? channels.length : undefined,
    };
  } catch (err) {
    return { reachable: false, error: err instanceof Error ? err.name : 'request failed' };
  }
}

export interface DiskUsage {
  path: string;
  totalBytes: number;
  freeBytes: number;
}

export async function diskUsage(path = '/'): Promise<DiskUsage | null> {
  try {
    const s = await statfs(path);
    return { path, totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

export function osRelease(): string | null {
  try {
    const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(readFileSync('/etc/os-release', 'utf8'));
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

export interface TlsCertInfo {
  present: boolean;
  selfSigned?: boolean;
  subject?: string;
  issuer?: string;
  validTo?: string;
  daysLeft?: number;
  subjectAltName?: string;
  error?: string;
}

export function tlsCertInfo(file: string, now = new Date()): TlsCertInfo {
  let pem: Buffer;
  try {
    pem = readFileSync(file);
  } catch {
    return { present: false };
  }
  return certInfoFromPem(pem, now);
}

function certInfoFromPem(pem: Buffer, now: Date): TlsCertInfo {
  try {
    const cert = new X509Certificate(pem);
    const validTo = new Date(cert.validTo);
    return {
      present: true,
      // Not checkIssued(): it also requires keyCertSign, which a leaf server certificate lacks.
      selfSigned: cert.issuer === cert.subject && cert.verify(cert.publicKey),
      subject: cert.subject,
      issuer: cert.issuer,
      validTo: validTo.toISOString(),
      daysLeft: Math.floor((validTo.getTime() - now.getTime()) / 86_400_000),
      subjectAltName: cert.subjectAltName,
    };
  } catch {
    return { present: true, error: 'certificate could not be parsed' };
  }
}

/**
 * The certificate nginx really presents for `servername` on this host (what a browser sees). Reading the installer's
 * self-signed file instead would keep showing "self-signed" after Let's Encrypt took over the hostname.
 * Chain validation is skipped on purpose: the point is to report what is served, issuer included.
 */
export function servedCertInfo(servername: string, now = new Date(), opts: { host?: string; port?: number; timeoutMs?: number } = {}): Promise<TlsCertInfo> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: TlsCertInfo) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const sock = tlsConnect({ host: opts.host ?? '127.0.0.1', port: opts.port ?? 443, servername, rejectUnauthorized: false, timeout: opts.timeoutMs ?? 3000 }, () => {
      const raw = sock.getPeerCertificate().raw;
      sock.end();
      done(raw ? certInfoFromPem(Buffer.from(raw), now) : { present: false });
    });
    sock.on('timeout', () => {
      sock.destroy();
      done({ present: false, error: 'TLS handshake timed out' });
    });
    sock.on('error', () => done({ present: false, error: 'could not connect to the HTTPS port' }));
  });
}

export interface SshHardening {
  readable: boolean;
  passwordAuthentication?: string;
  permitRootLogin?: string;
  /** Drop-in files the API user may not read; the effective values may differ from those shown. */
  unreadableFiles?: string[];
}

/**
 * Effective sshd values from /etc/ssh/sshd_config + sshd_config.d (first value wins, as in sshd).
 * Match blocks are ignored. Both files are world-readable on Ubuntu.
 */
export function sshHardening(root = '/etc/ssh'): SshHardening {
  /** Ordered config lines; null marks the end of an included file (its Match block ends there). */
  const lines: (string | null)[] = [];
  const unreadable: string[] = [];
  try {
    for (const line of readFileSync(join(root, 'sshd_config'), 'utf8').split(/\r?\n/)) {
      const inc = /^\s*Include\s+(\S+)/i.exec(line);
      if (!inc) {
        lines.push(line);
        continue;
      }
      const pattern = inc[1]!;
      const abs = isAbsolute(pattern) ? pattern : join(root, pattern);
      const dir = dirname(abs);
      const suffix = /\*(\.[A-Za-z0-9]+)$/.exec(basename(abs))?.[1] ?? '';
      try {
        for (const f of readdirSync(dir).filter((n) => n.endsWith(suffix)).sort()) {
          try {
            lines.push(...readFileSync(join(dir, f), 'utf8').split(/\r?\n/), null);
          } catch {
            unreadable.push(join(dir, f)); // e.g. a 0600 cloud-init drop-in: result is then uncertain
          }
        }
      } catch {
        /* include directory missing: nothing to add */
      }
    }
  } catch {
    return { readable: false };
  }
  const result: SshHardening = { readable: true, ...(unreadable.length ? { unreadableFiles: unreadable } : {}) };
  let inMatch = false;
  for (const raw of lines) {
    if (raw === null) {
      inMatch = false;
      continue;
    }
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^Match\s/i.test(line)) inMatch = true;
    if (inMatch) continue;
    const m = /^(\S+)\s+(\S+)/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    if (key === 'passwordauthentication' && result.passwordAuthentication === undefined) result.passwordAuthentication = m[2]!.toLowerCase();
    if (key === 'permitrootlogin' && result.permitRootLogin === undefined) result.permitRootLogin = m[2]!.toLowerCase();
  }
  if (unreadable.length) {
    // An unreadable drop-in sorts before the files we did read and may set the effective
    // value (first value wins), so nothing can be concluded: report unknown, never a guess.
    result.passwordAuthentication = 'unknown';
    result.permitRootLogin = 'unknown';
    return result;
  }
  // OpenSSH defaults when unset.
  result.passwordAuthentication ??= 'yes';
  result.permitRootLogin ??= 'prohibit-password';
  return result;
}

export function hostFacts() {
  const mem = { totalBytes: os.totalmem(), freeBytes: os.freemem() };
  try {
    // MemAvailable is the meaningful "free" figure on Linux (freemem excludes reclaimable cache).
    const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
    if (m) mem.freeBytes = Number(m[1]) * 1024;
  } catch {
    /* non-Linux dev machine */
  }
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    os: osRelease() ?? `${os.type()} ${os.release()}`,
    kernel: os.release(),
    arch: os.arch(),
    cpuCount: os.cpus().length,
    loadAverage: os.loadavg(),
    uptimeSeconds: Math.floor(os.uptime()),
    memory: mem,
    nodeVersion: process.version,
  };
}
