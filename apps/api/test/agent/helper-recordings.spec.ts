import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * ADR-123: the root helper's part in encrypted recordings. The functions run in a real bash against temporary directories; `install`
 * is replaced by a copy that writes down owner and mode, because a test cannot change owners.
 */
const DEPLOY = join(__dirname, '..', '..', '..', '..');
const src = readFileSync(join(DEPLOY, 'deploy', 'bz-helper'), 'utf8');
const inst = readFileSync(join(DEPLOY, 'install.sh'), 'utf8');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const A = 'bz-00000000-0000-4000-8000-00000000000a-1';
const B = 'bz-00000000-0000-4000-8000-00000000000b-1';
const C = 'bz-00000000-0000-4000-8000-00000000000c-1';

describe('encrypted recordings on the server (static)', () => {
  it('the installer makes the directory for the API user only, lets the unit write to it and purges it', () => {
    expect(inst).toContain('REC_ENC_DIR=/var/lib/betazen-recordings');
    expect(inst).toMatch(/install -d -m 0700 -o betazen-api -g betazen-api "\$REC_ENC_DIR"/);
    expect(inst).toMatch(/ReadWritePaths=.*(\$REC_ENC_DIR|\$\{REC_ENC_DIR\}|\/var\/lib\/betazen-recordings)/);
  });
  it('a backup holds the plain files before it lists them, and always lets go', () => {
    const body = src.slice(src.indexOf('op_backup_create() {'));
    expect(body.indexOf(': > "$REC_HOLD"')).toBeGreaterThan(0);
    expect(body.indexOf(': > "$REC_HOLD"')).toBeLessThan(body.indexOf('bk_list_recordings > "$reclist"'));
    expect(src).toMatch(/bk_cleanup\(\) \{\n {2}\[ -z "\$BK_HOLD" \] \|\| rm -f -- "\$BK_HOLD"/);
  });
});

(hasBash ? describe : describe.skip)('recording functions of the helper', () => {
  let root: string;
  const sh = (script: string) => {
    const fns = src.slice(src.indexOf('# --- BEGIN ops functions'), src.indexOf('# --- END ops functions'));
    writeFileSync(join(root, 'fns.sh'), fns);
    writeFileSync(
      join(root, 'run.sh'),
      `set -euo pipefail\n. ./fns.sh\nREC_DIR=./spool REC_ENC_DIR=./enc\ninstall() { if [ "$1" = -d ]; then echo "$*" >> calls; mkdir -p "\${@: -1}"; else echo "$2:$4 $6 $(basename "\${@: -1}")" >> calls; cp -- "$7" "$8"; fi; }\n${script}\n`,
    );
    const r = spawnSync('bash', ['run.sh'], { cwd: root, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const put = (p: string, text: string) => {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  const get = (p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bz-hrec-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

  it('restores both kinds with their owners, replaces nothing and adds no second form', () => {
    put('spool/keep', '');
    put(`spool/${A}.wav`, 'server plain A');
    put(`enc/${B}.bzrec`, 'server enc B');
    put(`w/var/lib/betazen-recordings/${A}.bzrec`, 'backup enc A');
    put(`w/var/lib/betazen-recordings/${B}.bzrec`, 'backup enc B');
    put(`w/var/lib/betazen-recordings/${C}.bzrec`, 'backup enc C');
    put('w/var/lib/betazen-recordings/evil name.bzrec', 'x');
    put('w/var/lib/betazen-recordings/other.bzrec.partial', 'x');
    put(`w/var/spool/asterisk/recording/${B}.wav`, 'backup plain B');
    put(`w/var/spool/asterisk/recording/${C}.wav`, 'backup plain C');
    put('w/var/spool/asterisk/recording/bz-x-1.wav', 'backup plain X');
    const r = sh('restore_recording_files ./w');
    expect(r).toMatchObject({ code: 0 });
    expect(get(`spool/${A}.wav`)).toBe('server plain A');
    expect(get(`enc/${A}.bzrec`)).toBeNull();
    expect(get(`enc/${B}.bzrec`)).toBe('server enc B');
    expect(get(`spool/${B}.wav`)).toBeNull();
    expect(get(`enc/${C}.bzrec`)).toBe('backup enc C');
    expect(get(`spool/${C}.wav`)).toBeNull();
    expect(get('spool/bz-x-1.wav')).toBe('backup plain X');
    expect(get('calls')!.trim().split('\n').sort()).toEqual(['asterisk:asterisk 0640 bz-x-1.wav', `betazen-api:betazen-api 0600 ${C}.bzrec`].sort());
  });

  it('creates the directory when the server has none yet', () => {
    put('spool/keep', '');
    put(`w/var/lib/betazen-recordings/${A}.bzrec`, 'enc A');
    expect(sh('restore_recording_files ./w').code).toBe(0);
    expect(get(`enc/${A}.bzrec`)).toBe('enc A');
    expect(get('calls')).toContain('-d -o betazen-api -g betazen-api -m 0700 ./enc');
  });

  it('lists both kinds, NUL separated and relative to /, and nothing else', () => {
    put(`spool/${A}.wav`, '');
    put('spool/sub/deep.wav', '');
    put('spool/note.txt', '');
    put(`enc/${B}.bzrec`, '');
    put(`enc/${C}.bzrec.partial`, '');
    const r = sh('REC_DIR="$PWD/spool" REC_ENC_DIR="$PWD/enc"; bk_list_recordings | tr "\\0" "\\n"');
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines.map((l) => l.split('/').pop())).toEqual([`${A}.wav`, `${B}.bzrec`]);
    expect(lines.every((l) => !l.startsWith('/'))).toBe(true);
    expect(sh('REC_DIR=./none REC_ENC_DIR=./none; bk_list_recordings').out).toBe('');
  });

  it('a recording that vanished or grew while tar read it does not fail the backup; anything else does', () => {
    const ok = (log: string) => {
      put('log', log);
      return sh('bk_tar_log_ok ./log && echo yes || echo no').out.trim();
    };
    const end = 'tar: Exiting with failure status due to previous errors\n';
    const wav = `var/spool/asterisk/recording/${A}.wav`;
    expect(ok(`tar: ${wav}: file changed as we read it\n`)).toBe('yes');
    expect(ok(`tar: ${wav}: Cannot stat: No such file or directory\ntar: var/lib/betazen-recordings/${A}.bzrec: File removed before we read it\n${end}`)).toBe('yes');
    expect(ok('')).toBe('no');
    expect(ok(`tar: etc/betazen-sip/master.key: Cannot stat: No such file or directory\n${end}`)).toBe('no');
    expect(ok(`tar: ${wav}: Cannot open: Permission denied\n${end}`)).toBe('no');
    expect(ok(`tar: -: Wrote only 4096 of 10240 bytes\n${end}`)).toBe('no');
  });
});
