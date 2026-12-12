import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs the real pure functions of deploy/bz-helper (extracted between the BEGIN/END markers) in bash:
 * the validators always, the jq/awk renderers when jq is installed. Skipped without bash.
 */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const hasJq = hasBash && spawnSync('bash', ['-c', 'command -v jq >/dev/null']).status === 0;
const d = hasBash ? describe : describe.skip;
const dj = hasJq ? describe : describe.skip;

const src = readFileSync(HELPER, 'utf8');
const block = (name: string) => {
  const a = src.indexOf(`# --- BEGIN network ${name}`);
  const b = src.indexOf(`# --- END network ${name}`);
  expect(a).toBeGreaterThan(0);
  expect(b).toBeGreaterThan(a);
  return src.slice(a, b);
};

const dir = mkdtempSync(join(tmpdir(), 'bz-net-'));
if (hasBash) {
  writeFileSync(join(dir, 'validators.sh'), block('validators'), { mode: 0o644 });
  writeFileSync(join(dir, 'renderers.sh'), block('renderers'));
}
const sh = (script: string, stdin?: string) => spawnSync('bash', ['-c', `set -u; . ./validators.sh; . ./renderers.sh; ${script}`], { cwd: dir, encoding: 'utf8', input: stdin });
const ok = (fn: string) => sh(fn).status === 0;

