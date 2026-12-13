import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { buildChannelsView } from '../../src/telephony/channels.service';
import { csvCell, normaliseNumber, parseCsv, rowsFromCsv } from '../../src/telephony/did-import';
import { renderAsterisk } from '../../src/telephony/asterisk-render';
import { prefillFromHandoff } from '../../src/telephony/trunk-from-handoff';
import { createTestStore, type TestStore } from '../support/mongo-db';

const OWNER = 'owner-1';
const noAgent = process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock';

const CARRIER = {
  vlanTag: null, customerIp: null, prefix: null, gateway: null, sipProxy: '203.0.113.10:5070', registrar: null, authType: 'ip',
  signallingCidrs: ['203.0.113.0/28'], mediaCidrs: ['203.0.113.64/26'], dns: [], codecs: ['alaw', 'g729', 'ulaw'], dtmf: 'rfc4733',
  didRange: null, cliRules: null, channels: 30, cps: 4, natPolicy: null, vpnPermission: 'approved', contact: null, reference: null,
};

describe('WP2: trunks from a carrier handoff, TLS, DID import/export, channels', () => {
  let db: TestStore;
  let ctx: AppContext;
  let envFile: string;
  const sip = () => ctx.sip;

  async function boot(withTlsHost: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'bz-wp2-'));
    envFile = join(dir, 'runtime.env');
    writeFileSync(envFile, withTlsHost ? 'META_SIP_TLS_HOST=sip-meta.example.com\n' : '');
    ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_RUNTIME_ENV_FILE: envFile }), {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      agentSocket: noAgent,
    });
  }
  beforeEach(async () => {
    db = await createTestStore();
    await boot(false);
  });
  afterEach(async () => db.close());

  async function handoff(over: Record<string, unknown> = {}, label = 'jio-office') {
    const id = randomUUID();
    const now = new Date();
    await db.col('carrier_handoffs').insertOne({
      _id: id, operator: 'jio', label, handoff_type: 'carrier_cloud_sip', local_vlan: null, carrier: { ...CARRIER, ...over }, carrier_reference: null,
      switch: null, router: null, transport_port: null, activated: false, activated_at: null, verified_at: null, last_diagnostic: null, created_at: now, updated_at: now,
    } as never);
    return id;
  }

  describe('trunk from handoff (SIP-01)', () => {
    it('pre-fills host, port, networks, supported codecs, dtmf, channels and cps; nothing is invented', async () => {
      const id = await handoff();
      const prev = await sip().handoffTrunkPreview(id);
      expect(prev.ok).toBe(true);
      expect(prev.prefill).toMatchObject({ operator: 'jio', authMode: 'ip', host: '203.0.113.10', port: 5070, matchCidrs: ['203.0.113.0/28'], codecs: ['alaw', 'ulaw'], dtmfMode: 'rfc4733', maxChannels: 30, maxCps: 4 });
      expect(prev.notes.join(' ')).toMatch(/g729/);
      const { trunk } = await sip().createTrunkFromHandoff(id, { name: 'jio-main' }, OWNER);
      expect(trunk).toMatchObject({ name: 'jio-main', host: '203.0.113.10', port: 5070, maxChannels: 30, maxCps: 4, handoffId: id, enabled: false, transport: 'udp' });
      expect(await db.col('audit_logs').countDocuments({ action: 'sip.trunk.created' })).toBe(1);
      expect((await sip().handoffTrunkPreview(id)).existingTrunks).toEqual(['jio-main']);
    });

    it('refuses when the carrier values are missing, the VPN is forbidden, or the handoff does not exist', async () => {
      const missing = await handoff({ sipProxy: null, channels: null, codecs: [], signallingCidrs: [] }, 'airtel-x');
      const r = await sip().handoffTrunkPreview(missing);
      expect(r.ok).toBe(false);
      expect(r.refusals.map((x) => x.path).sort()).toEqual(['carrier.channels', 'carrier.codecs', 'carrier.signallingCidrs', 'carrier.sipProxy']);
      await expect(sip().createTrunkFromHandoff(missing, { name: 'x-trunk' }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      const forbidden = await handoff({ vpnPermission: 'forbidden' }, 'bsnl-x');
      await expect(sip().createTrunkFromHandoff(forbidden, { name: 'b-trunk' }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      await expect(sip().createTrunkFromHandoff(randomUUID(), { name: 'c-trunk' }, OWNER)).rejects.toMatchObject({ code: 'not_found' });
      expect(await db.col('sip_trunks').countDocuments()).toBe(0);
      expect(prefillFromHandoff({ operator: 'other', carrier: { ...CARRIER, authType: null } as never }).refusals.map((x) => x.path)).toContain('carrier.authType');
    });

    it('a trunk from a handoff cannot be enabled once the carrier forbids the VPN; unknown body fields are refused', async () => {
      const id = await handoff();
      const { trunk } = await sip().createTrunkFromHandoff(id, { name: 'jio-main' }, OWNER);
      await expect(sip().createTrunkFromHandoff(id, { name: 'jio-2', host: '1.1.1.1' }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      await db.col('carrier_handoffs').updateOne({ _id: id as never }, { $set: { 'carrier.vpnPermission': 'forbidden' } });
      await expect(sip().updateTrunk(trunk.id, { enabled: true }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      expect((await sip().updateTrunk(trunk.id, { maxChannels: 12 }, OWNER)).trunk.enabled).toBe(false);
    });

    it('digest authentication needs the carrier login, like any registration trunk', async () => {
      const id = await handoff({ authType: 'digest', signallingCidrs: [] }, 'vi-x');
      await expect(sip().createTrunkFromHandoff(id, { name: 'vi-main' }, OWNER)).rejects.toThrow(/username/);
      const { trunk } = await sip().createTrunkFromHandoff(id, { name: 'vi-main', username: 'acct1', password: 'S3cret!pass' }, OWNER);
      expect(trunk).toMatchObject({ authMode: 'register', hasPassword: true });
      expect(JSON.stringify(trunk)).not.toContain('S3cret');
    });
  });

  describe('TLS trunk transport (SIP-01)', () => {
    const base = { name: 'tls-main', operator: 'generic', authMode: 'ip', host: '203.0.113.20', matchCidrs: ['203.0.113.16/28'], transport: 'tls', port: 5061 };

    it('is accepted by the model; port 5060 with TLS is refused', async () => {
      expect((await sip().createTrunk(base, OWNER)).trunk.transport).toBe('tls');
      await expect(sip().createTrunk({ ...base, name: 'tls-two', port: 5060 }, OWNER)).rejects.toThrow();
    });

    it('cannot be rendered without the installed SIP certificate; with it the TLS transport is rendered once', async () => {
      await sip().createTrunk(base, OWNER);
      await expect(sip().buildRenderInput(1)).rejects.toMatchObject({ code: 'invalid' });
      await boot(true);
      const input = await sip().buildRenderInput(1);
      expect(input.tlsTransport).toBe(true);
      const out = renderAsterisk(input).pjsip;
      expect(out.match(/\[transport-tls\]/g)).toHaveLength(1);
      expect(out).toContain('transport = transport-tls');
      expect(out).toContain('cert_file = /etc/asterisk/betazen-tls/fullchain.pem');
    });

    it('without a TLS trunk the output has no TLS transport (unchanged for existing installations)', async () => {
      await sip().createTrunk({ ...base, name: 'udp-main', transport: 'udp', port: 5060 }, OWNER);
      expect(renderAsterisk(await sip().buildRenderInput(1)).pjsip).not.toContain('transport-tls');
    });
  });

  describe('DID import and export (SIP-03)', () => {
    let trunkId: string;
    beforeEach(async () => {
      trunkId = (await sip().createTrunk({ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'] }, OWNER)).trunk.id;
    });

    it('normalises numbers', () => {
      expect(normaliseNumber('98765 43210')).toBe('+919876543210');
      expect(normaliseNumber('09876543210')).toBe('+919876543210');
      expect(normaliseNumber('919876543210')).toBe('+919876543210');
      expect(normaliseNumber('0091 98765-43210')).toBe('+919876543210');
      expect(normaliseNumber('+1 (415) 555-0100')).toBe('+14155550100');
      expect(normaliseNumber('12345')).toBeNull();
      expect(normaliseNumber('abc')).toBeNull();
    });

    it('dry run reports every row and writes nothing', async () => {
      await sip().createDid({ number: '+911140000001', trunkId }, OWNER);
      const other = (await sip().createTrunk({ name: 'airtel-main', operator: 'airtel', authMode: 'ip', host: '203.0.113.30', matchCidrs: ['203.0.113.30'] }, OWNER)).trunk.id;
      await sip().createDid({ number: '+911140000002', trunkId: other }, OWNER);
      const r = await sip().importDids({ trunkId, dryRun: true, rows: [{ number: '+911140000003' }, { number: '12345' }, { number: '+911140000001' }, { number: '+911140000002' }, { number: '+911140000003' }, { number: 'nope' }] }, OWNER);
      expect(r.results.map((x) => x.status)).toEqual(['create', 'invalid', 'exists_same_trunk', 'conflict', 'duplicate_in_file', 'invalid']);
      expect(r).toMatchObject({ dryRun: true, applied: false, created: 0, wouldCreate: 1 });
      expect(await db.col('did_numbers').countDocuments()).toBe(2);
    });

    it('writes all rows in one go, or nothing when a row is wrong (unless skipInvalid)', async () => {
      const bad = { trunkId, rows: [{ number: '+911140000010', label: 'Sales' }, { number: 'bad' }] };
      const blocked = await sip().importDids(bad, OWNER);
      expect(blocked).toMatchObject({ applied: false, blocked: true, created: 0 });
      expect(await db.col('did_numbers').countDocuments()).toBe(0);
      const ok = await sip().importDids({ ...bad, skipInvalid: true }, OWNER);
      expect(ok).toMatchObject({ applied: true, created: 1, blocked: false });
      expect(await db.col('did_numbers').findOne({ _id: '+911140000010' as never })).toMatchObject({ label: 'Sales', trunk_id: trunkId, enabled: true });
      expect(await db.col('audit_logs').countDocuments({ action: 'sip.did.imported' })).toBe(1);
      // a second run is idempotent: the number is already there
      expect(await sip().importDids({ trunkId, rows: [{ number: '+911140000010' }] }, OWNER)).toMatchObject({ applied: false, created: 0, counts: { exists_same_trunk: 1 } });
    });

    it('routes a row to an owner endpoint, but not to an application voice account', async () => {
      await sip().createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER);
      const r = await sip().importDids({ trunkId, csv: 'number,label,endpoint\n+911140000020,Front desk,alice\n+911140000021,,ghost\n' }, OWNER);
      expect(r.results.map((x) => x.status)).toEqual(['create', 'invalid']);
      expect((await db.col('did_numbers').findOne({ _id: '+911140000020' as never }))?.route_endpoint_id).not.toBeNull();
    });

    it('refuses oversize input and ambiguous input', async () => {
      await expect(sip().importDids({ trunkId, rows: Array.from({ length: 1001 }, (_, i) => ({ number: `+9111400${String(i).padStart(5, '0')}` })) }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      await expect(sip().importDids({ trunkId, rows: [{ number: '+911140000030' }], csv: 'x' }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      await expect(sip().importDids({ trunkId }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
      await expect(sip().importDids({ trunkId: randomUUID(), rows: [{ number: '+911140000030' }] }, OWNER)).rejects.toMatchObject({ code: 'not_found' });
    });

    it('reads CSV with quotes and without a header; exports a CSV that a spreadsheet cannot execute', async () => {
      expect(parseCsv('a,"b,c","d""e"\r\n1,2,3\r\n')).toEqual([['a', 'b,c', 'd"e'], ['1', '2', '3']]);
      expect(rowsFromCsv('+911140000040,"Main, line"\n09876543210').rows).toEqual([{ number: '+911140000040', label: 'Main, line' }, { number: '09876543210' }]);
      expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
      expect(csvCell('+919876543210')).toBe('+919876543210');
      await sip().importDids({ trunkId, rows: [{ number: '+911140000041', label: 'a@b' }] }, OWNER);
      const ex = await sip().exportDidsCsv();
      expect(ex).toMatchObject({ contentType: 'text/csv', count: 1 });
      expect(ex.csv.split('\r\n')[0]).toBe('number,trunk,endpoint,label,enabled');
      expect(ex.csv).toContain('+911140000041,jio-main,,a@b,yes');
    });
  });

  describe('channel pools (DB-05)', () => {
    it('reports trunk limits, own and default CPS and application usage from the runtime snapshot', async () => {
      await sip().createTrunk({ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'], maxChannels: 20, maxCps: 3 }, OWNER);
      await sip().createTrunk({ name: 'airtel-main', operator: 'airtel', authMode: 'ip', host: '203.0.113.30', matchCidrs: ['203.0.113.30'], maxChannels: 8 }, OWNER);
      const calls = {
        settings: ctx.calls.settings.bind(ctx.calls),
        channelsSnapshot: () => ({
          total: 7,
          trunks: { 'jio-main': { active: 5, inbound: 3, outbound: 1, reserved: 1, cpsLastSecond: 2 } },
          apps: { 'app-1': 2 },
        }),
      };
      const policies = { get: async () => ({ maxConcurrentCalls: 4 }) as never };
      const v = await buildChannelsView({ store: db, calls, policies, now: () => new Date('2026-12-14T00:00:00Z') });
      expect(v.global).toMatchObject({ inUse: 7, max: 100, cpsPerTrunkDefault: 5 });
      expect(v.trunks.find((t) => t.name === 'jio-main')).toMatchObject({ inUse: 5, limit: 20, utilisationPct: 25, reserved: 1, cps: { limit: 3, own: true, lastSecond: 2 } });
      expect(v.trunks.find((t) => t.name === 'airtel-main')).toMatchObject({ inUse: 0, limit: 8, cps: { limit: 5, own: false, lastSecond: 0 } });
      expect(v.apps).toEqual([{ appId: 'app-1', name: 'app-1', inUse: 2, quota: 4, utilisationPct: 50 }]);
    });

    it('the runtime snapshot of an idle runtime is empty', () => {
      expect(ctx.calls.channelsSnapshot()).toEqual({ total: 0, trunks: {}, apps: {} });
    });
  });
});
