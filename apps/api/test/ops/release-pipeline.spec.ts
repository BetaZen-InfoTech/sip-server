import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { ReleaseManifest, keyFingerprint, verifyManifest } from '../../src/ops/release-manifest';

/**
 * INS-11: the release pipeline end to end with a throwaway key and a tiny fake release:
 * sign-release.sh -> publish-release.sh -> bootstrap.sh (file:// in its test mode) -> install.sh's chain check.
 * Every verifier is also shown to reject a tampered manifest, tarball and signature.
 * Skipped where bash, openssl or tar are missing.
 */
const ROOT = join(__dirname, '..', '..', '..', '..').replace(/\\/g, '/');
const has = (c: string, a: string[]) => spawnSync(c, a).status === 0;
const ok = has('bash', ['--version']) && has('openssl', ['version']) && has('bash', ['-c', 'tar --version']);
const d = ok ? describe : describe.skip;

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

d('release pipeline (INS-11)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bz-rel-')).replace(/\\/g, '/');
  const VERSION = '1.2.3';
  const NAME = `betazen-sip-${VERSION}`;
  const dist = `${tmp}/dist-release`;
  const out = `${tmp}/site`;
  const bash = (script: string, args: string[], env: Record<string, string> = {}, cwd = tmp) => {
    const r = spawnSync('bash', [script, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const sh = (cmd: string, cwd = tmp) => spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });

  // throwaway keys (never the owner's)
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

  // fake release tree + tarball
  const tree = `${dist}/${NAME}`;
  mkdirSync(`${tree}/release`, { recursive: true });
  const installSh = '#!/usr/bin/env bash\necho fake installer\n';
  writeFileSync(`${tree}/install.sh`, installSh);
  writeFileSync(`${tree}/release/payload.txt`, 'payload\n');
  const bundleManifest = `version ${VERSION}\ncommit abc\nfile ${sha('payload\n')}  payload.txt\n`;
  writeFileSync(`${tree}/release/MANIFEST`, bundleManifest);
  const tarball = `${dist}/${NAME}.tar.gz`;
  let manifestRaw: Buffer;
  const manifestPath = `${tree}/release-manifest.json`;

  beforeAll(() => {
    expect(sh(`tar -czf ${NAME}.tar.gz ${NAME}`, dist).status).toBe(0);
    const tb = readFileSync(tarball);
    const m = {
      schema: 1,
      product: 'betazen-sip-controller',
      version: VERSION,
      channel: 'stable',
      publishedAt: '2026-12-12T00:00:00.000Z',
      minUpgradeFrom: '0.6.0',
      os: ['ubuntu-24.04'],
      arch: ['x86_64'],
      artifact: { file: `${NAME}.tar.gz`, bytes: tb.length, sha256: sha(tb) },
      installerSha256: sha(installSh),
      bundleManifestSha256: sha(bundleManifest),
      migrations: ['0001_init'],
      irreversibleMigrations: [],
      disruptive: false,
      restartsAsterisk: false,
      changelog: 'test',
      rollbackNotes: '',
    };
    manifestRaw = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    writeFileSync(manifestPath, manifestRaw);
    const s = bash(`${ROOT}/scripts/sign-release.sh`, [manifestPath, privPem]);
    expect(s.code).toBe(0);
    const p = bash(`${ROOT}/scripts/publish-release.sh`, ['--dist', dist, '--version', VERSION, '--pubkey', pubPem, '--out', out]);
    expect(p.out).toContain(`published ${VERSION}`);
    expect(p.code).toBe(0);
  }, 120_000);

  it('the signed manifest verifies in Node and has the new field', () => {
    const sig = readFileSync(`${manifestPath}.sig`, 'utf8');
    const m = verifyManifest(manifestRaw, sig, pubText);
    expect(m.bundleManifestSha256).toBe(sha(bundleManifest));
    expect(ReleaseManifest.safeParse(JSON.parse(manifestRaw.toString())).success).toBe(true);
  });

  it('the same signature verifies with the helper verify function, and tampering does not', () => {
    const src = readFileSync(join(ROOT, 'deploy', 'bz-helper'), 'utf8');
    const i = src.indexOf('verify_release_sig() {');
    const fn = src.slice(i, src.indexOf('\n}\n', i) + 3);
    writeFileSync(`${tmp}/vfn.sh`, fn);
    const run = (manifest: string, sig: string, key: string) =>
      sh(`. ./vfn.sh; RELEASE_KEY=${key}; verify_release_sig ${manifest} ${sig} ${tmp}`).status;
    expect(run(manifestPath, `${manifestPath}.sig`, pubPem)).toBe(0);
    expect(run(manifestPath, `${manifestPath}.sig`, otherPub)).not.toBe(0);
    writeFileSync(`${tmp}/tampered.json`, Buffer.concat([manifestRaw, Buffer.from(' ')]));
    expect(run(`${tmp}/tampered.json`, `${manifestPath}.sig`, pubPem)).not.toBe(0);
    const sigB = Buffer.from(readFileSync(`${manifestPath}.sig`, 'utf8'), 'base64');
    sigB[0] = (sigB[0] ?? 0) ^ 1;
    writeFileSync(`${tmp}/badsig`, sigB.toString('base64'));
    expect(run(manifestPath, `${tmp}/badsig`, pubPem)).not.toBe(0);
    // Node agrees
    expect(() => verifyManifest(Buffer.concat([manifestRaw, Buffer.from(' ')]), readFileSync(`${manifestPath}.sig`, 'utf8'), pubText)).toThrow(/signature/);
    expect(() => verifyManifest(manifestRaw, sigB.toString('base64'), pubText)).toThrow(/signature/);
  });

  it('publish writes the layout the Update Center and the helper read', () => {
    for (const f of [
      'release-signing.pub',
      'bootstrap.sh',
      'SHA256SUMS',
      `${VERSION}/release-manifest.json`,
      `${VERSION}/release-manifest.json.sig`,
      `${VERSION}/${NAME}.tar.gz`,
      'stable/release-manifest.json',
      'stable/release-manifest.json.sig',
    ]) {
      expect(existsSync(`${out}/${f}`)).toBe(true);
    }
    const sums = readFileSync(`${out}/SHA256SUMS`, 'utf8');
    expect(sums).toContain('bootstrap.sh');
    expect(sums).toContain(`${VERSION}/${NAME}.tar.gz`);
    expect(readFileSync(`${out}/stable/release-manifest.json`)).toEqual(manifestRaw);
  });

  it('publish refuses an existing version, a wrong key, and a tampered tarball or manifest', () => {
    const base = ['--dist', dist, '--version', VERSION, '--out', out];
    expect(bash(`${ROOT}/scripts/publish-release.sh`, [...base, '--pubkey', pubPem]).out).toContain('immutable');
    expect(bash(`${ROOT}/scripts/publish-release.sh`, ['--dist', dist, '--version', VERSION, '--out', `${tmp}/site2`, '--pubkey', otherPub]).out).toContain('does not verify');
    // tampered copy of the dist tree
    const bad = `${tmp}/dist-bad`;
    mkdirSync(`${bad}/${NAME}`, { recursive: true });
    copyFileSync(tarball, `${bad}/${NAME}.tar.gz`);
    copyFileSync(manifestPath, `${bad}/${NAME}/release-manifest.json`);
    copyFileSync(`${manifestPath}.sig`, `${bad}/${NAME}/release-manifest.json.sig`);
    writeFileSync(`${bad}/${NAME}.tar.gz`, Buffer.concat([readFileSync(tarball), Buffer.from('x')]));
    const t = bash(`${ROOT}/scripts/publish-release.sh`, ['--dist', bad, '--version', VERSION, '--out', `${tmp}/site3`, '--pubkey', pubPem]);
    expect(t.code).not.toBe(0);
    expect(t.out).toMatch(/size differs|SHA-256 differs/);
    writeFileSync(`${bad}/${NAME}/release-manifest.json`, Buffer.concat([manifestRaw, Buffer.from(' ')]));
    const t2 = bash(`${ROOT}/scripts/publish-release.sh`, ['--dist', bad, '--version', VERSION, '--out', `${tmp}/site4`, '--pubkey', pubPem]);
    expect(t2.code).not.toBe(0);
    expect(t2.out).toContain('does not verify');
    expect(existsSync(`${tmp}/site3/${VERSION}`)).toBe(false);
  });

  describe('bootstrap.sh (test mode: file://, no root, no hand-over)', () => {
    const run = (site: string, fingerprint = fpr, dest = `${tmp}/dest-${Math.random().toString(36).slice(2)}`) => ({
      dest,
      ...bash(`${ROOT}/scripts/bootstrap.sh`, ['--base', pathToFileURL(site).href, '--version', VERSION, '--key-sha256', fingerprint], { BZ_BOOTSTRAP_TEST: '1', BZ_BOOTSTRAP_DIR: dest }),
    });
    const clone = (name: string) => {
      const dst = `${tmp}/${name}`;
      expect(sh(`cp -r ${out} ${dst}`).status).toBe(0);
      return dst;
    };

    it('verifies key, signature, archive and puts the manifest next to install.sh', () => {
      const r = run(out);
      expect(r.out).toContain('BOOTSTRAP-VERIFIED');
      expect(r.code).toBe(0);
      expect(existsSync(`${r.dest}/install.sh`)).toBe(true);
      expect(readFileSync(`${r.dest}/release-manifest.json`)).toEqual(manifestRaw);
      expect(existsSync(`${r.dest}/release-manifest.json.sig`)).toBe(true);
    });

    it('refuses a wrong fingerprint', () => {
      const r = run(out, 'f'.repeat(64));
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('fingerprint');
      expect(existsSync(`${r.dest}/install.sh`)).toBe(false);
    });

    it('refuses a swapped signing key even when the manifest is signed by it', () => {
      const s = clone('site-key');
      copyFileSync(otherPub, `${s}/release-signing.pub`);
      const r = run(s);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('fingerprint');
    });

    it('refuses a tampered manifest, tarball and signature', () => {
      const m = clone('site-m');
      writeFileSync(`${m}/${VERSION}/release-manifest.json`, Buffer.concat([manifestRaw, Buffer.from(' ')]));
      const rm = run(m);
      expect(rm.code).not.toBe(0);
      expect(rm.out).toContain('NOT valid');

      const t = clone('site-t');
      writeFileSync(`${t}/${VERSION}/${NAME}.tar.gz`, Buffer.concat([readFileSync(tarball), Buffer.from('x')]));
      const rt = run(t);
      expect(rt.code).not.toBe(0);
      expect(rt.out).toMatch(/download failed|size does not match|SHA-256 does not match|cannot be read/);
      expect(existsSync(`${rt.dest}/install.sh`)).toBe(false);

      const f = clone('site-f');
      const flipped = Buffer.from(readFileSync(tarball));
      flipped[flipped.length - 20] = (flipped[flipped.length - 20] ?? 0) ^ 1;
      writeFileSync(`${f}/${VERSION}/${NAME}.tar.gz`, flipped);
      const rf = run(f);
      expect(rf.code).not.toBe(0);
      expect(rf.out).toContain('SHA-256 does not match');

      const s = clone('site-s');
      const sig = Buffer.from(readFileSync(`${manifestPath}.sig`, 'utf8'), 'base64');
      sig[10] = (sig[10] ?? 0) ^ 4;
      writeFileSync(`${s}/${VERSION}/release-manifest.json.sig`, sig.toString('base64'));
      const rs = run(s);
      expect(rs.code).not.toBe(0);
      expect(rs.out).toContain('NOT valid');
    });

    it('refuses a non-https base outside test mode', () => {
      const r = bash(`${ROOT}/scripts/bootstrap.sh`, ['--base', 'http://example.com/x', '--version', VERSION, '--key-sha256', fpr]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('https');
    });
  });

  // ---- crafted releases (signed with the throwaway key): a hostile archive must be refused by content alone
  const tarEntry = (name: string, type: string, link = '', data = ''): Buffer => {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write(link, 157, 100);
    h.write('ustar\0' + '00', 257);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    const body = Buffer.alloc(Math.ceil(data.length / 512) * 512);
    body.write(data);
    return Buffer.concat([h, body]);
  };
  const craftedSite = (name: string, ver: string, entries: Buffer[], dir = `${tmp}/${name}-dist`, siteDir = `${tmp}/${name}-site`) => {
    const n = `betazen-sip-${ver}`;
    mkdirSync(`${dir}/${n}`, { recursive: true });
    const tb = gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
    writeFileSync(`${dir}/${n}.tar.gz`, tb);
    const inst = Buffer.from(installSh);
    const man = Buffer.from(`version ${ver}\n`);
    const m = {
      schema: 1, product: 'betazen-sip-controller', version: ver, channel: 'stable', publishedAt: '2026-12-12T00:00:00.000Z',
      minUpgradeFrom: '0.6.0', os: ['ubuntu-24.04'], arch: ['x86_64'],
      artifact: { file: `${n}.tar.gz`, bytes: tb.length, sha256: sha(tb) },
      installerSha256: sha(inst), bundleManifestSha256: sha(man),
      migrations: ['0001_init'], irreversibleMigrations: [], disruptive: false, restartsAsterisk: false, changelog: 'test', rollbackNotes: '',
    };
    writeFileSync(`${dir}/${n}/release-manifest.json`, JSON.stringify(m, null, 2) + '\n');
    expect(bash(`${ROOT}/scripts/sign-release.sh`, [`${dir}/${n}/release-manifest.json`, privPem]).code).toBe(0);
    return { dir, siteDir, n, inst, man };
  };
  const goodEntries = (n: string, inst: Buffer, man: Buffer) => [
    tarEntry(`${n}/install.sh`, '0', '', inst.toString()),
    tarEntry(`${n}/release/MANIFEST`, '0', '', man.toString()),
  ];
  const publishCrafted = (c: { dir: string; siteDir: string }, ver: string, extra: string[] = []) =>
    bash(`${ROOT}/scripts/publish-release.sh`, ['--dist', c.dir, '--version', ver, '--pubkey', pubPem, '--out', c.siteDir, ...extra]);

  describe('hostile archives and the channel pointer', () => {
    const bootstrapOf = (siteDir: string, ver: string, dest: string) =>
      bash(`${ROOT}/scripts/bootstrap.sh`, ['--base', pathToFileURL(siteDir).href, '--version', ver, '--key-sha256', fpr], { BZ_BOOTSTRAP_TEST: '1', BZ_BOOTSTRAP_DIR: dest });
    const trial = (name: string, mk: (n: string, inst: Buffer, man: Buffer) => Buffer[]) => {
      const ver = '1.2.4';
      const n = `betazen-sip-${ver}`;
      const inst = Buffer.from(installSh);
      const man = Buffer.from(`version ${ver}\n`);
      const c = craftedSite(name, ver, mk(n, inst, man));
      // hand-build the site (publish-release would refuse nothing here: the hostile parts are in the content)
      mkdirSync(`${c.siteDir}/${ver}`, { recursive: true });
      copyFileSync(`${c.dir}/${n}.tar.gz`, `${c.siteDir}/${ver}/${n}.tar.gz`);
      copyFileSync(`${c.dir}/${n}/release-manifest.json`, `${c.siteDir}/${ver}/release-manifest.json`);
      copyFileSync(`${c.dir}/${n}/release-manifest.json.sig`, `${c.siteDir}/${ver}/release-manifest.json.sig`);
      copyFileSync(pubPem, `${c.siteDir}/release-signing.pub`);
      const dest = `${tmp}/dest-${name}`;
      return { ...bootstrapOf(c.siteDir, ver, dest), dest };
    };

    it('the same crafted layout passes when it is clean (control)', () => {
      const r = trial('clean', (n, i, m) => goodEntries(n, i, m));
      expect(r.out).toContain('BOOTSTRAP-VERIFIED');
    });
    it('refuses a path outside the release directory (../) before extraction', () => {
      const r = trial('trav', (n, i, m) => [...goodEntries(n, i, m), tarEntry(`${n}/../evil`, '0', '', 'x')]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('paths outside');
      expect(existsSync(r.dest)).toBe(false);
    });
    it('refuses a symbolic link and a hard link', () => {
      const a = trial('sym', (n, i, m) => [...goodEntries(n, i, m), tarEntry(`${n}/lnk`, '2', '/etc/passwd')]);
      expect(a.code).not.toBe(0);
      expect(a.out).toContain('links or special files');
      expect(existsSync(a.dest)).toBe(false);
      const b = trial('hard', (n, i, m) => [...goodEntries(n, i, m), tarEntry(`${n}/hl`, '1', `${n}/install.sh`)]);
      expect(b.code).not.toBe(0);
      expect(b.out).toContain('links or special files');
    });
    it('still refuses an early link when thousands of entries follow (no SIGPIPE bypass)', () => {
      const many: Buffer[] = [];
      for (let k = 0; k < 4000; k++) many.push(tarEntry(`betazen-sip-1.2.4/release/f-${k}-${'x'.repeat(60)}`, '0', '', 'a'));
      const r = trial('sigpipe', (n, i, m) => [tarEntry(`${n}/lnk`, '2', '/etc/passwd'), ...goodEntries(n, i, m), ...many]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain('links or special files');
      expect(existsSync(r.dest)).toBe(false);
    });
    it('ignores BZ_BOOTSTRAP_DIR outside test mode (a real run always uses /root/betazen-sip-<v>)', () => {
      const r = bash(`${ROOT}/scripts/bootstrap.sh`, ['--base', 'https://127.0.0.1:1/x', '--version', VERSION, '--key-sha256', fpr], { BZ_BOOTSTRAP_DIR: `${tmp}/should-not-exist` });
      expect(r.code).not.toBe(0);
      expect(existsSync(`${tmp}/should-not-exist`)).toBe(false);
      expect(readFileSync(`${ROOT}/scripts/bootstrap.sh`, 'utf8')).toContain('[ "$TEST" != 1 ] || DEST=');
    });
    it('does not move the channel pointer back to an older version unless --allow-downgrade is given', () => {
      const site = `${tmp}/ptr-site`;
      const hi = craftedSite('ptr-hi', '1.5.0', goodEntries('betazen-sip-1.5.0', Buffer.from(installSh), Buffer.from('version 1.5.0\n')), `${tmp}/ptr-dist`, site);
      expect(publishCrafted(hi, '1.5.0').code).toBe(0);
      const lo = craftedSite('ptr-lo', '1.4.0', goodEntries('betazen-sip-1.4.0', Buffer.from(installSh), Buffer.from('version 1.4.0\n')), `${tmp}/ptr-dist`, site);
      const r = publishCrafted(lo, '1.4.0');
      expect(r.code).toBe(0);
      expect(r.out).toContain('left unchanged');
      expect(readFileSync(`${site}/stable/release-manifest.json`, 'utf8')).toContain('"version": "1.5.0"');
      expect(existsSync(`${site}/1.4.0/betazen-sip-1.4.0.tar.gz`)).toBe(true);
      const lo2 = craftedSite('ptr-lo2', '1.3.0', goodEntries('betazen-sip-1.3.0', Buffer.from(installSh), Buffer.from('version 1.3.0\n')), `${tmp}/ptr-dist`, site);
      expect(publishCrafted(lo2, '1.3.0', ['--allow-downgrade']).code).toBe(0);
      expect(readFileSync(`${site}/stable/release-manifest.json`, 'utf8')).toContain('"version": "1.3.0"');
    });
  });

  describe('install.sh signed chain check (verify_signed_chain)', () => {
    const src = readFileSync(join(ROOT, 'install.sh'), 'utf8');
    const i = src.indexOf('verify_signed_chain() {');
    const fn = src.slice(i, src.indexOf('\n}\n', i) + 3).replace('/etc/betazen-sip/release-signing.pub', pubPem);
    const check = (dir: string) => {
      writeFileSync(`${tmp}/chain.sh`, `ok() { :; }\npf_fail() { echo "PF: $*"; }\nSCRIPT_DIR=${dir}\nBUNDLE_DIR=${dir}/release\n${fn}\nverify_signed_chain\n`);
      return sh('bash chain.sh').stdout;
    };
    const stage = (name: string) => {
      const dir = `${tmp}/${name}`;
      expect(sh(`mkdir -p ${dir} && cp -r ${tree}/install.sh ${tree}/release ${tree}/release-manifest.json ${tree}/release-manifest.json.sig ${dir}/`).status).toBe(0);
      return dir;
    };

    it('passes for the genuine tree', () => {
      expect(check(stage('chain-ok'))).not.toContain('PF:');
    });
    it('passes (nothing to check) without a manifest', () => {
      const dir = stage('chain-none');
      sh(`rm -f ${dir}/release-manifest.json ${dir}/release-manifest.json.sig`);
      expect(check(dir)).not.toContain('PF:');
    });
    it('fails for a modified installer, a modified bundle manifest, a bad signature and a missing .sig', () => {
      const a = stage('chain-inst');
      writeFileSync(`${a}/install.sh`, installSh + '# evil\n');
      expect(check(a)).toContain('installerSha256');
      const b = stage('chain-bundle');
      writeFileSync(`${b}/release/MANIFEST`, bundleManifest + 'file 00  evil\n');
      expect(check(b)).toContain('bundleManifestSha256');
      const c = stage('chain-sig');
      writeFileSync(`${c}/release-manifest.json`, Buffer.concat([manifestRaw, Buffer.from(' ')]));
      expect(check(c)).toContain('signature does not match');
      const e = stage('chain-nosig');
      sh(`rm -f ${e}/release-manifest.json.sig`);
      expect(check(e)).toContain('must both sit next to');
    });
  });
});
