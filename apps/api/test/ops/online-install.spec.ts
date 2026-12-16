import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { keyFingerprint } from '../../src/ops/release-manifest';

/**
 * INS-14 (ADR-141): the one-command install. install.sh, piped from standard input or run as a
 * file without a release/ directory next to it, fetches a release in the GitHub Releases layout
 * (latest/download/..., download/v<version>/...), verifies it and runs the installer from the
 * bundle. Here the release is a tiny fake one, signed with a throwaway key and read over file://
 * in the installer's test mode (BZ_ONLINE_TEST=1: no root, no systemd; every check still runs and
 * the bundled installer is still started). Skipped where bash, openssl, curl or tar are missing.
 */
const ROOT = join(__dirname, '..', '..', '..', '..').replace(/\\/g, '/');
const has = (c: string, a: string[]) => spawnSync(c, a).status === 0;
const ok = has('bash', ['--version']) && has('openssl', ['version']) && has('bash', ['-c', 'tar --version && curl --version']);
const d = ok ? describe : describe.skip;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

d('online install (INS-14)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bz-online-')).replace(/\\/g, '/');
  const VERSION = '1.2.3';
  const NAME = `betazen-sip-${VERSION}`;
  const INSTALL = `${ROOT}/install.sh`;
  const installSrc = readFileSync(INSTALL);
  const sh = (cmd: string, cwd = tmp) => spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });
  const script = (file: string, args: string[]) => {
    const r = spawnSync('bash', [file, ...args], { cwd: tmp, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  const kp = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const privPem = `${tmp}/release-ed25519.pem`;
  const pubPem = `${tmp}/release-signing.pub`;
  const otherPub = `${tmp}/other.pub`;
  writeFileSync(privPem, kp.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const pubText = kp.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  writeFileSync(pubPem, pubText);
  writeFileSync(otherPub, other.publicKey.export({ type: 'spki', format: 'pem' }));
  const fpr = keyFingerprint(pubText);

  // The fake bundled installer reports how it was called and can be told to fail.
  const fakeInstaller = '#!/usr/bin/env bash\necho "FAKE-INSTALLER args=[$*]"\nexit "${FAKE_RC:-0}"\n';
  const bundleManifest = `version ${VERSION}\ncommit abc\nfile ${sha('payload\n')}  payload.txt\n`;

  /** Builds dist-release/<name> (+ tarball + manifest), optionally signed, and the GitHub layout under <site>. */
  const makeSite = (label: string, signed: boolean, VERSION = '1.2.3'): string => {
    const NAME = `betazen-sip-${VERSION}`;
    const bundleManifest = `version ${VERSION}\ncommit abc\nfile ${sha('payload\n')}  payload.txt\n`;
    const dist = `${tmp}/${label}-dist`;
    const tree = `${dist}/${NAME}`;
    mkdirSync(`${tree}/release`, { recursive: true });
    writeFileSync(`${tree}/install.sh`, fakeInstaller);
    writeFileSync(`${tree}/release/payload.txt`, 'payload\n');
    writeFileSync(`${tree}/release/MANIFEST`, bundleManifest);
    expect(sh(`tar -czf ${NAME}.tar.gz ${NAME}`, dist).status).toBe(0);
    const tb = readFileSync(`${dist}/${NAME}.tar.gz`);
    const m = {
      schema: 1,
      product: 'betazen-sip-controller',
      version: VERSION,
      channel: 'stable',
      publishedAt: '2026-12-16T00:00:00.000Z',
      minUpgradeFrom: '0.6.0',
      os: ['ubuntu-24.04'],
      arch: ['x86_64'],
      artifact: { file: `${NAME}.tar.gz`, bytes: tb.length, sha256: sha(tb) },
      installerSha256: sha(fakeInstaller),
      bundleManifestSha256: sha(bundleManifest),
      migrations: ['0001_init'],
      irreversibleMigrations: [],
      disruptive: false,
      restartsAsterisk: false,
      changelog: 'test',
      rollbackNotes: '',
    };
    writeFileSync(`${tree}/release-manifest.json`, JSON.stringify(m, null, 2) + '\n');
    if (signed) expect(script(`${ROOT}/scripts/sign-release.sh`, [`${tree}/release-manifest.json`, privPem]).code).toBe(0);
    const site = `${tmp}/${label}-site`;
    const assets = `${site}/download/v${VERSION}`;
    const a = script(`${ROOT}/scripts/release-assets.sh`, ['--dist', dist, '--version', VERSION, '--out', assets, ...(signed ? ['--pubkey', pubPem] : [])]);
    expect(a.out).toContain(signed ? 'signed, key fingerprint' : 'UNSIGNED');
    expect(a.code).toBe(0);
    mkdirSync(`${site}/latest/download`, { recursive: true });
    copyFileSync(`${assets}/release-manifest.json`, `${site}/latest/download/release-manifest.json`);
    return site;
  };

  let signedSite = '';
  let unsignedSite = '';
  let oldSite = '';
  let n = 0;
  type Opts = { site?: string; args?: string[]; env?: Record<string, string>; piped?: boolean; input?: Buffer };
  /** Runs install.sh in online test mode: piped from stdin (default) or as a file in an empty directory. */
  const online = (o: Opts = {}) => {
    const dest = `${tmp}/dest-${++n}`;
    const env = { ...process.env, BZ_ONLINE_TEST: '1', BZ_ONLINE_BASE: pathToFileURL(o.site ?? signedSite).href, BZ_ONLINE_DIR: dest, ...(o.env ?? {}) };
    let r;
    if (o.piped === false) {
      const dir = `${tmp}/alone-${n}`;
      mkdirSync(dir);
      copyFileSync(INSTALL, `${dir}/install.sh`);
      r = spawnSync('bash', [`${dir}/install.sh`, ...(o.args ?? [])], { cwd: tmp, encoding: 'utf8', env });
    } else {
      r = spawnSync('bash', ['-s', '--', ...(o.args ?? [])], { cwd: tmp, encoding: 'utf8', env, input: o.input ?? installSrc });
    }
    return { code: r.status, out: `${r.stdout}${r.stderr}`, dir: `${dest}/${NAME}` };
  };

  beforeAll(() => {
    signedSite = makeSite('signed', true);
    unsignedSite = makeSite('unsigned', false);
    oldSite = makeSite('old', false, '0.5.0');
  }, 120_000);

  it('release-assets.sh writes the flat asset list, with the signature and key only for a signed release', () => {
    const files = (site: string) => sh(`ls ${site}/download/v${VERSION}`).stdout.trim().split(/\s+/).sort();
    expect(files(signedSite)).toEqual(['SHA256SUMS', `${NAME}.tar.gz`, 'install.sh', 'release-manifest.json', 'release-manifest.json.sig', 'release-signing.pub'].sort());
    expect(files(unsignedSite)).toEqual(['SHA256SUMS', `${NAME}.tar.gz`, 'install.sh', 'release-manifest.json'].sort());
    expect(sh(`cd ${signedSite}/download/v${VERSION} && sha256sum -c --quiet SHA256SUMS`).status).toBe(0);
    expect(readFileSync(`${signedSite}/download/v${VERSION}/install.sh`, 'utf8')).toBe(fakeInstaller);
    // a signature made with another key, and an output directory that already has files
    const wrong = script(`${ROOT}/scripts/release-assets.sh`, ['--dist', `${tmp}/signed-dist`, '--version', VERSION, '--out', `${tmp}/wrong-key`, '--pubkey', otherPub]);
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toContain('does not verify');
    expect(existsSync(`${tmp}/wrong-key/release-manifest.json`)).toBe(false);
    const again = script(`${ROOT}/scripts/release-assets.sh`, ['--dist', `${tmp}/signed-dist`, '--version', VERSION, '--out', `${signedSite}/download/v${VERSION}`, '--pubkey', pubPem]);
    expect(again.out).toContain('is not empty');
  });

  it('piped from stdin: verifies the signed release, runs the bundled installer with the remaining options', () => {
    const r = online({ args: [`--key-sha256=${fpr}`, '--domain=example.com', '--detach'] });
    expect(r.out).toContain(`manifest signed by the release key ${fpr}`);
    expect(r.out).toContain('size and SHA-256 match the manifest');
    expect(r.out).toContain('FAKE-INSTALLER args=[--domain=example.com]');
    expect(r.code).toBe(0);
    for (const f of ['.bootstrap-verified', 'install.sh', 'release/MANIFEST', 'release-manifest.json', 'release-manifest.json.sig', 'release-signing.pub']) {
      expect(existsSync(`${r.dir}/${f}`)).toBe(true);
    }
  });

  it('as a file without a release directory next to it: goes online; --check leaves no signed manifest for an unpinned server', () => {
    const r = online({ piped: false, args: ['--check', `--key-sha256=${fpr.toUpperCase()}`] });
    expect(r.out).toContain('FAKE-INSTALLER args=[--check]');
    expect(r.code).toBe(0);
    expect(existsSync(`${r.dir}/release-signing.pub`)).toBe(true);
    expect(existsSync(`${r.dir}/release-manifest.json`)).toBe(false);
    // with the key pinned on the server the chain files are there for the bundled installer to check again
    const p = online({ piped: false, args: ['--check'], env: { BZ_ONLINE_PINNED_KEY: pubPem } });
    expect(p.code).toBe(0);
    expect(existsSync(`${p.dir}/release-manifest.json.sig`)).toBe(true);
  });

  it('without --key-sha256 only the key built into install.sh is accepted', () => {
    const builtIn = /^RELEASE_KEY_SHA256="([0-9a-f]{64})"$/m.exec(installSrc.toString())?.[1];
    expect(builtIn).toBeDefined();
    // the key in the repository root is the one install.sh names
    expect(keyFingerprint(readFileSync(join(ROOT, 'release-signing.pub'), 'utf8'))).toBe(builtIn);
    const r = online();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`expected key is ${builtIn}`);
    expect(r.out).not.toContain('FAKE-INSTALLER');
    expect(existsSync(r.dir)).toBe(false);
  });

  it('a server that pins another key refuses the release, also when --key-sha256 names the signing key', () => {
    const a = online({ env: { BZ_ONLINE_PINNED_KEY: otherPub } });
    expect(a.code).not.toBe(0);
    expect(a.out).toContain('expected key is');
    const b = online({ args: [`--key-sha256=${fpr}`], env: { BZ_ONLINE_PINNED_KEY: otherPub } });
    expect(b.code).not.toBe(0);
    expect(b.out).toContain('this server pins the release key');
    expect(`${a.out}${b.out}`).not.toContain('FAKE-INSTALLER');
  });

  it('an unsigned release: accepted with a warning, refused with --require-signature, --key-sha256 or a pinned key', () => {
    const r = online({ site: unsignedSite, args: ['--dry-run'] });
    expect(r.out).toContain('is NOT signed');
    expect(r.out).toContain('FAKE-INSTALLER args=[--dry-run]');
    expect(r.code).toBe(0);
    expect(existsSync(`${r.dir}/release-manifest.json`)).toBe(false);
    for (const o of [{ args: ['--require-signature'] }, { args: [`--key-sha256=${fpr}`] }, { env: { BZ_ONLINE_PINNED_KEY: pubPem } }] as Opts[]) {
      const x = online({ site: unsignedSite, ...o });
      expect(x.code).not.toBe(0);
      expect(x.out).toMatch(/is not signed/);
      expect(x.out).not.toContain('FAKE-INSTALLER');
      expect(existsSync(x.dir)).toBe(false);
    }
  });

  it('refuses a changed manifest, a changed archive and a changed installer', () => {
    const copy = (from: string, label: string) => {
      const to = `${tmp}/${label}`;
      cpSync(from, to, { recursive: true });
      return to;
    };
    // signed manifest with one more byte: the signature no longer matches
    const s1 = copy(signedSite, 't-manifest');
    const mf = `${s1}/download/v${VERSION}/release-manifest.json`;
    writeFileSync(mf, Buffer.concat([readFileSync(mf), Buffer.from(' ')]));
    const r1 = online({ site: s1, args: [`--key-sha256=${fpr}`] });
    expect(r1.out).toContain('NOT valid');
    // archive with a flipped byte (same size)
    const s2 = copy(signedSite, 't-archive');
    const tf = `${s2}/download/v${VERSION}/${NAME}.tar.gz`;
    const tb = readFileSync(tf);
    tb[tb.length - 1] = (tb[tb.length - 1] ?? 0) ^ 1;
    writeFileSync(tf, tb);
    const r2 = online({ site: s2, args: [`--key-sha256=${fpr}`] });
    expect(r2.out).toContain('SHA-256 does not match');
    // archive that is longer than the manifest says
    writeFileSync(tf, Buffer.concat([tb, Buffer.from('xx')]));
    const r3 = online({ site: s2, args: [`--key-sha256=${fpr}`] });
    expect(r3.out).toMatch(/download failed|size does not match/);
    // unsigned release whose manifest names another installer hash
    const s4 = copy(unsignedSite, 't-installer');
    const m4 = `${s4}/download/v${VERSION}/release-manifest.json`;
    writeFileSync(m4, readFileSync(m4, 'utf8').replace(sha(fakeInstaller), sha('something else')));
    const r4 = online({ site: s4 });
    expect(r4.out).toContain('install.sh does not match the manifest');
    // the manifest published under v1.2.3 is for another version
    const s5 = copy(unsignedSite, 't-version');
    const m5 = `${s5}/download/v${VERSION}/release-manifest.json`;
    writeFileSync(m5, readFileSync(m5, 'utf8').replace(`"version": "${VERSION}"`, '"version": "9.9.9"'));
    const r5 = online({ site: s5 });
    expect(r5.out).toContain("is for version '9.9.9'");
    for (const r of [r1, r2, r3, r4, r5]) {
      expect(r.code).not.toBe(0);
      expect(r.out).not.toContain('FAKE-INSTALLER');
    }
  });

  it('--release picks a published version; a version that is not published fails; an older release than the installed one is refused', () => {
    const a = online({ args: [`--release=v${VERSION}`, `--key-sha256=${fpr}`] });
    expect(a.out).toContain(`Release ${VERSION} requested`);
    expect(a.code).toBe(0);
    const b = online({ args: ['--release=9.9.9'] });
    expect(b.code).not.toBe(0);
    expect(b.out).toContain('download failed');
    // an installed release is read from <prefix>/current/MANIFEST, as on a real server
    const installed = (v: string) => {
      const prefix = `${tmp}/prefix-${v}`;
      mkdirSync(`${prefix}/current`, { recursive: true });
      writeFileSync(`${prefix}/current/MANIFEST`, `version ${v}\ncommit abc\n`);
      return { BZ_ONLINE_PREFIX: prefix };
    };
    const c = online({ args: [`--key-sha256=${fpr}`], env: installed('2.0.0') });
    expect(c.code).not.toBe(0);
    expect(c.out).toContain(`newer than release ${VERSION}`);
    expect(c.out).not.toContain('FAKE-INSTALLER');
    // the same version again (repair, resume) and an older installed version (upgrade) are fine
    expect(online({ args: [`--key-sha256=${fpr}`], env: installed(VERSION) }).code).toBe(0);
    const up = online({ args: [`--key-sha256=${fpr}`, '--upgrade'], env: installed('1.2.0') });
    expect(up.out).toContain('(installed: 1.2.0)');
    expect(up.out).toContain('FAKE-INSTALLER args=[--upgrade]');
    // a prefix without an installation (every other test here) is a first install: no version is shown
    expect(a.out).not.toContain('(installed:');
  });

  it('the newest release must not be older than the installer expects; no release at all is said plainly', () => {
    const min = /^ONLINE_MIN_RELEASE="(\d+\.\d+\.\d+)"$/m.exec(installSrc.toString())?.[1];
    expect(min).toBeDefined();
    const r = online({ site: oldSite });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`the newest published release is 0.5.0, older than ${min}`);
    expect(r.out).not.toContain('FAKE-INSTALLER');
    // asked for by version, the old release is installed on purpose
    const x = online({ site: oldSite, args: ['--release=0.5.0'] });
    expect(x.out).toContain('FAKE-INSTALLER');
    expect(x.code).toBe(0);
    mkdirSync(`${tmp}/empty-site`);
    const e = online({ site: `${tmp}/empty-site` });
    expect(e.code).not.toBe(0);
    expect(e.out).toContain('no published release found');
  });

  it('a failed check leaves nothing behind, and an earlier verified directory is replaced only by a verified one', () => {
    const dest = `${tmp}/dest-keep`;
    const env = { BZ_ONLINE_DIR: dest };
    const good = online({ args: [`--key-sha256=${fpr}`], env });
    expect(good.code).toBe(0);
    writeFileSync(`${dest}/${NAME}/marker-from-first-run`, 'x');
    // a release whose installer does not match: the first directory stays as it was
    const bad = `${tmp}/t-keep`;
    cpSync(unsignedSite, bad, { recursive: true });
    const mf = `${bad}/download/v${VERSION}/release-manifest.json`;
    writeFileSync(mf, readFileSync(mf, 'utf8').replace(sha(fakeInstaller), sha('something else')));
    const r = online({ site: bad, env });
    expect(r.code).not.toBe(0);
    expect(existsSync(`${dest}/${NAME}/marker-from-first-run`)).toBe(true);
    expect(sh(`ls -a ${dest}`).stdout).not.toContain('.new.');
    // a good run replaces it
    expect(online({ args: [`--key-sha256=${fpr}`], env }).code).toBe(0);
    expect(existsSync(`${dest}/${NAME}/marker-from-first-run`)).toBe(false);
    expect(existsSync(`${dest}/${NAME}/.bootstrap-verified`)).toBe(true);
    // a directory that this installer did not make is never touched
    const foreign = `${tmp}/dest-foreign`;
    mkdirSync(`${foreign}/${NAME}`, { recursive: true });
    writeFileSync(`${foreign}/${NAME}/mine.txt`, 'x');
    const f = online({ args: [`--key-sha256=${fpr}`], env: { BZ_ONLINE_DIR: foreign } });
    expect(f.code).not.toBe(0);
    expect(f.out).toContain('was not created by this installer');
    expect(existsSync(`${foreign}/${NAME}/mine.txt`)).toBe(true);
  });

  it('the exit status of the bundled installer is the exit status of the command', () => {
    const r = online({ args: [`--key-sha256=${fpr}`], env: { FAKE_RC: '7' } });
    expect(r.out).toContain('FAKE-INSTALLER');
    expect(r.code).toBe(7);
  });

  it('reads the whole script from the pipe, so the sender (curl) does not end with a broken pipe', () => {
    // A real pipe: cat plays curl. Before the script drained its input, cat died of SIGPIPE (141)
    // because install.sh is larger than a pipe buffer and bash stops reading at "exit".
    const dest = `${tmp}/dest-pipe`;
    const r = spawnSync('bash', ['-c', `cat "${INSTALL}" | bash -s -- --key-sha256=${fpr} >/dev/null 2>&1; echo "STATUS=\${PIPESTATUS[*]}"`], {
      cwd: tmp,
      encoding: 'utf8',
      env: { ...process.env, BZ_ONLINE_TEST: '1', BZ_ONLINE_NO_RUN: '1', BZ_ONLINE_BASE: pathToFileURL(signedSite).href, BZ_ONLINE_DIR: dest },
    });
    expect(r.stdout.trim()).toBe('STATUS=0 0');
    expect(existsSync(`${dest}/${NAME}/.bootstrap-verified`)).toBe(true);
  });

  it('a download that stops in the middle of the script runs nothing', () => {
    const src = installSrc.toString();
    const cut = src.indexOf('info "[3/5] Release archive"');
    expect(cut).toBeGreaterThan(0);
    const r = online({ args: [`--key-sha256=${fpr}`], input: Buffer.from(src.slice(0, cut)) });
    expect(r.code).not.toBe(0);
    expect(r.out).not.toContain('FAKE-INSTALLER');
    expect(r.out).not.toContain('[1/5]');
    expect(existsSync(r.dir)).toBe(false);
  });

  it('option parsing: online options are known, and refused next to a release bundle', () => {
    const parse = (args: string[], input = true, file?: string) => {
      const env = { ...process.env, BZ_INSTALL_TEST_PARSE: '1' };
      const r = input
        ? spawnSync('bash', ['-s', '--', ...args], { cwd: tmp, encoding: 'utf8', env, input: installSrc })
        : spawnSync('bash', [file ?? INSTALL, ...args], { cwd: tmp, encoding: 'utf8', env });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const p = parse([`--release=${VERSION}`, `--key-sha256=${fpr}`, '--detach']);
    expect(p.out).toContain(`online=1 release=${VERSION} key_sha256=${fpr} require_sig=1 detach=1`);
    expect(p.code).toBe(0);
    expect(parse(['--release=latest']).code).toBe(64);
    expect(parse(['--key-sha256=abc']).code).toBe(64);
    // a file with its bundle: not online, and the online options are an error
    const dir = `${tmp}/bundled`;
    mkdirSync(`${dir}/release`, { recursive: true });
    copyFileSync(INSTALL, `${dir}/install.sh`);
    expect(parse([], false, `${dir}/install.sh`).out).toContain('online=0');
    const e = parse(['--detach'], false, `${dir}/install.sh`);
    expect(e.code).toBe(64);
    expect(e.out).toContain('belong to the online install');
    // a file without a bundle: online only for runs that need one
    const alone = `${tmp}/alone-parse`;
    mkdirSync(alone);
    copyFileSync(INSTALL, `${alone}/install.sh`);
    expect(parse(['--dry-run'], false, `${alone}/install.sh`).out).toContain('online=1');
    expect(parse(['--repair'], false, `${alone}/install.sh`).out).toContain('online=1');
    // --upgrade from a file is what the Update Center runs from its staged bundle: never online
    expect(parse(['--upgrade'], false, `${alone}/install.sh`).out).toContain('online=0');
    expect(parse(['--upgrade']).out).toContain('online=1'); // piped, typed by the owner
    expect(parse(['--rollback'], false, `${alone}/install.sh`).out).toContain('online=0');
    expect(parse(['--uninstall'], false, `${alone}/install.sh`).out).toContain('online=0');
  });

  it('piped --help and --version answer without a download', () => {
    const run = (arg: string) => spawnSync('bash', ['-s', '--', arg], { cwd: tmp, encoding: 'utf8', input: installSrc });
    const h = run('--help');
    expect(h.status).toBe(0);
    expect(h.stdout).toContain('raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash');
    const v = run('--version');
    expect(v.status).toBe(0);
    expect(v.stdout).toMatch(/^betazen-sip installer \d+\.\d+\.\d+/);
  });
});
