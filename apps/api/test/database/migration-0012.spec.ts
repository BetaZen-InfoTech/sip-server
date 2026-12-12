import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { COLLECTIONS } from '../../src/database/mongo';
import { appRolePrivileges } from '../../src/database/roles';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

const NEW = ['network_discoveries', 'ip_allocations', 'net_changes', 'firewall_rules', 'vpn_interfaces', 'vpn_peers', 'hardware_devices', 'cable_links', 'carrier_handoffs', 'generated_artifacts'];
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const KEY = `${'A'.repeat(42)}A=`;

describe('0012_network_hw', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createEmptyTestStore();
    await migrate(store);
  });
  afterEach(async () => store.close());

  const redo = async () => {
    await store.db.collection('schema_migrations').deleteOne({ _id: '0012_network_hw' as never });
    return migrate(store);
  };
  const col = (n: string) => store.db.collection(n);
  const at = new Date();

  it('is registered after 0009 and applies twice without changing anything', async () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(ids).toContain('0012_network_hw');
    expect(ids.indexOf('0012_network_hw')).toBeGreaterThan(ids.indexOf('0009_ops_billing'));
    const again = await redo();
    expect(again.applied).toEqual(['0012_network_hw']);
    const names = (await store.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const n of NEW) expect(names).toContain(n);
    expect(await col('vpn_interfaces').countDocuments()).toBe(2);
  });

  it('seeds settings and VPN interfaces once and never overwrites the owner', async () => {
    const setting = (id: string) => col('server_settings').findOne({ _id: id as never });
    expect((await setting('network.settings'))?.value).toEqual({ rollbackSeconds: 300, poolCidr: '10.240.0.0/16' });
    expect((await setting('network.admin_access'))?.value).toEqual({ mode: 'open', allow: [] });
    expect(await col('vpn_interfaces').findOne({ _id: 'mgmt' as never })).toMatchObject({ ifname: 'wg-bzmgmt', listen_port: 51820, enabled: false, state: 'not_configured', revision: 0 });
    expect(await col('vpn_interfaces').findOne({ _id: 'office' as never })).toMatchObject({ ifname: 'wg-bzoffice', listen_port: 51821 });
    await col('server_settings').updateOne({ _id: 'network.admin_access' as never }, { $set: { value: { mode: 'restricted', allow: ['10.0.0.0/8'] } } });
    await col('vpn_interfaces').updateOne({ _id: 'mgmt' as never }, { $set: { enabled: true, listen_port: 51999, revision: 4 } });
    await redo();
    expect((await setting('network.admin_access'))?.value).toEqual({ mode: 'restricted', allow: ['10.0.0.0/8'] });
    expect(await col('vpn_interfaces').findOne({ _id: 'mgmt' as never })).toMatchObject({ enabled: true, listen_port: 51999, revision: 4 });
  });

  it('allocations: validator and unique active planned CIDR', async () => {
    const ok = { _id: U(1), cidr: '10.240.10.0/24', start: 167840256, end: 167840511, prefix: 24, purpose: 'mgmt_vpn', source: 'planned', label: 'x', state: 'active', created_at: at, updated_at: at, created_by: 'o' };
    await col('ip_allocations').insertOne(ok as never);
    await expect(col('ip_allocations').insertOne({ ...ok, _id: U(2) } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('ip_allocations').insertOne({ ...ok, _id: U(3), cidr: 'bad' } as never)).rejects.toThrow(/validation/i);
    await expect(col('ip_allocations').insertOne({ ...ok, _id: U(4), cidr: '10.1.0.0/16', purpose: 'nope' } as never)).rejects.toThrow(/validation/i);
    await expect(col('ip_allocations').insertOne({ ...ok, _id: U(5), cidr: '10.2.0.0/16', end: 5_000_000_000 } as never)).rejects.toThrow(/validation/i);
    // facts and released ranges may repeat
    await col('ip_allocations').insertOne({ ...ok, _id: U(6), source: 'observed', purpose: 'observed' } as never);
    await col('ip_allocations').insertOne({ ...ok, _id: U(7), state: 'released' } as never);
  });

  it('net_changes: one unsettled change at a time, enums enforced', async () => {
    const base = { kind: 'firewall', state: 'staging', summary: 's', preview: {}, spec_redacted: {}, spec_sha256: 'a'.repeat(64), rollback_seconds: 300, created_by: 'o', created_at: at, updated_at: at };
    await col('net_changes').insertOne({ ...base, _id: U(1), active_lock: true } as never);
    await expect(col('net_changes').insertOne({ ...base, _id: U(2), active_lock: true } as never)).rejects.toMatchObject({ code: 11000 });
    await col('net_changes').insertOne({ ...base, _id: U(3), state: 'committed' } as never);
    await col('net_changes').insertOne({ ...base, _id: U(4), state: 'rolled_back' } as never);
    await expect(col('net_changes').insertOne({ ...base, _id: U(5), kind: 'netplan' } as never)).rejects.toThrow(/validation/i);
    await expect(col('net_changes').insertOne({ ...base, _id: U(6), rollback_seconds: 5000 } as never)).rejects.toThrow(/validation/i);
    await expect(col('net_changes').insertOne({ ...base, _id: U(7), state: 'weird' } as never)).rejects.toThrow(/validation/i);
  });

  it('vpn peers: unique live address and key, revoked peers free them', async () => {
    const p = { _id: U(1), interface_id: 'mgmt', name: 'laptop', kind: 'owner_device', address: '10.240.10.2', address_num: 167840258, public_key: KEY, key_origin: 'peer_generated', state: 'active', live: true, created_at: at, updated_at: at };
    await col('vpn_peers').insertOne(p as never);
    await expect(col('vpn_peers').insertOne({ ...p, _id: U(2), public_key: `${'B'.repeat(42)}A=` } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('vpn_peers').insertOne({ ...p, _id: U(3), address: '10.240.10.3' } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('vpn_peers').insertOne({ ...p, _id: U(4), address: '10.240.10.4', public_key: 'short' } as never)).rejects.toThrow(/validation/i);
    await col('vpn_peers').updateOne({ _id: U(1) as never }, { $set: { state: 'revoked', revoked_at: at }, $unset: { live: '' } });
    await col('vpn_peers').insertOne({ ...p, _id: U(5) } as never);
    // the same address is allowed on the other interface
    await col('vpn_peers').insertOne({ ...p, _id: U(6), interface_id: 'office', kind: 'office_router', public_key: `${'C'.repeat(42)}A=` } as never);
  });

  it('hardware: unique labels, cables use each port once, carrier ports and VLANs unique', async () => {
    const dev = { kind: 'switch', model: 'crs326-24g-2s+rm', label: 'CRS326', os: 'routeros', ports: [], config: {}, created_at: at, updated_at: at };
    await col('hardware_devices').insertOne({ ...dev, _id: U(1) } as never);
    await expect(col('hardware_devices').insertOne({ ...dev, _id: U(2) } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('hardware_devices').insertOne({ ...dev, _id: U(3), label: '-bad label' } as never)).rejects.toThrow(/validation/i);
    await expect(col('hardware_devices').insertOne({ ...dev, _id: U(4), label: 'x', ports: Array(65).fill({}) } as never)).rejects.toThrow(/validation/i);

    const cable = { code: 'C01', ends: ['a:ether1', 'b:LAN1'], a: { device_id: 'a', port: 'ether1' }, b: { device_id: 'b', port: 'LAN1' }, cable: 'cat6', created_at: at, updated_at: at };
    await col('cable_links').insertOne({ ...cable, _id: U(1) } as never);
    await expect(col('cable_links').insertOne({ ...cable, _id: U(2), code: 'C02', ends: ['a:ether1', 'c:LAN2'] } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('cable_links').insertOne({ ...cable, _id: U(3), ends: ['x:1', 'y:2'] } as never)).rejects.toMatchObject({ code: 11000 }); // same code
    await expect(col('cable_links').insertOne({ ...cable, _id: U(4), code: 'X1', ends: ['q:1', 'r:2'] } as never)).rejects.toThrow(/validation/i);

    const ho = { operator: 'jio', label: 'JIO', handoff_type: 'ethernet_untagged', carrier: {}, activated: false, created_at: at, updated_at: at };
    await col('carrier_handoffs').insertOne({ ...ho, _id: U(1), local_vlan: 101, transport_port: 5071 } as never);
    await col('carrier_handoffs').insertOne({ ...ho, _id: U(2), label: 'A', local_vlan: null, transport_port: null } as never);
    await col('carrier_handoffs').insertOne({ ...ho, _id: U(3), label: 'B', local_vlan: null, transport_port: null } as never);
    await expect(col('carrier_handoffs').insertOne({ ...ho, _id: U(4), label: 'C', local_vlan: 101 } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('carrier_handoffs').insertOne({ ...ho, _id: U(5), label: 'D', transport_port: 5071 } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('carrier_handoffs').insertOne({ ...ho, _id: U(6), label: 'E', transport_port: 5080 } as never)).rejects.toThrow(/validation/i);
    await expect(col('carrier_handoffs').insertOne({ ...ho, _id: U(7), label: 'F', operator: 'telco' } as never)).rejects.toThrow(/validation/i);
  });

  it('firewall rules and artifacts: validators, TTL indexes and filename safety', async () => {
    const rule = { _id: U(1), key: 'allow|udp|9|192.0.2.0/24|-', action: 'allow', proto: 'udp', port: '9', from: '192.0.2.0/24', enabled: true, created_at: at, updated_at: at, created_by: 'o' };
    await col('firewall_rules').insertOne(rule as never);
    await expect(col('firewall_rules').insertOne({ ...rule, _id: U(2) } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(col('firewall_rules').insertOne({ ...rule, _id: U(3), key: 'k', port: '9; rm' } as never)).rejects.toThrow(/validation/i);
    const art = { kind: 'routeros_rsc', format: 'rsc', filename: 'crs326.rsc', title: 't', target: { kind: 'device' }, profile: {}, secret_bearing: false, source_hash: 'a'.repeat(64), created_by: 'o', created_at: at, expires_at: new Date(Date.now() + 1e6), download_count: 0 };
    await col('generated_artifacts').insertOne({ ...art, _id: U(1) } as never);
    await expect(col('generated_artifacts').insertOne({ ...art, _id: U(2), filename: '../etc/passwd' } as never)).rejects.toThrow(/validation/i);
    await expect(col('generated_artifacts').insertOne({ ...art, _id: U(3), format: 'exe' } as never)).rejects.toThrow(/validation/i);
    const idx = Object.fromEntries((await col('generated_artifacts').indexes()).map((i) => [i.name, i]));
    expect(idx.ttl_expiry).toMatchObject({ expireAfterSeconds: 0 });
    const ttl = (n: string) => col(n).indexes().then((l) => l.find((i) => i.expireAfterSeconds !== undefined));
    expect((await ttl('network_discoveries'))!.expireAfterSeconds).toBe(30 * 86400);
    expect((await ttl('net_changes'))!.expireAfterSeconds).toBe(180 * 86400);
    expect((await ttl('vpn_peers'))!.expireAfterSeconds).toBe(90 * 86400);
  });

  it('the service role covers the new collections', () => {
    for (const n of NEW) expect(COLLECTIONS).toContain(n);
    const privs = appRolePrivileges('db');
    for (const n of NEW) expect(privs.find((p) => p.resource.collection === n)!.actions).toEqual(['find', 'insert', 'update', 'remove']);
  });
});
