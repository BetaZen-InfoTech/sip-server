import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Phase 5 lock-out helpers of deploy/bz-helper, extracted by name and run in bash with stubbed system commands
 * (wg, ip, systemctl). Nothing here touches the host. The parts that need jq or flock are skipped when the
 * machine has none (neither exists on a plain Windows Git Bash).
 */
const ROOT = join(__dirname, '..', '..', '..', '..');
const src = readFileSync(join(ROOT, 'deploy', 'bz-helper'), 'utf8');
const installer = readFileSync(join(ROOT, 'install.sh'), 'utf8');
const has = (cmd: string) => spawnSync('bash', ['-c', `command -v ${cmd} >/dev/null`]).status === 0;
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;
const dj = hasBash && has('jq') && has('flock') ? describe : describe.skip;

const fn = (name: string) => {
  const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`, 'm').exec(src);
  expect(m).not.toBeNull();
  return m![0];
};
const validators = (() => {
  const a = src.indexOf('# --- BEGIN network validators');
  const b = src.indexOf('# --- END network validators');
  expect(b).toBeGreaterThan(a);
  return src.slice(a, b);
})();

const dir = mkdtempSync(join(tmpdir(), 'bz-lock-'));
if (hasBash) {
  writeFileSync(join(dir, 'lib.sh'), `${validators}\n${fn('net_req_peer')}\n${fn('net_route_taken')}\n${fn('net_fw_guard')}\n${fn('net_pending_id')}\n`);
}
const run = (script: string) => spawnSync('bash', ['-c', `set -u; . ./lib.sh; ${script}`], { cwd: dir, encoding: 'utf8' });

const KEY = `${'A'.repeat(42)}A=`;
const PSK = 'PSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSKPSK1=';
const T = '\t';
const dump = (peerEndpoint: string) =>
  [`wg-bzmgmt${T}PRIVPRIVPRIVPRIVPRIVPRIVPRIVPRIVPRIVPRIV12=${T}PUBPUBPUBPUBPUBPUBPUBPUBPUBPUBPUBPUBPUBPU1=${T}51820${T}off`, `wg-bzmgmt${T}${KEY}${T}${PSK}${T}${peerEndpoint}${T}10.240.10.2/32${T}1700000000${T}1${T}2${T}25`].join('\n');
const withWg = (dumpText: string, call: string) => {
  writeFileSync(join(dir, 'dump.txt'), `${dumpText}\n`);
  return run(`wg() { cat dump.txt; }; ${call}`);
};

d('net_req_peer: the WireGuard peer a tunnel requester comes through', () => {
  it('prints the outer address and the public key of the peer owning the requester address', () => {
    const r = withWg(dump('198.51.100.7:40000'), 'net_req_peer 10.240.10.2');
    expect(r.stdout.trim()).toBe(`198.51.100.7 ${KEY}`);
    expect(r.stdout).not.toContain('PSKPSK');
    expect(r.stdout).not.toContain('PRIVPRIV');
  });
  it('prints - when the peer has no known endpoint', () => {
    expect(withWg(dump('(none)'), 'net_req_peer 10.240.10.2').stdout.trim()).toBe(`- ${KEY}`);
  });
  it('prints nothing for a public requester, a missing requester or an address of no peer', () => {
    expect(withWg(dump('198.51.100.7:40000'), 'net_req_peer 203.0.113.9').stdout.trim()).toBe('');
    expect(withWg(dump('198.51.100.7:40000'), 'net_req_peer 10.240.10.20').stdout.trim()).toBe('');
    expect(withWg(dump('198.51.100.7:40000'), 'net_req_peer -').stdout.trim()).toBe('');
    expect(withWg(dump('198.51.100.7:40000'), "net_req_peer '10.240.10.2;id'").stdout.trim()).toBe('');
  });
  it('ignores interfaces that are not wg-bz*', () => {
    expect(withWg(dump('198.51.100.7:40000').replace(/wg-bzmgmt/g, 'wg0'), 'net_req_peer 10.240.10.2').stdout.trim()).toBe('');
  });
});

dj('net_route_taken: an existing non-WireGuard route to the same network', () => {
  const routes = [
    { dst: 'default', gateway: '203.0.113.1', dev: 'eth0' },
    { dst: '198.18.0.0/15', gateway: '10.9.9.1', dev: 'eth1' },
    { dst: '10.240.10.0/24', dev: 'wg-bzmgmt' },
    { dst: '192.0.2.5', dev: 'eth0' },
  ];
  const call = (cidr: string) => {
    writeFileSync(join(dir, 'routes.json'), JSON.stringify(routes));
    return run(`ip() { cat routes.json; }; net_route_taken ${cidr}`);
  };
  it('reports a static route and names its device and gateway', () => {
    const r = call('198.18.0.0/15');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('eth1 via 10.9.9.1');
    expect(call('192.0.2.5/32').stdout.trim()).toBe('eth0');
  });
  it('does not report routes of wg-bz* interfaces or networks without a route', () => {
    expect(call('10.240.10.0/24').status).not.toBe(0);
    expect(call('172.31.0.0/16').status).not.toBe(0);
  });
});

dj('net_fw_guard: SIP, Meta and TURN firewall changes versus a pending network change', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  const prep = (pending: object | null) => {
    writeFileSync(join(dir, 'pending.json'), pending ? JSON.stringify(pending) : '');
    return `NET_LOCK=${dir.replace(/\\/g, '/')}/lock; NET_STATE=${dir.replace(/\\/g, '/')}/state; mkdir -p "$NET_STATE"; rm -f "$NET_STATE/pending"; ${pending ? 'cp pending.json "$NET_STATE/pending";' : ''} die() { echo "DIE: $*" >&2; exit 1; }; net_finalize_rollback() { echo "FINALIZED $1 $2"; rm -f "$NET_STATE/pending"; };`;
  };
  const future = Math.floor(Date.now() / 1000) + 600;
  it('lets the change through when nothing is pending', () => {
    expect(run(`${prep(null)} net_guard_ok=1; net_fw_guard; echo passed`).stdout).toContain('passed');
  });
  it('refuses while a firewall or wireguard change awaits confirmation, and explains why', () => {
    for (const kind of ['firewall', 'wireguard']) {
      const r = run(`${prep({ id, kind, deadline: future, unit: 'x' })} net_fw_guard; echo passed`);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/awaiting confirmation: confirm or roll it back on the Network page first/);
      expect(r.stdout).not.toContain('passed');
    }
  });
  it('does not block on a pending admin-access change (it does not touch ufw)', () => {
    expect(run(`${prep({ id, kind: 'admin_access', deadline: future, unit: 'x' })} net_fw_guard; echo passed`).stdout).toContain('passed');
  });
  it('rolls an expired pending change back first, then lets the change through', () => {
    const r = run(`${prep({ id, kind: 'firewall', deadline: 1000, unit: 'x' })} net_fw_guard; echo passed`);
    expect(r.stdout).toContain(`FINALIZED ${id} timer`);
    expect(r.stdout).toContain('passed');
  });
});

d('wiring in deploy/bz-helper and install.sh (not executed on a server)', () => {
  it('firewall-sip, firewall-meta and the TURN ufw sync take the network guard', () => {
    for (const name of ['op_firewall_sip', 'op_firewall_meta', 'turn_sync_ufw']) expect(fn(name)).toContain('net_fw_guard');
  });
  it('net_apply_wireguard checks routes, the requester peer and the outer endpoint; net_apply_firewall protects the outer endpoint', () => {
    const wg = fn('net_apply_wireguard');
    expect(wg).toContain('net_route_taken');
    expect(wg).toContain('net_req_peer');
    expect(wg).toMatch(/for o in \$req \$clients \$gw \$outer/);
    expect(wg).toContain('NET_WINDOW');
    const fw = fn('net_apply_firewall');
    expect(fw).toContain('net_req_peer');
    expect(fw).toMatch(/for c in \$req \$clients \$gw \$outer/);
  });
  it('net-stage records the window and a net-recover operation exists', () => {
    expect(fn('op_net_stage')).toContain('NET_WINDOW="$secs"');
    expect(src).toContain('  net-recover) op_net_recover "$@" ;;');
    const rec = fn('op_net_recover');
    expect(rec).toContain('net_finalize_rollback "$id" timer');
    expect(rec).toContain('systemd-run');
    expect(rec).toContain('net-rollback-run');
  });
  it('the installer enables a boot-time recovery unit that runs only while a change is pending', () => {
    const a = installer.indexOf('betazen-net-recover.service root:root 0644');
    expect(a).toBeGreaterThan(0);
    const unit = installer.slice(a, a + 700);
    expect(unit).toContain('ConditionPathExists=$STATE/network/pending');
    expect(unit).toContain('ExecStart=$HELPER net-recover');
    expect(installer).toContain('systemctl enable betazen-net-recover.service');
    expect(installer.slice(installer.indexOf('s155_network() {'))).toContain('betazen-net-recover.service');
  });
});
