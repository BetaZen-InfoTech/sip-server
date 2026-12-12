import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';
import type { RequestMeta } from '../auth/owner-auth.service';
import type { Store } from '../database/mongo';
import type { JobDoc, JobService } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { diskUsage, hostFacts } from '../system/system-info';
import { ALLOWED_UNITS, UNIT_ACTIONS, type AllowedUnit, type ServiceAction } from '../agent/ops-p15';
import { classifyListeners, DEFAULT_RTP_RANGE, type ExposureContext, type ListenerView } from './exposure';
import { readDiscoveryFile, readRebootFile, type DiscoveryFile } from './ops-files';
import { serviceStates, type ServiceState } from '../system/system-info';
import { statfs } from 'node:fs/promises';

const execFileP = promisify(execFile);

export interface ServiceView {
  unit: AllowedUnit;
  label: string;
  state: ServiceState;
  enabled: boolean | null;
  version: string | null;
  actions: ServiceAction[];
  impact: string;
}
export interface ServerOverview {
  nodeId: string;
  generatedAt: string;
  host: { hostname: string; os: string; kernel: string; arch: string; cpuCount: number; cpuModel: string | null; loadAverage: number[]; uptimeSeconds: number; memory: { totalBytes: number; availableBytes: number }; swap: { totalBytes: number; freeBytes: number } | null };
  disks: { mount: string; fs: string | null; totalBytes: number; freeBytes: number; usedPercent: number; inodesFreePercent: number | null }[];
  time: { ntpSynchronized: boolean | null; ntpService: string | null; timezone: string | null; source: 'timedatectl' | 'snapshot' | 'unavailable' };
  services: ServiceView[];
  listening: ListenerView[];
  listeningSource: 'snapshot' | 'unprivileged';
  processes: { pid: number; name: string; rssBytes: number; cpuSeconds: number; user: string | null }[];
  versions: DiscoveryFile['versions'] | null;
  rebootRequired: boolean | null;
  pendingUpdates: number | null;
  snapshot: { at: string; ageSeconds: number; jobId: string | null } | null;
  reboot: { scheduledFor: string | null; jobId: string | null };
}

export interface SnapshotDoc {
  _id: string;
  at: Date;
  source: 'helper';
  data: DiscoveryFile;
  node_id: string;
  job_id: string | null;
}

export interface DiscoveryDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  nodeId: string;
  opsDir: string;
  runtimeEnvFile: string;
  /** Tests: /proc and /etc/passwd locations. */
  procRoot?: string;
  passwdFile?: string;
  now: () => Date;
  exposureContext: () => Promise<ExposureContext>;
  /** Tests: replaces the timedatectl call. */
  timedatectl?: () => Promise<{ ntp: boolean | null; service: string | null; timezone: string | null } | null>;
  /** Tests: replaces the unprivileged `ss` call. */
  listSockets?: () => Promise<DiscoveryFile['listening'] | null>;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

const SERVICE_META: Record<AllowedUnit, { label: string; impact: string; version?: keyof DiscoveryFile['versions'] }> = {
  asterisk: { label: 'Asterisk (SIP and media)', impact: 'Restarting or stopping Asterisk drops every active call. Reload keeps calls.', version: 'asterisk' },
  nginx: { label: 'Nginx (web and API entry point)', impact: 'Restart briefly interrupts the panel and the application API. The configuration is tested first; there is no stop.', version: 'nginx' },
  coturn: { label: 'coturn (WebRTC media relay)', impact: 'Restart interrupts WebRTC calls that use the relay. Enable or disable TURN on the WebRTC page.', version: 'coturn' },
  fail2ban: { label: 'fail2ban (brute-force bans)', impact: 'No effect on calls; bans are re-read from the log.' },
  'redis-server': { label: 'Redis', impact: 'Short interruption of cached state.', version: 'redis' },
  'betazen-api': { label: 'BetaZen API (this panel)', impact: 'The panel reconnects after about 5 seconds; running calls are not affected, the call runtime reconnects to Asterisk.' },
  'systemd-timesyncd': { label: 'Time synchronisation', impact: 'No effect on calls.' },
};

export class ServerDiscoveryService {
  constructor(private readonly d: DiscoveryDeps) {}

  private snaps() {
    return this.d.store.col<SnapshotDoc>('discovery_snapshots');
  }

  async snapshot(): Promise<{ at: string; jobId: string | null; data: DiscoveryFile } | null> {
    const s = await this.snaps().findOne({}, { sort: { at: -1 } });
    return s ? { at: s.at.toISOString(), jobId: s.job_id, data: s.data } : null;
  }

  async startDiscovery(actorId: string, meta: RequestMeta): Promise<JobDoc> {
    return this.d.jobs.start('system.discover', {}, actorId, meta);
  }

