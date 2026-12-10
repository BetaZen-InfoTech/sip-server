import { generateKeyPairSync, sign } from 'node:crypto';
import { ManifestError, compareVersions, keyFingerprint, verifyManifest } from '../../src/ops/release-manifest';

const manifest = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  product: 'betazen-sip-controller',
  version: '0.7.0',
  channel: 'stable',
  publishedAt: '2026-12-01T00:00:00Z',
  minUpgradeFrom: '0.6.0',
  os: ['ubuntu-24.04'],
  arch: ['x86_64'],
  artifact: { file: 'betazen-sip-0.7.0.tar.gz', bytes: 1234, sha256: 'a'.repeat(64) },
  installerSha256: 'b'.repeat(64),
  migrations: ['0001_init'],
  irreversibleMigrations: [],
  disruptive: false,
  restartsAsterisk: false,
  changelog: 'x',
  rollbackNotes: 'y',
  ...over,
});

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), priv: privateKey };
}
const signed = (m: unknown, priv: ReturnType<typeof keys>['priv']) => {
  const raw = Buffer.from(JSON.stringify(m));
  return { raw, sig: sign(null, raw, priv).toString('base64') };
};

describe('release manifest', () => {
  it('accepts a correctly signed manifest', () => {
    const k = keys();
    const { raw, sig } = signed(manifest(), k.priv);
    expect(verifyManifest(raw, sig, k.pem).version).toBe('0.7.0');
    expect(keyFingerprint(k.pem)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects another key, a changed byte and a malformed signature', () => {
    const k = keys();
    const other = keys();
    const { raw, sig } = signed(manifest(), k.priv);
    expect(() => verifyManifest(raw, sig, other.pem)).toThrow(expect.objectContaining({ code: 'signature_invalid' }));
    const tampered = Buffer.from(raw.toString().replace('0.7.0', '0.7.1'));
    expect(() => verifyManifest(tampered, sig, k.pem)).toThrow(ManifestError);
    expect(() => verifyManifest(raw, 'not base64!', k.pem)).toThrow(expect.objectContaining({ code: 'signature_invalid' }));
    expect(() => verifyManifest(raw, Buffer.alloc(10).toString('base64'), k.pem)).toThrow(expect.objectContaining({ code: 'signature_invalid' }));
  });

  it('rejects a signed but invalid manifest', () => {
    const k = keys();
    for (const bad of [manifest({ product: 'other' }), manifest({ version: '1.2' }), manifest({ extra: 1 }), manifest({ artifact: { file: '../x.tar.gz', bytes: 1, sha256: 'a'.repeat(64) } })]) {
      const { raw, sig } = signed(bad, k.priv);
      expect(() => verifyManifest(raw, sig, k.pem)).toThrow(expect.objectContaining({ code: 'manifest_invalid' }));
    }
  });

  it('compares versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('0.6.1', '0.6.1')).toBe(0);
    expect(compareVersions('0.6.0', '0.6.1')).toBe(-1);
  });
});
