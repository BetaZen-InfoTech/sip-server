import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Bug-hunt round, area helper-installer: validators run in bash (no jq needed), the rest is checked against the
 * source text of deploy/bz-helper and install.sh because those paths need root, systemd, ufw or MongoDB.
 */
const ROOT = join(__dirname, '..', '..', '..', '..');
const helper = readFileSync(join(ROOT, 'deploy', 'bz-helper'), 'utf8');
const installer = readFileSync(join(ROOT, 'install.sh'), 'utf8');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;

d('bz-helper validate_pjsip pins what the renderers emit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-bughunt-'));
  writeFileSync(join(dir, 'validators.sh'), helper.slice(helper.indexOf('# --- BEGIN content validators'), helper.indexOf('# --- END content validators')));
  const ok = (content: string) => {
    writeFileSync(join(dir, 'in.conf'), content);
    return spawnSync('bash', ['-c', '. ./validators.sh; validate_pjsip ./in.conf'], { cwd: dir, encoding: 'utf8' }).status === 0;
  };

  it('accepts the three standard listeners and a carrier transport on a CGNAT tunnel address', () => {
    expect(ok('[transport-udp]\ntype = transport\nprotocol = udp\nbind = 0.0.0.0:5060\n')).toBe(true);
    expect(ok('[transport-tcp]\ntype = transport\nprotocol = tcp\nbind = 0.0.0.0:5060\n')).toBe(true);
    expect(ok('[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\nverify_server = yes\nverify_client = no\n')).toBe(true);
    expect(ok('[transport-carrier-a1b2c3d4]\ntype = transport\nprotocol = udp\nbind = 100.64.10.1:5071\n')).toBe(true);
    expect(ok('[transport-carrier-a1b2c3d4]\ntype = transport\nprotocol = udp\nbind = 100.127.255.1:5079\n')).toBe(true);
  });

  it('refuses a carrier bind outside the private and CGNAT ranges, and any other listener', () => {
    expect(ok('[transport-carrier-a1b2c3d4]\ntype = transport\nprotocol = udp\nbind = 100.128.0.1:5071\n')).toBe(false);
    expect(ok('[transport-carrier-a1b2c3d4]\ntype = transport\nprotocol = udp\nbind = 100.63.0.1:5071\n')).toBe(false);
    expect(ok('[transport-udp]\ntype = transport\nprotocol = udp\nbind = 0.0.0.0:5099\n')).toBe(false);
    expect(ok('[transport-udp]\ntype = transport\nprotocol = udp\nbind = 203.0.113.9:5060\n')).toBe(false);
    expect(ok('[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5060\n')).toBe(false);
    expect(ok('[transport-extra]\ntype = transport\nprotocol = udp\nbind = 0.0.0.0:5060\n')).toBe(false);
  });

  it('refuses TLS verification switched off toward Meta', () => {
    expect(ok('[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\nverify_server = no\n')).toBe(false);
    expect(ok('[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\nverify_client = yes\n')).toBe(false);
  });
});

