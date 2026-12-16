import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * INS-15: the small helpers that make a first installation survive a busy package lock, a flaky
 * mirror, a server with little memory, and a long silent compile. Each function is cut out of
 * install.sh and run on its own with stand-ins for apt-get, sleep and the log helpers.
 * Skipped where bash is missing.
 */
const ROOT = join(__dirname, '..', '..', '..', '..').replace(/\\/g, '/');
const d = spawnSync('bash', ['--version']).status === 0 ? describe : describe.skip;

d('installer helpers (INS-15)', () => {
  const src = readFileSync(`${ROOT}/install.sh`, 'utf8');
  const tmp = mkdtempSync(join(tmpdir(), 'bz-inst-')).replace(/\\/g, '/');
  /** The text of one top-level function of install.sh. */
  const fn = (name: string): string => {
    const i = src.indexOf(`\n${name}() {`);
    expect(i).toBeGreaterThan(0);
    const one = src.slice(i + 1, src.indexOf('\n', i + 1));
    if (one.trimEnd().endsWith('}')) return one; // a one-line function
    return src.slice(i + 1, src.indexOf('\n}\n', i) + 3);
  };
  const stubs = 'info() { echo "INFO $*"; }; warn() { echo "WARN $*"; }; ok() { echo "OK $*"; }; journal() { echo "JOURNAL $*"; }\n';
  const run = (body: string, env: Record<string, string> = {}) => {
    const file = `${tmp}/t-${Math.random().toString(36).slice(2)}.sh`;
    writeFileSync(file, `set -Eeuo pipefail\n${stubs}${body}\n`);
    const r = spawnSync('bash', [file], { cwd: tmp, encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it('fmt_dur prints seconds, then minutes and seconds', () => {
    const r = run(`${fn('fmt_dur')}\nfmt_dur 0; echo; fmt_dur 59; echo; fmt_dur 60; echo; fmt_dur 1325; echo`);
    expect(r.out.trim().split('\n')).toEqual(['0s', '59s', '1m00s', '22m05s']);
  });

  describe('apt-get wrapper', () => {
    // A stand-in apt-get on PATH: logs its arguments, and fails "update" until the Nth call.
    const bin = `${tmp}/bin`;
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      `${bin}/apt-get`,
      '#!/usr/bin/env bash\necho "$*" >> "$APT_LOG"\ncase " $* " in *" update "*) n=$(grep -c " update" "$APT_LOG"); [ "$n" -ge "${APT_OK_AT:-1}" ] || exit 100 ;; esac\n[ "${APT_FAIL_INSTALL:-}" != 1 ] || exit 100\nexit 0\n',
    );
    chmodSync(`${bin}/apt-get`, 0o755);
    const apt = (cmd: string, env: Record<string, string>) => {
      const log = `${tmp}/apt-${Math.random().toString(36).slice(2)}.log`;
      writeFileSync(log, '');
      const r = run(`PATH="$PWD/bin:$PATH"\nsleep() { echo "SLEEP $1"; }\n${fn('apt-get')}\n${cmd}`, { APT_LOG: log, ...env });
      return { ...r, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
    };

    it('every call waits for the package lock', () => {
      const r = apt('apt-get -y -q install curl', {});
      expect(r.code).toBe(0);
      expect(r.calls).toEqual(['-o DPkg::Lock::Timeout=600 -y -q install curl']);
    });

    it('a failing install is not retried and its status comes back', () => {
      const r = apt('apt-get -y install curl || echo "RC=$?"', { APT_FAIL_INSTALL: '1' });
      expect(r.out).toContain('RC=100');
      expect(r.calls).toHaveLength(1);
    });

    it('update is tried again until it works', () => {
      const r = apt('apt-get update -q', { APT_OK_AT: '3' });
      expect(r.code).toBe(0);
      expect(r.calls).toHaveLength(3);
      expect(r.out.match(/SLEEP 20/g)).toHaveLength(2);
      expect(r.out).toContain('trying again in 20 s (2/10)');
    });

    it('update gives up after ten tries with a failure status', () => {
      const r = apt('apt-get update -q || echo "RC=$?"', { APT_OK_AT: '99' });
      expect(r.out).toContain('RC=1');
      expect(r.calls).toHaveLength(10);
      expect(r.out.match(/SLEEP 20/g)).toHaveLength(9);
    });
  });

  describe('run_build_step', () => {
    const pre = `BUILD_LOG="${tmp}/build.log"; : > "$BUILD_LOG"\n${fn('fmt_dur')}\n${fn('run_build_step')}\n`;

    it('sends the output to the build log and returns 0', () => {
      const r = run(`${pre}run_build_step "testing" bash -c 'echo to-stdout; echo to-stderr >&2'\necho "RC=$?"\ncat "$BUILD_LOG"`);
      expect(r.out).toContain('RC=0');
      expect(r.out).toContain('to-stdout');
      expect(r.out).toContain('to-stderr');
      expect(r.out.indexOf('RC=0')).toBeLessThan(r.out.indexOf('to-stdout')); // nothing on the screen before the log is printed
    });

    it("returns the command's failure status, which stops a script under set -e", () => {
      const r = run(`${pre}run_build_step "testing" bash -c 'exit 3' || echo "RC=$?"\nrun_build_step "testing" bash -c 'exit 4'\necho NOT-REACHED`);
      expect(r.out).toContain('RC=3');
      expect(r.out).not.toContain('NOT-REACHED');
      expect(r.code).toBe(4);
    });

    it('says once a minute that the step is still running', () => {
      // sleep is replaced so that each pass counts as 61 seconds; the command ends after three passes
      const r = run(
        `${pre}flag="${tmp}/passes"; : > "$flag"\nsleep() { SECONDS=$((SECONDS + 61)); echo x >> "$flag"; command sleep 0.2; }\n` +
          `run_build_step "compiling" bash -c 'while [ "$(wc -l < "$0")" -lt 3 ]; do command sleep 0.1; done' "$flag"\necho "RC=$?"`,
      );
      expect(r.out).toContain('RC=0');
      expect(r.out).toMatch(/INFO {3}still compiling \(\d+m\d\ds so far\)/);
    }, 30_000);
  });

  it('build_jobs: between one job and one per CPU', () => {
    const r = run(`${fn('build_jobs')}\nbuild_jobs; nproc`);
    const [jobs, cpus] = r.out.trim().split('\n').map(Number);
    expect(Number.isInteger(jobs)).toBe(true);
    expect(jobs).toBeGreaterThanOrEqual(1);
    expect(jobs).toBeLessThanOrEqual(cpus as number);
  });

  it('the Asterisk build uses the capped job count and the heartbeat, and the failure trap shows the build log', () => {
    const s60 = fn('s60_asterisk_build');
    expect(s60).toContain('ensure_build_swap');
    expect(s60).toContain('run_build_step "compiling Asterisk" make -j"$jobs"');
    expect(s60).not.toContain('make -j"$(nproc)"');
    const trap = fn('on_error');
    expect(trap).toContain('tail -n 40 "$BUILD_LOG"');
    // the swap helper never replaces an existing swap file and removes its own on failure
    const swap = fn('ensure_build_swap');
    expect(swap).toContain('[ ! -e /swapfile ]');
    expect(swap).toContain('rm -f /swapfile');
    expect(swap).toContain('[ -z "$(swapon --show --noheadings 2>/dev/null)" ] || return 0');
  });

  it('downloads are retried, and stay https-only', () => {
    const lines = src.split('\n').filter((l) => /curl -fsSL --proto '=https'/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const l of lines) expect(l).toContain('--retry');
  });
});