  /** Called when a system.discover job succeeded: ingests the helper's file as a snapshot. */
  async ingest(job: JobDoc): Promise<void> {
    const file = await readDiscoveryFile(this.d.opsDir);
    if (!file) throw new Error('the helper reported success but wrote no valid discovery file');
    await this.snaps().insertOne({ _id: randomUUID(), at: new Date(file.at), source: 'helper', data: file, node_id: this.d.nodeId, job_id: job._id });
  }

  async overview(): Promise<ServerOverview> {
    const [snap, units, calls] = await Promise.all([this.snapshot(), serviceStates(ALLOWED_UNITS), this.d.exposureContext()]);
    const facts = hostFacts();
    const data = snap?.data ?? null;
    const now = this.d.now();
    const time = await this.timeInfo(data);
    const disks = await this.disks();
    const turnOn = this.turnEnabled();
    const services: ServiceView[] = ALLOWED_UNITS.map((unit) => {
      const m = SERVICE_META[unit];
      const fromSnap = data?.services.find((s) => s.unit === unit);
      const actions = UNIT_ACTIONS[unit].filter((a) => unit !== 'coturn' || turnOn);
      return {
        unit,
        label: m.label,
        state: units[unit] ?? 'unknown',
        enabled: fromSnap?.enabled ? ['enabled', 'static', 'alias', 'enabled-runtime'].includes(fromSnap.enabled) : null,
        version: m.version && data ? (data.versions[m.version] ?? null) : null,
        actions: [...actions],
        impact: unit === 'coturn' && !turnOn ? 'TURN is switched off; enable it on the WebRTC page first.' : m.impact,
      };
    });
    let listeningSource: 'snapshot' | 'unprivileged' = 'unprivileged';
    let sockets: DiscoveryFile['listening'] = [];
    if (data) {
      listeningSource = 'snapshot';
      sockets = data.listening;
    } else {
      sockets = (await (this.d.listSockets ?? defaultSockets)()) ?? [];
    }
    const reboot = await readRebootFile(this.d.opsDir);
    const rebootSetting = await this.d.store.col<{ _id: string; value: { jobId?: string | null } }>('server_settings').findOne({ _id: 'server.reboot' });
    return {
      nodeId: this.d.nodeId,
      generatedAt: now.toISOString(),
      host: {
        hostname: facts.hostname,
        os: data?.os.prettyName ?? facts.os,
        kernel: data?.os.kernel ?? facts.kernel,
        arch: data?.os.arch ?? facts.arch,
        cpuCount: facts.cpuCount,
        cpuModel: data?.cpu.model ?? cpuModelLocal(),
        loadAverage: facts.loadAverage,
        uptimeSeconds: facts.uptimeSeconds,
        memory: { totalBytes: facts.memory.totalBytes, availableBytes: facts.memory.freeBytes },
        swap: data ? { totalBytes: data.memory.swapTotalBytes, freeBytes: data.memory.swapFreeBytes } : swapLocal(),
      },
      disks,
      time,
      services,
      listening: classifyListeners(sockets, calls),
      listeningSource,
      processes: this.processes(),
      versions: data?.versions ?? null,
      rebootRequired: data?.rebootRequired ?? null,
      pendingUpdates: data?.pendingUpdates ?? null,
      snapshot: snap ? { at: snap.at, ageSeconds: Math.max(0, Math.floor((now.getTime() - Date.parse(snap.at)) / 1000)), jobId: snap.jobId } : null,
      reboot: { scheduledFor: reboot?.scheduledFor && Date.parse(reboot.scheduledFor) > now.getTime() ? reboot.scheduledFor : null, jobId: rebootSetting?.value?.jobId ?? null },
    };
  }

  private turnEnabled(): boolean {
    try {
      return /^TURN_ENABLED=1$/m.test(readFileSync(this.d.runtimeEnvFile, 'utf8'));
    } catch {
      return false;
    }
  }

  private async timeInfo(data: DiscoveryFile | null): Promise<ServerOverview['time']> {
    try {
      const t = await (this.d.timedatectl ?? defaultTimedatectl)();
      if (t) return { ntpSynchronized: t.ntp, ntpService: t.service ?? data?.time.ntpService ?? null, timezone: t.timezone, source: 'timedatectl' };
    } catch {
      /* fall through */
    }
    if (data) return { ...data.time, source: 'snapshot' };
    return { ntpSynchronized: null, ntpService: null, timezone: null, source: 'unavailable' };
  }

