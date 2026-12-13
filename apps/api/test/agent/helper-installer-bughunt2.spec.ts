import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Bug-hunt round 2, area helper-installer: upgrade-path behaviour pinned against the source text of install.sh and bz-helper. */
const ROOT = join(__dirname, '..', '..', '..', '..');
const helper = readFileSync(join(ROOT, 'deploy', 'bz-helper'), 'utf8').replace(/\r\n/g, '\n');
const installer = readFileSync(join(ROOT, 'install.sh'), 'utf8').replace(/\r\n/g, '\n');

describe('installer upgrade-path guards (source checks)', () => {
  it('preflight skips the panel own WireGuard socket (no owning process) on a re-run', () => {
    expect(installer).toMatch(/\[ "\$name" = unknown \] && \[ -z "\$pid" \][^\n]*\n\s+&& wg show all listen-port/);
  });

  it('preflight needs the Asterisk and MongoDB downloads only while their stage is pending', () => {
    expect(installer).toMatch(/stage_done s60_asterisk_build; then info[^\n]*\n\s+elif curl -fsSI -m 15 "\$ASTERISK_URL"/);
    expect(installer).toMatch(/stage_done s40_mongodb; then info[^\n]*\n\s+elif curl -fsSI -m 15 "\$MONGODB_KEY_URL"/);
  });

  it('hardening restarts only the units whose drop-in was written in this run, guarded by the active-call check', () => {
    expect(installer).toContain('restart_units="$restart_units $unit"');
    // A restart deferred by the call check is remembered and retried on the next run.
    expect(installer).toContain('case " $restart_units " in *" $u "*) ;; *) [ -f "$STATE/hardening-pending-$u" ] || continue;; esac');
    expect(installer).toContain('touch "$STATE/hardening-pending-$u"');
    expect(installer).toContain('rm -f "$STATE/hardening-pending-$u"');
    // Only Asterisk and coturn drop calls when restarted, and only an active Asterisk has calls to protect; mongod is not gated.
    expect(installer).toMatch(/if \[ "\$u" = asterisk\.service \] \|\| \[ "\$u" = coturn\.service \]; then\n\s+if systemctl is-active --quiet asterisk\.service; then/);
    expect(installer).not.toMatch(/\[ "\$u" = mongod\.service \]/);
    expect(installer).toContain('could not read the active call count');
    expect(installer).toContain("asterisk -rx 'core show version'");
  });

  it('coturn failures are warnings in health when s118 already declared the apply failed', () => {
    expect(installer).toContain('TURN_APPLY_FAILED=1');
    expect(installer).toContain('[ "${TURN_APPLY_FAILED:-0}" = 1 ] && turn_fail=warn');
    expect(installer).not.toMatch(/else fail "service coturn NOT active"/);
  });

  it('every stage runs with needrestart suspended, and /var/log/asterisk stays 0750', () => {
    expect(installer).toMatch(/\nexport DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1\nfor s in "\$\{STAGES\[@\]\}"; do/);
    expect(installer).toContain('install -d -m 0750 -o asterisk -g asterisk /var/log/asterisk');
    expect(installer).not.toContain('install -d -m 0755 -o asterisk -g asterisk /var/log/asterisk');
  });

  it('a failed migration warns that the previous release may no longer restart', () => {
    expect(installer).toMatch(/warn "Migrations are recorded one by one[^\n]*\n\s+die "database migration failed"/);
  });

  it('a pinned key with an unsigned console bundle prints a warning instead of passing silently', () => {
    expect(installer).toContain('a release key is pinned but this bundle carries no signed manifest');
  });
});

describe('bz-helper turn-apply (source checks)', () => {
  it('does not restart coturn when nothing changed and neither TLS files nor the binary are newer than the process; reloads the egress rules', () => {
    expect(helper).toContain('cmp -s "$stage/turnserver.conf" "$TURN_CONF"');
    expect(helper).toContain('if [ "$unchanged" = no ]; then systemctl restart coturn');
    // the egress rules are reloaded every run (no relayed call drops), so a flushed ruleset comes back
    expect(helper).toContain('    systemctl restart betazen-turn-egress || {');
    expect(helper).not.toContain('if [ "$unchanged" = no ]; then systemctl restart betazen-turn-egress');
    expect(helper).toContain('find "$bin" -newerct "@$cstart"');
    expect(helper).toContain("-name '*.pem' -newermt");
  });
});