d('bz-helper network validators', () => {
  it('valid_ipv4 is strict', () => {
    for (const v of ['10.0.0.1', '0.0.0.0', '255.255.255.255']) expect(ok(`valid_ipv4 ${v}`)).toBe(true);
    for (const v of ['10.0.0.256', '10.0.0.01', '10.0.0', '10.0.0.1.1', '1e1.0.0.1', "'10.0.0.1;id'", "''"]) expect(ok(`valid_ipv4 ${v}`)).toBe(false);
  });

  it('valid_cidr_strict needs zero host bits', () => {
    for (const v of ['10.240.10.0/24', '0.0.0.0/0', '10.0.0.5/32', '203.0.113.0/28']) expect(ok(`valid_cidr_strict ${v}`)).toBe(true);
    for (const v of ['10.240.10.1/24', '10.0.0.0/33', '10.0.0.0', '10.0.0.0/08', '10.0.0.0/', '10.0.0.0/24/1']) expect(ok(`valid_cidr_strict ${v}`)).toBe(false);
  });

  it('cidr_contains and cidr_overlaps', () => {
    expect(ok('cidr_contains 10.0.0.0/8 10.1.2.3')).toBe(true);
    expect(ok('cidr_contains 10.0.0.0/24 10.0.1.1')).toBe(false);
    expect(ok('cidr_contains 10.0.0.0/24 10.0.0.0/16')).toBe(false);
    expect(ok('cidr_contains 0.0.0.0/0 203.0.113.9')).toBe(true);
    expect(ok('cidr_overlaps 10.0.0.0/24 10.0.0.128/25')).toBe(true);
    expect(ok('cidr_overlaps 10.0.0.0/25 10.0.0.128/25')).toBe(false);
    expect(ok('cidr_overlaps 192.168.0.0/16 10.0.0.0/8')).toBe(false);
  });

  it('valid_wg_key, valid_bz_ifname, valid_port_spec, valid_uuid, valid_hex64', () => {
    expect(ok(`valid_wg_key ${'A'.repeat(42)}A=`)).toBe(true);
    expect(ok(`valid_wg_key ${'A'.repeat(44)}=`)).toBe(false);
    expect(ok(`valid_wg_key ${'A'.repeat(42)}B=`)).toBe(false);
    expect(ok('valid_wg_key short')).toBe(false);
    expect(ok('valid_bz_ifname wg-bzmgmt') && ok('valid_bz_ifname wg-bzoffice')).toBe(true);
    for (const v of ['wg0', 'eth0', "'wg-bzmgmt;id'", 'wg-bz']) expect(ok(`valid_bz_ifname ${v}`)).toBe(false);
    for (const v of ['22', '5071:5079', '1:65535']) expect(ok(`valid_port_spec ${v}`)).toBe(true);
    for (const v of ['0', '65536', '2000:1000', 'abc', '80:', '1:2:3', '100000']) expect(ok(`valid_port_spec ${v}`)).toBe(false);
    expect(ok('valid_uuid 123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(ok('valid_uuid 123e4567-e89b-12d3-a456')).toBe(false);
    expect(ok(`valid_hex64 ${'a'.repeat(64)}`)).toBe(true);
    expect(ok(`valid_hex64 ${'g'.repeat(64)}`)).toBe(false);
  });

  it('port_spec_intersects', () => {
    expect(ok('port_spec_intersects 10000:20000 5060 5060')).toBe(false);
    expect(ok('port_spec_intersects 4000:6000 5060 5060')).toBe(true);
    expect(ok('port_spec_intersects 5060 5060 5060')).toBe(true);
    expect(ok('port_spec_intersects 5071:5079 5060 5061')).toBe(false);
  });

  it('the helper dispatches every Phase 5 operation and stays LF-only', () => {
    for (const op of ['net-discover', 'net-route-get', 'net-ping', 'fw-inspect', 'vpn-status', 'net-stage', 'net-confirm', 'net-rollback', 'net-rollback-run']) expect(src).toContain(`  ${op}) op_`);
    expect(src.includes('\r')).toBe(false);
    // the rollback timer entry is internal: it must refuse sudo
    expect(/op_net_rollback_run\(\) \{\n  refuse_sudo/.test(src)).toBe(true);
    // no wg showconf, no key material reads
    expect(/wg showconf|cat "\$WG_KEYS|cat "\$WG_DIR\/betazen-server\.key/.test(src)).toBe(false);
  });
});

dj('bz-helper network renderers', () => {
  const KEY = `${'A'.repeat(42)}A=`;
  const spec = {
    v: 1,
    interfaces: [
      { name: 'wg-bzmgmt', enabled: true, address: '10.240.10.1/24', listenPort: 51820, mtu: 1380, carrierPorts: false, adminOverTunnel: true, peers: [{ publicKey: KEY, presharedKey: `${'B'.repeat(42)}A=`, allowedIps: ['10.240.10.2/32', '192.0.2.0/24'], endpoint: 'peer.example.com:51820', keepalive: 25, comment: '123e4567-e89b-12d3-a456-426614174000' }] },
      { name: 'wg-bzoffice', enabled: false, address: '10.240.20.1/30', listenPort: 51821, mtu: null, carrierPorts: true, adminOverTunnel: false, peers: [] },
    ],
  };
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));

  it('renders a configuration without any PrivateKey and with the key loaded from a root-only file', () => {
    const r = sh('wg_render_conf spec.json wg-bzmgmt');
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/PrivateKey/i);
    expect(r.stdout).toContain('Address = 10.240.10.1/24');
    expect(r.stdout).toContain('ListenPort = 51820');
    expect(r.stdout).toContain('MTU = 1380');
    expect(r.stdout).toContain('PostUp = wg set %i private-key /etc/wireguard/bz-keys/%i.key');
    expect(r.stdout).toContain(`PublicKey = ${KEY}`);
    expect(r.stdout).toContain('AllowedIPs = 10.240.10.2/32, 192.0.2.0/24');
    expect(r.stdout).toContain('PersistentKeepalive = 25');
    const off = sh('wg_render_conf spec.json wg-bzoffice');
    expect(off.stdout).not.toContain('MTU');
    expect(off.stdout).not.toContain('[Peer]');
  });

  it('renders the access snippet: nothing but a comment when open', () => {
    writeFileSync(join(dir, 'open.json'), JSON.stringify({ v: 1, mode: 'open', allow: [] }));
    writeFileSync(join(dir, 'restricted.json'), JSON.stringify({ v: 1, mode: 'restricted', allow: ['10.240.10.0/24', '198.51.100.7/32'] }));
    const open = sh('access_render open.json').stdout.trim().split('\n');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatch(/^#/);
    const r = sh('access_render restricted.json').stdout.trim().split('\n');
    expect(r.slice(1)).toEqual(['allow 127.0.0.1;', 'allow ::1;', 'allow 10.240.10.0/24;', 'allow 198.51.100.7/32;', 'deny all;']);
  });

  it('the wg dump sanitizer drops the private key and the preshared key', () => {
    const dump = ['PRIVATEKEYPRIVATEKEYPRIVATEKEYPRIVATEKEY12=\tPUBLICSERVERKEYPUBLICSERVERKEYPUBLICSERV1=\t51820\toff', `${KEY}\tPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSK1=\t203.0.113.7:51820\t10.240.10.2/32\t1700000000\t1234\t5678\t25`].join('\n');
    const r = sh('wg_dump_sanitize', `${dump}\n`);
    expect(r.stdout).not.toContain('PRIVATEKEY');
    expect(r.stdout).not.toContain('PSKPSK');
    expect(r.stdout).toContain('PUBLICSERVERKEY');
    expect(r.stdout).toContain(KEY);
    const j = sh('wg_dump_sanitize | wg_dump_to_json', `${dump}\n`);
    const parsed = JSON.parse(j.stdout) as { listenPort: number; peers: { latestHandshake: number; rxBytes: number; keepalive: number | null; allowedIps: string[] }[] };
    expect(parsed.listenPort).toBe(51820);
    expect(parsed.peers[0]).toMatchObject({ latestHandshake: 1700000000, rxBytes: 1234, keepalive: 25, allowedIps: ['10.240.10.2/32'] });
  });
});
