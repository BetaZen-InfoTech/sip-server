import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobDoc, JobService } from '../../src/jobs/job.service';
import { AuditLog } from '../../src/security/audit-log';
import { ServerDiscoveryService } from '../../src/server/discovery.service';
import { createTestStore, type TestStore } from '../support/mongo-db';

const at = '2026-12-10T10:00:00.000Z';
const file = () => ({
  v: 1, at,
  os: { prettyName: 'Ubuntu 24.04', id: 'ubuntu', versionId: '24.04', kernel: '6.8', arch: 'x86_64', virtualization: 'kvm' },
  cpu: { model: 'x', cores: 2, threads: 2 },
  memory: { totalBytes: 4e9, availableBytes: 2e9, swapTotalBytes: 0, swapFreeBytes: 0 },
  disks: [], interfaces: [],
  listening: [{ proto: 'tcp', address: '0.0.0.0', port: 27017, process: 'mongod', pid: 5, user: 'mongodb' }],
  time: { ntpSynchronized: true, ntpService: 'systemd-timesyncd', timezone: 'UTC' },
  services: [], versions: { asterisk: '22.1', nginx: null, mongod: null, redis: null, node: null, coturn: null, openssl: null, openssh: null, certbot: null, ufw: null },
  rebootRequired: false, pendingUpdates: 0, firewall: { active: true, defaultIncoming: 'deny' },
});

describe('ServerDiscoveryService', () => {
  let store: TestStore;
  let dir: string;
  let svc: ServerDiscoveryService;
  const started: string[] = [];
  const jobs = { onSuccess: () => undefined, onFailure: () => undefined, async start(op: string) { started.push(op); return { _id: randomUUID(), op } as unknown as JobDoc; } } as unknown as JobService;

  beforeEach(async () => {
    store = await createTestStore();
    dir = mkdtempSync(join(tmpdir(), 'bz-disc-'));
    mkdirSync(join(dir, 'p15'));
    svc = new ServerDiscoveryService({
      store, audit: new AuditLog(store, () => new Date(at)), jobs, nodeId: 'n', opsDir: dir, runtimeEnvFile: join(dir, 'runtime.env'),
      procRoot: join(dir, 'proc'), passwdFile: join(dir, 'passwd'), now: () => new Date(at),
      exposureContext: async () => ({ trunks: 0, endpoints: 0, turnEnabled: false, wireguard: false, rtpRange: [10000, 20000] }),
      timedatectl: async () => ({ ntp: true, service: 'systemd-timesyncd', timezone: 'UTC' }),
      listSockets: async () => [],
      log: () => undefined,
    });
  });
  afterEach(async () => store.close());

  it('starts a discovery job and has no snapshot before it ran', async () => {
    expect(await svc.snapshot()).toBeNull();
    await svc.startDiscovery('owner', {});
    expect(started).toEqual(['system.discover']);
  });

  it('ingests a valid helper file and rejects a missing or invalid one', async () => {
    await expect(svc.ingest({ _id: 'j' } as JobDoc)).rejects.toThrow(/no valid discovery file/);
    writeFileSync(join(dir, 'p15', 'discovery.json'), JSON.stringify({ ...file(), cpu: { model: null, cores: 0, threads: 1 } }));
    await expect(svc.ingest({ _id: 'j' } as JobDoc)).rejects.toThrow();
    writeFileSync(join(dir, 'p15', 'discovery.json'), JSON.stringify(file()));
    await svc.ingest({ _id: 'j2' } as JobDoc);
    const s = await svc.snapshot();
    expect(s?.jobId).toBe('j2');
    expect(s?.data.os.prettyName).toBe('Ubuntu 24.04');
  });

  it('overview marks a public MongoDB listener as unexpected', async () => {
    writeFileSync(join(dir, 'p15', 'discovery.json'), JSON.stringify(file()));
    await svc.ingest({ _id: 'j3' } as JobDoc);
    const o = await svc.overview();
    const json = JSON.stringify(o);
    expect(json).toContain('27017');
    expect(json).toContain('"expected":false');
  });
});