  private async disks(): Promise<ServerOverview['disks']> {
    const out: ServerOverview['disks'] = [];
    const seen = new Set<number>();
    for (const path of ['/', '/var', '/var/lib/mongodb', '/var/spool/asterisk']) {
      try {
        const [st, fs] = await Promise.all([stat(path), statfs(path)]);
        if (seen.has(st.dev)) continue;
        seen.add(st.dev);
        const total = fs.blocks * fs.bsize;
        const free = fs.bavail * fs.bsize;
        out.push({ mount: path, fs: null, totalBytes: total, freeBytes: free, usedPercent: total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : 0, inodesFreePercent: fs.files > 0 ? Math.round((fs.ffree / fs.files) * 1000) / 10 : null });
      } catch {
        /* path missing on this host */
      }
    }
    if (out.length === 0) {
      const u = await diskUsage('/');
      if (u) out.push({ mount: '/', fs: null, totalBytes: u.totalBytes, freeBytes: u.freeBytes, usedPercent: u.totalBytes > 0 ? Math.round(((u.totalBytes - u.freeBytes) / u.totalBytes) * 1000) / 10 : 0, inodesFreePercent: null });
    }
    return out;
  }

  /** The 20 processes with the largest resident memory, from /proc (no privileges needed). */
  private processes(): ServerOverview['processes'] {
    const root = this.d.procRoot ?? '/proc';
    const users = readPasswd(this.d.passwdFile ?? '/etc/passwd');
    const out: ServerOverview['processes'] = [];
    let names: string[];
    try {
      names = readdirSync(root).filter((n) => /^[0-9]{1,8}$/.test(n));
    } catch {
      return [];
    }
    for (const pid of names.slice(0, 5000)) {
      try {
        const stat = readFileSync(join(root, pid, 'stat'), 'utf8');
        const open = stat.indexOf('(');
        const close = stat.lastIndexOf(')');
        if (open < 0 || close < open) continue;
        const name = stat.slice(open + 1, close).slice(0, 40);
        const f = stat.slice(close + 2).split(' ');
        const utime = Number(f[11]);
        const stime = Number(f[12]);
        const rss = Number(f[21]);
        if (![utime, stime, rss].every(Number.isFinite)) continue;
        let uid: number | null = null;
        try {
          const m = /^Uid:\s+(\d+)/m.exec(readFileSync(join(root, pid, 'status'), 'utf8'));
          uid = m ? Number(m[1]) : null;
        } catch {
          /* process ended */
        }
        out.push({ pid: Number(pid), name, rssBytes: Math.max(0, rss) * 4096, cpuSeconds: Math.round(((utime + stime) / 100) * 10) / 10, user: uid === null ? null : (users.get(uid) ?? String(uid)) });
      } catch {
        /* process ended while reading */
      }
    }
    return out.sort((a, b) => b.rssBytes - a.rssBytes).slice(0, 20);
  }
}

function readPasswd(file: string): Map<number, string> {
  const m = new Map<number, string>();
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const p = line.split(':');
      if (p.length >= 3 && /^\d+$/.test(p[2]!) && !m.has(Number(p[2]))) m.set(Number(p[2]), p[0]!);
    }
  } catch {
    /* no passwd file (non-Linux dev machine) */
  }
  return m;
}

function cpuModelLocal(): string | null {
  try {
    return /^model name\s*:\s*(.+)$/m.exec(readFileSync('/proc/cpuinfo', 'utf8'))?.[1]?.slice(0, 120) ?? null;
  } catch {
    return null;
  }
}
function swapLocal(): { totalBytes: number; freeBytes: number } | null {
  try {
    const t = /^SwapTotal:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
    const f = /^SwapFree:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
    return t && f ? { totalBytes: Number(t[1]) * 1024, freeBytes: Number(f[1]) * 1024 } : null;
  } catch {
    return null;
  }
}

async function defaultTimedatectl() {
  const { stdout } = await execFileP('timedatectl', ['show', '-p', 'NTPSynchronized', '-p', 'NTP', '-p', 'Timezone'], { timeout: 3000 });
  const kv = Object.fromEntries(stdout.split('\n').map((l) => l.split('=') as [string, string]).filter((p) => p.length === 2));
  return { ntp: kv.NTPSynchronized === 'yes' ? true : kv.NTPSynchronized === 'no' ? false : null, service: null, timezone: kv.Timezone || null };
}

/** Listening sockets without process names (an unprivileged `ss`). */
async function defaultSockets(): Promise<DiscoveryFile['listening'] | null> {
  try {
    const { stdout } = await execFileP('ss', ['-H', '-tuln'], { timeout: 3000, maxBuffer: 2_000_000 });
    const out: DiscoveryFile['listening'] = [];
    for (const line of stdout.split('\n')) {
      const p = line.trim().split(/\s+/);
      if ((p[0] !== 'tcp' && p[0] !== 'udp') || !p[4]) continue;
      const i = p[4].lastIndexOf(':');
      const port = Number(p[4].slice(i + 1));
      if (!Number.isInteger(port)) continue;
      out.push({ proto: p[0], address: p[4].slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, ''), port, process: null, pid: null, user: null });
      if (out.length >= 500) break;
    }
    return out;
  } catch {
    return null;
  }
}

export { DEFAULT_RTP_RANGE };
export async function readFileMaybe(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}
