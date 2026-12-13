import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

/**
 * Host measurements read from /proc and statfs. The parsers are pure functions; every reader
 * returns nothing when its source is missing (a metric that cannot be measured is absent,
 * never zero).
 */

export interface CpuTimes {
  idle: number;
  total: number;
}

/** First `cpu ` line of /proc/stat. */
export function parseProcStat(text: string): CpuTimes | null {
  const line = text.split('\n').find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  const f = line.trim().split(/\s+/).slice(1).map(Number);
  if (f.length < 4 || f.some((n) => !Number.isFinite(n))) return null;
  // user nice system idle iowait irq softirq steal (guest time is already inside user/nice)
  const idle = (f[3] ?? 0) + (f[4] ?? 0);
  const total = f.slice(0, 8).reduce((a, b) => a + b, 0);
  return { idle, total };
}

/** Busy share (0..1) between two samples; null when no time passed or the counters went backwards. */
export function cpuRatio(prev: CpuTimes, cur: CpuTimes): number | null {
  const dt = cur.total - prev.total;
  const di = cur.idle - prev.idle;
  if (dt <= 0 || di < 0) return null;
  return Math.min(1, Math.max(0, (dt - di) / dt));
}

export interface MemInfo {
  total: number;
  available: number;
  swapUsed: number | null;
}

/** /proc/meminfo values are in kB. */
export function parseMeminfo(text: string): MemInfo | null {
  const kb = (name: string): number | null => {
    const m = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = kb('MemTotal');
  const available = kb('MemAvailable');
  if (total === null || available === null) return null;
  const st = kb('SwapTotal');
  const sf = kb('SwapFree');
  return { total, available, swapUsed: st !== null && sf !== null ? Math.max(0, st - sf) : null };
}

export interface NetCounters {
  iface: string;
  rx: number;
  tx: number;
}

/** /proc/net/dev without the loopback interface, at most 8 interfaces. */
export function parseNetDev(text: string): NetCounters[] {
  const out: NetCounters[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z0-9._@-]{1,32}):\s*(.*)$/.exec(line);
    if (!m || m[1] === 'lo') continue;
    const f = m[2]!.trim().split(/\s+/).map(Number);
    if (f.length < 9 || !Number.isFinite(f[0]) || !Number.isFinite(f[8])) continue;
    out.push({ iface: m[1]!, rx: f[0]!, tx: f[8]! });
    if (out.length >= 8) break;
  }
  return out;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

export class HostMetricsReader {
  private prevCpu: CpuTimes | null = null;
  constructor(private readonly procRoot = '/proc') {}

  /** CPU busy ratio since the previous call; the first call has nothing to compare and returns null. */
  async cpu(): Promise<number | null> {
    const text = await readText(join(this.procRoot, 'stat'));
    const cur = text ? parseProcStat(text) : null;
    if (!cur) return null;
    const prev = this.prevCpu;
    this.prevCpu = cur;
    return prev ? cpuRatio(prev, cur) : null;
  }

  async memory(): Promise<MemInfo | null> {
    const text = await readText(join(this.procRoot, 'meminfo'));
    return text ? parseMeminfo(text) : null;
  }

  async network(): Promise<NetCounters[]> {
    const text = await readText(join(this.procRoot, 'net', 'dev'));
    return text ? parseNetDev(text) : [];
  }

  load(): { l1: number; l5: number; l15: number } | null {
    const [l1, l5, l15] = os.loadavg();
    // Windows reports zeros: not a measurement.
    if (process.platform === 'win32') return null;
    return { l1: l1!, l5: l5!, l15: l15! };
  }

  uptime(): number {
    return os.uptime();
  }
}

export interface DiskSample {
  mount: string;
  total: number;
  free: number;
}

/** Candidate mounts (design 4.1). Missing paths are skipped; filesystems seen twice are reported once. */
export const DISK_MOUNTS = ['/', '/var/spool/asterisk/recording', '/var/lib/betazen-recordings', '/var/lib/betazen-backups', '/var/lib/mongodb'] as const;

export async function readDisks(mounts: readonly string[] = DISK_MOUNTS, stat: typeof statfs = statfs): Promise<DiskSample[]> {
  const out: DiskSample[] = [];
  const seen = new Set<string>();
  for (const mount of mounts) {
    try {
      const s = await stat(mount);
      const total = Number(s.blocks) * Number(s.bsize);
      const free = Number(s.bavail) * Number(s.bsize);
      if (!Number.isFinite(total) || total <= 0) continue;
      // Same size and same free blocks on the same fs type: the same filesystem reached by a second path.
      const sig = `${s.type}:${s.blocks}:${s.bfree}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({ mount, total, free });
    } catch {
      /* not present on this host */
    }
  }
  return out;
}