describe('bz-helper and installer data-safety and lock-out guards (source checks)', () => {
  const fnBody = (name: string) => {
    const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`, 'm').exec(helper);
    expect(m).not.toBeNull();
    return m![0];
  };

  it('restoring prompts never follows a symbolic link planted by the API user', () => {
    expect(helper).toMatch(/if \[ -L "\$PROMPTS_DIR" \] \|\| \[ -L "\$PROMPTS_DIR\/\$pdir" \]; then[^\n]*continue; fi\n\s+install -d -o betazen-api/);
  });

  it('the MongoDB root URI is read by jq from stdin, not from its argv', () => {
    const body = fnBody('write_mongo_config');
    expect(body).not.toContain('--arg u');
    expect(body).toContain(`printf '%s' "$uri" | jq -Rr`);
  });

  it('runtime.env is replaced atomically (same directory, same owner and mode) by renv_set and every restore path', () => {
    expect(fnBody('renv_set')).toContain('renv_replace "$tmp"');
    expect(fnBody('renv_replace')).toContain('chown --reference="$RUNTIME_ENV"');
    expect(fnBody('renv_replace')).toContain('mv -f "$1" "$RUNTIME_ENV"');
    expect(helper).not.toMatch(/cat "[^"]*" > "\$RUNTIME_ENV"/);
  });

  it('a failed SSH hardening run is marked failed on every failure path, and a timer rollback only undoes its own drop-in', () => {
    const apply = fnBody('op_ssh_harden_apply');
    expect(apply).toContain('harden_fail()');
    expect(apply).not.toMatch(/restore_prev; die/);
    expect((apply.match(/harden_fail; die|\{ harden_fail;|harden_fail; ssh_reload/g) ?? []).length).toBe(4);
    const rb = fnBody('ssh_do_rollback');
    expect(rb).toContain('"$how" = timer ] && ! { [ -f "$SSH_DROPIN" ] && grep -qF "(SSH hardening run $run)" "$SSH_DROPIN"; }');
    expect(rb).toContain('"superseded"');
  });

  it('a WireGuard change without a rollback window may only change peers; a tunnel address is never a lock-out inside its own tunnel', () => {
    const wg = fnBody('net_apply_wireguard');
    expect(wg).toContain('net_wg_peers_only "$spec" || net_st_fail');
    expect(wg).toContain('if cidr_contains "$addr" "$o"; then continue; fi');
    const only = fnBody('net_wg_peers_only');
    for (const k of ['net_wg_hdr', 'adminOverTunnel', 'carrierPorts', 'is-enabled']) expect(only).toContain(k);
  });

  it('the firewall guard refuses a deny from any, and 100.64.0.0/10 is not a broad source (same rule as the API)', () => {
    const fw = fnBody('net_apply_firewall');
    expect(fw).toContain('[ "$from" = any ]; then net_st_fail "$id" "a deny rule from any address would lock you out"');
    expect(fw).toContain('! cidr_contains 100.64.0.0/10 "$from"');
  });

  it('the installer baseline cannot be reset through the privileged agent', () => {
    expect(fnBody('op_config_baseline')).toContain('"${SUDO_USER:-}" != betazen-agent');
  });

  it('a switch back to an older release also re-adapts the /rtc/ws nginx snippet', () => {
    expect(helper).toMatch(/switch_current "\$from"\n\s+reinstall_helper_from "\$from"\n\s+rtc_ws_snippet_for_release "\$from"/);
    expect(helper).toMatch(/switch_current "\$target"\n\s+reinstall_helper_from "\$target"\n\s+rtc_ws_snippet_for_release "\$target"/);
    const f = fnBody('rtc_ws_snippet_for_release');
    expect(f).toContain('ws-auth-server.js');
    expect(f).toContain('nginx -t');
  });

  it('a database restore reports the collections it kept that are not in the backup', () => {
    expect(helper).toContain('staleCollections: $st');
    expect(helper).toContain('.stale-$RS_RUN');
  });

  it('s110 keeps the new release when migrations were applied, instead of switching to a release that cannot start', () => {
    expect(installer).toContain('case "$migrate_out" in applied:*) migrated=1 ;; esac');
    expect(installer).toMatch(/if \[ "\$migrated" = 1 \]; then[\s\S]*?elif \[ -n "\$previous" \] && \[ "\$previous" != "\$dest" \]; then/);
  });

  it('s80 does not replace a working panel site by the bootstrap site; a failed nginx test leaves no dangling link', () => {
    expect(installer).toContain(`if ! grep -qs 'betazen-admin-app.conf' /etc/nginx/sites-available/betazen-default; then`);
    expect(installer).toContain('[ -e /etc/nginx/sites-available/betazen-default ] || rm -f /etc/nginx/sites-enabled/betazen-default');
  });

  it('the SIP jail is written disabled on an existing server and journald keeps its retention', () => {
    expect(installer).toContain('[ "$PREVIOUSLY_INSTALLED" != yes ] || jail_enabled=false');
    expect(installer).toContain('enabled   = $jail_enabled');
    expect(installer).not.toContain('MaxRetentionSec=1month');
  });

  it('shell files keep LF endings', () => {
    expect(helper.includes('\r')).toBe(false);
    expect(installer.includes('\r')).toBe(false);
  });
});
