import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostMetricsReader, cpuRatio, parseMeminfo, parseNetDev, parseProcStat, readDisks } from '../../src/monitoring/host-metrics';

const STAT1 = 'cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 100 0 50 800 50 0 0 0 0 0\nintr 1\n';
const STAT2 = 'cpu  200 0 100 900 100 0 0 0 0 0\n';
const MEM = 'MemTotal:       16384000 kB\nMemFree:         1000000 kB\nMemAvailable:    8192000 kB\nSwapTotal:       2048000 kB\nSwapFree:        1024000 kB\n';
const NET = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 5000 10 0 0 0 0 0 0 5000 10 0 0 0 0 0 0
  eth0: 123456 100 0 0 0 0 0 0 654321 90 0 0 0 0 0 0
wg0: 42 1 0 0 0 0 0 0 84 2 0 0 0 0 0 0
`;

describe('host metric parsers', () => {
  it('computes the CPU busy ratio from two /proc/stat samples', () => {
    const a = parseProcStat(STAT1)!;
    const b = parseProcStat(STAT2)!;
    expect(a).toEqual({ idle: 850, total: 1000 });
    // dt = 300, idle delta = 150 -> busy 0.5
    expect(cpuRatio(a, b)).toBeCloseTo(0.5, 6);
    expect(cpuRatio(b, a)).toBeNull();
    expect(cpuRatio(a, a)).toBeNull();
    expect(parseProcStat('nothing here')).toBeNull();
  });

  it('parses /proc/meminfo in bytes and tolerates a missing swap', () => {
    expect(parseMeminfo(MEM)).toEqual({ total: 16384000 * 1024, available: 8192000 * 1024, swapUsed: 1024000 * 1024 });
    expect(parseMeminfo('MemTotal: 10 kB\nMemAvailable: 5 kB\n')).toEqual({ total: 10240, available: 5120, swapUsed: null });
    expect(parseMeminfo('MemTotal: 10 kB\n')).toBeNull();
  });

  it('parses /proc/net/dev without loopback', () => {
    expect(parseNetDev(NET)).toEqual([
      { iface: 'eth0', rx: 123456, tx: 654321 },
      { iface: 'wg0', rx: 42, tx: 84 },
    ]);
  });

  it('keeps at most eight interfaces', () => {
    const many = Array.from({ length: 12 }, (_, i) => `eth${i}: 1 1 0 0 0 0 0 0 2 1 0 0 0 0 0 0`).join('\n');
    expect(parseNetDev(many)).toHaveLength(8);
  });
});

describe('HostMetricsReader', () => {
  it('reads a temporary proc root; the first CPU sample is absent', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bz-proc-'));
    mkdirSync(join(root, 'net'));
    writeFileSync(join(root, 'stat'), STAT1);
    writeFileSync(join(root, 'meminfo'), MEM);
    writeFileSync(join(root, 'net', 'dev'), NET);
    const r = new HostMetricsReader(root);
    expect(await r.cpu()).toBeNull();
    writeFileSync(join(root, 'stat'), STAT2);
    expect(await r.cpu()).toBeCloseTo(0.5, 6);
    expect((await r.memory())?.available).toBe(8192000 * 1024);
    expect(await r.network()).toHaveLength(2);
  });

  it('returns nothing, never zeros, when the files are missing', async () => {
    const r = new HostMetricsReader(join(tmpdir(), 'bz-no-such-proc'));
    expect(await r.cpu()).toBeNull();
    expect(await r.memory()).toBeNull();
    expect(await r.network()).toEqual([]);
  });
});

describe('readDisks', () => {
  it('skips missing mounts and reports a filesystem reached twice once', async () => {
    const stat = (async (p: string) => {
      if (p === '/missing') throw new Error('ENOENT');
      return { blocks: 1000, bsize: 4096, bavail: 400, bfree: 450, type: 1 };
    }) as never;
    const out = await readDisks(['/', '/var/spool/asterisk/recording', '/missing'], stat);
    expect(out).toEqual([{ mount: '/', total: 4_096_000, free: 1_638_400 }]);
  });
});
