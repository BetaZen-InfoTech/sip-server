import type { DiagTestDef } from '../catalog';
import { blocked, fail, fixOf, freshSnapshot, isOutcome, pass, warn } from './helpers';

const DAY = 86_400_000;

export const storageTests: DiagTestDef[] = [
  {
    id: 'storage.disk',
    category: 'storage',
    title: 'Disk space',
    critical: true,
    explanation: 'Recordings, the database and backups need free space; below 10 percent the server can stop recording.',
    async run(c) {
      const paths = ['/', '/var/lib/mongodb', '/var/spool/asterisk', '/var/lib/betazen-recordings'];
      const seen = new Map<string, { path: string; pct: number }>();
      for (const p of paths) {
        const d = await c.disk(p);
        if (!d || d.totalBytes === 0) continue;
        seen.set(`${d.totalBytes}:${d.freeBytes}`, { path: p, pct: (d.freeBytes / d.totalBytes) * 100 });
      }
      if (seen.size === 0) return warn('Disk usage could not be read.');
      const worst = [...seen.values()].sort((a, b) => a.pct - b.pct)[0]!;
      const text = `${worst.pct.toFixed(0)}% free on the volume holding ${worst.path}`;
      const fix = fixOf('Free space (old recordings, backups, logs) or enlarge the disk.', '#/calls', 'runbooks/recording');
      return worst.pct < 10 ? fail(text, fix) : worst.pct < 20 ? warn(text, fix) : pass(text);
    },
  },
  {
    id: 'storage.inodes',
    category: 'storage',
    title: 'Free inodes',
    critical: false,
    explanation: 'Millions of small files (recordings, logs) can exhaust inodes before disk space.',
    async run(c) {
      const s = await freshSnapshot(c);
      if (isOutcome(s)) return s;
      const bad = s.data.disks.filter((d) => d.inodesTotal && d.inodesFree !== null && (d.inodesFree / d.inodesTotal) * 100 < 10);
      return bad.length ? warn(`Low inodes on ${bad.map((d) => d.mount).join(', ')}`, fixOf('Remove old files on that volume.', '#/server')) : pass('at least 10% of inodes are free on every volume');
    },
  },
  {
    id: 'storage.database',
    category: 'storage',
    title: 'Database',
    critical: true,
    explanation: 'MongoDB must be reachable and support transactions (a replica set).',
    async run(c) {
      try {
        const info = await c.store.info();
        return info.transactions ? pass(`MongoDB ${info.version}, transactions available`) : fail('MongoDB runs without a replica set, so transactions are unavailable.', fixOf('Re-run the installer to convert to a replica set.', '#/server'));
      } catch (e) {
        return fail(`MongoDB did not answer: ${e instanceof Error ? e.message.slice(0, 100) : 'error'}`, fixOf('Check the mongod service.', '#/server'));
      }
    },
  },
  {
    id: 'storage.backup_recent',
    category: 'storage',
    title: 'Recent backup',
    critical: false,
    explanation: 'A successful backup in the last 24 hours, verified within 7 days.',
    async run(c) {
      const col = c.store.col<{ state: string; finished_at?: Date | null; started_at?: Date; verify?: { state: string; at: Date | null } }>('backup_jobs');
      const last = await col.find({ state: 'local_ok' } as never).sort({ finished_at: -1 }).limit(1).toArray();
      const fix = fixOf('Run a backup on the Backups page.', '#/backups', 'runbooks/backup-restore');
      if (!last[0]) return warn('No successful backup exists yet.', fix);
      const at = new Date(last[0].finished_at ?? last[0].started_at ?? 0).getTime();
      const age = c.now().getTime() - at;
      if (age > DAY) return fail(`The last successful backup is ${Math.round(age / 3_600_000)} hours old.`, fix);
      const ver = await col.find({ 'verify.state': 'ok' } as never).sort({ 'verify.at': -1 }).limit(1).toArray();
      const v = ver[0]?.verify?.at ? c.now().getTime() - new Date(ver[0].verify.at).getTime() : null;
      if (v === null || v > 7 * DAY) return warn('A backup exists but has not been verified in the last 7 days.', fixOf('Verify the latest backup on the Backups page.', '#/backups'));
      return pass('a backup succeeded in the last 24 hours and was verified recently');
    },
  },
  {
    id: 'storage.backup_offsite',
    category: 'storage',
    title: 'Off-site backup',
    critical: false,
    explanation: 'A copy stored off this server survives losing the server.',
    async run(c) {
      const s = await c.store.col<{ _id: string; value: unknown }>('server_settings').findOne({ _id: 'backup.offsite' } as never);
      return s?.value ? pass('off-site storage is configured') : blocked('No off-site storage is configured (needs S3-compatible storage credentials).', fixOf('Enter the storage details on the Backups page.', '#/backups', 'runbooks/backup-restore'));
    },
  },
  {
    id: 'storage.node_id',
    category: 'storage',
    title: 'Node identity',
    critical: false,
    explanation: 'The configured node id must equal the one stored in the database; a mismatch means the wrong database is connected.',
    async run(c) {
      const s = await c.store.col<{ _id: string; value: unknown }>('server_settings').findOne({ _id: 'node.id' } as never);
      const stored = typeof s?.value === 'string' ? s.value : null;
      return stored === c.configNodeId ? pass(`node id ${stored}`) : fail(`configured node id "${c.configNodeId}" differs from the database ("${stored ?? 'none'}")`, fixOf('Fix BETAZEN_NODE_ID in the service environment or restore the correct database.', '#/server'));
    },
  },
];
