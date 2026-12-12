import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { JobService } from '../../src/jobs/job.service';
import { RtcError } from '../../src/rtc/contracts';
import { IceService } from '../../src/rtc/ice.service';
import { loadRtcEnv } from '../../src/rtc/rtc-model';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { startTurnStub, type TurnStub } from '../support/turn-stub';

const SECRET = 'ab'.repeat(32);
const NOW = new Date('2026-12-10T10:00:00Z');

let db: TestStore;
let dir: string;
let envFile: string;
const started: Array<jest.Mock> = [];

const writeEnv = (lines: Record<string, string>) =>
  writeFileSync(envFile, Object.entries(lines).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
const INSTALLED = { RTC_PUBLIC_IPV4: '203.0.113.7', TURN_SECRET: SECRET, TURN_ENABLED: '1', RTC_NAT_UNSUPPORTED: '0', TURN_RELAY_MIN: '49152', TURN_RELAY_MAX: '49999' };

function service(opts: ConstructorParameters<typeof IceService>[1] = {}) {
  const jobs = {
    start: jest.fn(async (op: string, params: unknown) => ({ _id: 'job-1', op, params })),
    onSuccess: jest.fn(),
  };
  started.push(jobs.start);
  const svc = new IceService({ store: db, audit: new AuditLog(db, () => NOW), jobs: jobs as unknown as JobService, now: () => NOW, runtimeEnvFile: envFile }, { cacheMs: 0, ...opts });
  return { svc, jobs };
}
const setActive = (value: unknown) => db.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings').updateOne({ _id: 'domains.active' }, { $set: { value, updated_at: new Date(), updated_by: 'system' } }, { upsert: true });

beforeEach(async () => {
  db = await createTestStore();
  dir = mkdtempSync(join(tmpdir(), 'bz-ice-'));
  envFile = join(dir, 'runtime.env');
});
afterEach(async () => db.close());

describe('runtime.env loading', () => {
  it('requires a valid public IPv4 and a 32+ hex secret, and is not installed behind NAT', () => {
    writeEnv(INSTALLED);
    expect(loadRtcEnv(envFile)).toMatchObject({ installed: true, turnEnabled: true, publicIpv4: '203.0.113.7', relayMin: 49152, relayMax: 49999, tlsHost: null });
    writeEnv({ ...INSTALLED, TURN_SECRET: 'short' });
    expect(loadRtcEnv(envFile).installed).toBe(false);
    writeEnv({ ...INSTALLED, RTC_PUBLIC_IPV4: '999.1.1.1' });
    expect(loadRtcEnv(envFile).installed).toBe(false);
    writeEnv({ ...INSTALLED, RTC_NAT_UNSUPPORTED: '1' });
    expect(loadRtcEnv(envFile)).toMatchObject({ installed: false, natUnsupported: true });
    writeEnv({ ...INSTALLED, TURN_TLS_HOST: 'not a host' });
    expect(loadRtcEnv(envFile).tlsHost).toBeNull();
    expect(loadRtcEnv(join(dir, 'missing.env')).installed).toBe(false);
  });
});

describe('IceService.issue', () => {
  it('issues time-limited REST credentials: HMAC-SHA1 over "<expiry>:<tag>" with the shared secret', async () => {
    writeEnv(INSTALLED);
    const { svc } = service();
    const g = await svc.issue({ kind: 'voice_account', id: 'va-uuid-1' });
    const turn = g.iceServers.find((s) => s.credential)!;
    const expiry = Math.floor(NOW.getTime() / 1000) + 14_400;
    expect(turn.username).toBe(`${expiry}:va-va-uuid-1`);
    expect(turn.credential).toBe(createHmac('sha1', SECRET).update(turn.username!).digest('base64'));
    expect(g.expiresAt).toBe(new Date(expiry * 1000).toISOString());
    expect(g.ttlSeconds).toBe(14_400);
    expect(g.iceTransportPolicy).toBe('all');
    // no TLS host: plain STUN + TURN on the public IPv4, no turns: URL
    expect(g.iceServers).toEqual([
      { urls: ['stun:203.0.113.7:3478'] },
      { urls: ['turn:203.0.113.7:3478?transport=udp', 'turn:203.0.113.7:3478?transport=tcp'], username: turn.username, credential: turn.credential },
    ]);
    // the secret itself never appears in the grant
    expect(JSON.stringify(g)).not.toContain(SECRET);
    const owner = await svc.issue({ kind: 'owner_endpoint', id: 'ep-1' });
    expect(owner.iceServers[1]!.username).toBe(`${expiry}:ep-ep-1`);
  });

  it('adds the turns: URL and uses the TLS host only when TURN_TLS_HOST is set', async () => {
    writeEnv({ ...INSTALLED, TURN_TLS_HOST: 'turn.example.com' });
    const g = await service().svc.issue({ kind: 'voice_account', id: 'x' });
    expect(g.iceServers[0]!.urls).toEqual(['stun:turn.example.com:3478']);
    expect(g.iceServers[2]!.urls).toEqual(['turns:turn.example.com:5349?transport=tcp']);
    expect(g.iceServers[2]!.credential).toBe(g.iceServers[1]!.credential);
  });

  it('follows the owner settings: TTL, forced relay, disabled', async () => {
    writeEnv(INSTALLED);
    const { svc } = service();
    await svc.updateSettings({ credentialTtlSeconds: 900, forceRelay: true }, 'owner-1');
    const g = await svc.issue({ kind: 'voice_account', id: 'x' });
    expect(g.ttlSeconds).toBe(900);
    expect(g.iceTransportPolicy).toBe('relay');
    expect(g.iceServers[1]!.username).toBe(`${Math.floor(NOW.getTime() / 1000) + 900}:va-x`);
    await svc.updateSettings({ enabled: false }, 'owner-1');
    expect(await svc.enabled()).toBe(false);
    await expect(svc.issue({ kind: 'voice_account', id: 'x' })).rejects.toMatchObject({ status: 503, code: 'webrtc_unavailable' });
  });

  it('validates settings and audits changes', async () => {
    writeEnv(INSTALLED);
    const { svc } = service();
    for (const bad of [{ credentialTtlSeconds: 899 }, { credentialTtlSeconds: 86_401 }, { credentialTtlSeconds: 1000.5 }, { forceRelay: 'yes' }, { extra: 1 }]) {
      await expect(svc.updateSettings(bad, 'owner-1')).rejects.toThrow();
    }
    expect(await svc.updateSettings({ credentialTtlSeconds: 86_400 }, 'owner-1')).toEqual({ enabled: true, credentialTtlSeconds: 86_400, forceRelay: false });
    const entry = await db.col<{ action: string; details: Record<string, unknown> }>('audit_logs').findOne({ action: 'rtc.settings.updated' });
    expect(entry?.details).toMatchObject({ changed: ['credentialTtlSeconds'], ttlSeconds: 86_400 });
  });

  it('is unavailable when not installed, behind NAT, or TURN is disabled in runtime.env', async () => {
    const { svc } = service();
    expect(await svc.enabled()).toBe(false); // no runtime.env at all
    await expect(svc.issue({ kind: 'voice_account', id: 'x' })).rejects.toBeInstanceOf(RtcError);
    writeEnv({ ...INSTALLED, RTC_NAT_UNSUPPORTED: '1' });
    expect(await svc.enabled()).toBe(false);
    writeEnv({ ...INSTALLED, TURN_ENABLED: '0' });
    expect(await svc.enabled()).toBe(false);
    writeEnv(INSTALLED);
    expect(await svc.enabled()).toBe(true);
  });
});

describe('IceService.wss', () => {
  it('uses the trusted API hostname when a production domain is active, else the IP with an untrusted certificate', async () => {
    writeEnv(INSTALLED);
    const { svc } = service();
    expect(await svc.wss()).toEqual({ url: 'wss://203.0.113.7/rtc/ws', domain: '203.0.113.7', certificateTrusted: false });
    await setActive({ adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: false });
    expect(await svc.wss()).toEqual({ url: 'wss://sip-api.example.com/rtc/ws', domain: 'sip-api.example.com', certificateTrusted: true });
    await setActive({ adminHost: 'sip-admin.example.com', apiHost: null, staging: false });
    expect((await svc.wss())?.url).toBe('wss://sip-admin.example.com/rtc/ws');
    // a staging certificate is not trusted by clients
    await setActive({ adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: true });
    expect(await svc.wss()).toMatchObject({ url: 'wss://203.0.113.7/rtc/ws', certificateTrusted: false });
  });

  it('is null without a public address or hostname', async () => {
    expect(await service().svc.wss()).toBeNull();
  });
});

describe('IceService.apply', () => {
  it('starts the rtc.apply job with validated parameters, and refuses when WebRTC is not installed', async () => {
    const { svc, jobs } = service();
    await expect(svc.apply({ enabled: true, relayMin: 49152, relayMax: 49999 }, 'owner-1')).rejects.toMatchObject({ status: 503, code: 'webrtc_unavailable' });
    writeEnv(INSTALLED);
    const job = await svc.apply({ enabled: true, relayMin: 49152, relayMax: 49999 }, 'owner-1');
    expect(job._id).toBe('job-1');
    expect(jobs.start).toHaveBeenCalledWith('rtc.apply', { enabled: true, relayMin: 49152, relayMax: 49999, userQuota: 4, maxKbps: 64, capacityMbps: 100 }, 'owner-1', {}); // the saved TURN quotas travel with every apply
    await expect(svc.apply({ enabled: true, relayMin: 10000, relayMax: 10200 }, 'owner-1')).rejects.toThrow();
    await expect(svc.apply({ enabled: true, relayMin: 5000, relayMax: 5100 }, 'owner-1')).rejects.toThrow();
    // disabling is allowed even when installed state is unknown
    writeEnv({});
    await expect(svc.apply({ enabled: false, relayMin: 49152, relayMax: 49999 }, 'owner-1')).resolves.toBeDefined();
  });

  it('records the applied configuration when the job succeeds', async () => {
    writeEnv(INSTALLED);
    const { svc } = service();
    const jobs = { onSuccess: jest.fn() };
    svc.registerJobHooks(jobs as unknown as JobService);
    expect(jobs.onSuccess).toHaveBeenCalledWith('rtc.apply', expect.any(Function));
    await jobs.onSuccess.mock.calls[0][1]({ _id: 'job-9', requested_by: 'owner-1', params: { enabled: true, relayMin: 50000, relayMax: 50200 } });
    expect((await svc.status()).turn.applied).toMatchObject({ enabled: true, relayMin: 50000, relayMax: 50200, jobId: 'job-9', at: NOW.toISOString() });
  });
});

describe('IceService.status and probe (real sockets)', () => {
  let stub: TurnStub;
  let wsSrv: ReturnType<typeof createServer>;
  let wss: WebSocketServer;
  beforeEach(async () => {
    stub = await startTurnStub({ secret: SECRET, now: () => NOW.getTime() });
    wsSrv = createServer();
    wss = new WebSocketServer({ server: wsSrv, handleProtocols: (p) => (p.has('sip') ? 'sip' : false) });
    await new Promise<void>((r) => wsSrv.listen(0, '127.0.0.1', r));
  });
  afterEach(async () => {
    wss.close();
    wsSrv.close();
    await stub.close();
  });

  it('reports not-run probes honestly before any check, then the real results', async () => {
    writeEnv(INSTALLED);
    const wsUrl = `ws://127.0.0.1:${(wsSrv.address() as AddressInfo).port}/ws`;
    const { svc } = service({ probe: { stunHost: '127.0.0.1', stunPort: stub.port, asteriskWsUrl: wsUrl, nginxWssUrl: wsUrl, timeoutMs: 1500 } });
    const before = await svc.status();
    expect(before).toMatchObject({ installed: true, enabled: true, natUnsupported: false, publicIpv4: '203.0.113.7' });
    expect(before.probes).toEqual({ at: null, stun: { ok: null, detail: 'not run yet', ms: null }, turnAllocate: { ok: null, detail: 'not run yet', ms: null }, asteriskWs: { ok: null, detail: 'not run yet', ms: null }, nginxWss: { ok: null, detail: 'not run yet', ms: null } });
    expect(before.turn).toMatchObject({ host: '203.0.113.7', ports: { udp: 3478, tcp: 3478, tls: null }, relayRange: { min: 49152, max: 49999 }, applied: null });
    const after = await svc.probe();
    expect(after.probes.at).toBe(NOW.toISOString());
    expect(after.probes.stun.ok).toBe(true);
    expect(after.probes.turnAllocate).toMatchObject({ ok: true });
    expect(after.probes.asteriskWs.ok).toBe(true);
    expect(after.probes.nginxWss.ok).toBe(true);
    expect(stub.stats.allocated).toBe(1); // the probe used a real credential and released it
    expect(stub.stats.released).toBe(1);
    // persisted
    expect((await svc.status()).probes.stun.ok).toBe(true);
  });

  it('shows failing probes as failures, and skips the TURN probes when WebRTC is not installed', async () => {
    writeEnv({ ...INSTALLED, TURN_SECRET: 'f'.repeat(64) }); // stub was started with another secret
    const wsUrl = `ws://127.0.0.1:${(wsSrv.address() as AddressInfo).port}/ws`;
    const { svc } = service({ probe: { stunHost: '127.0.0.1', stunPort: stub.port, asteriskWsUrl: 'ws://127.0.0.1:1/ws', nginxWssUrl: wsUrl, timeoutMs: 1000 } });
    const r = await svc.probe();
    expect(r.probes.stun.ok).toBe(true);
    expect(r.probes.turnAllocate.ok).toBe(false);
    expect(r.probes.asteriskWs.ok).toBe(false);
    expect(r.probes.nginxWss.ok).toBe(true);

    writeEnv({});
    const none = await service({ probe: { asteriskWsUrl: 'ws://127.0.0.1:1/ws', nginxWssUrl: 'ws://127.0.0.1:1/ws', timeoutMs: 500 } }).svc.probe();
    expect(none.installed).toBe(false);
    expect(none.probes.stun).toMatchObject({ ok: null });
    expect(none.probes.turnAllocate).toMatchObject({ ok: null });
  });

  it('counts enabled WebRTC endpoints from the SIP configuration', async () => {
    writeEnv(INSTALLED);
    const col = db.col<{ _id: string } & Record<string, unknown>>('sip_endpoints');
    const base = { display_name: 'x', codecs: ['ulaw'], max_contacts: 1, secret_id: 's', allowed_prefixes: [], created_at: new Date(), updated_at: new Date() };
    await col.insertMany([
      { ...base, _id: 'a', username: 'aaa', extension: '101', enabled: true, webrtc: true },
      { ...base, _id: 'b', username: 'bbb', extension: '102', enabled: true },
      { ...base, _id: 'c', username: 'ccc', extension: '103', enabled: false, webrtc: true },
    ]);
    const s = await service().svc.status();
    expect(s.asterisk).toEqual({ webrtcEndpoints: 1, wsTransportRendered: true });
  });
});
