import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

/**
 * Signed release manifest (ADR-50). The signature is Ed25519 over the exact manifest bytes, raw
 * 64 bytes, base64. The public key is pinned on the server (/etc/betazen-sip/release-signing.pub)
 * and can only be set from the console, never from the panel.
 */

const ver = z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/);
export const ReleaseManifest = z
  .object({
    schema: z.literal(1),
    product: z.literal('betazen-sip-controller'),
    version: ver,
    channel: z.enum(['stable', 'beta']),
    publishedAt: z.string().datetime({ offset: true }),
    minUpgradeFrom: ver,
    os: z.array(z.literal('ubuntu-24.04')).min(1),
    arch: z.array(z.literal('x86_64')).min(1),
    artifact: z
      .object({
        file: z.string().regex(/^betazen-sip-\d{1,3}\.\d{1,3}\.\d{1,3}\.tar\.gz$/),
        bytes: z.number().int().min(1).max(1_073_741_824),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict(),
    installerSha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** SHA-256 of release/MANIFEST inside the artifact (INS-11); optional so 0.7.0 manifests stay valid. */
    bundleManifestSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    migrations: z.array(z.string().regex(/^[0-9]{4}_[a-z0-9_]{1,60}$/)).max(200),
    irreversibleMigrations: z.array(z.string()).max(200),
    disruptive: z.boolean(),
    restartsAsterisk: z.boolean(),
    changelog: z.string().max(65_536),
    rollbackNotes: z.string().max(8192),
  })
  .strict();
export type ReleaseManifestT = z.infer<typeof ReleaseManifest>;

export class ManifestError extends Error {
  override readonly name = 'ManifestError';
  constructor(
    readonly code: 'signature_invalid' | 'manifest_invalid',
    message: string,
  ) {
    super(message);
  }
}

export const MAX_MANIFEST_BYTES = 262_144;

export function verifyManifest(raw: Buffer, sigB64: string, publicKeyPem: string): ReleaseManifestT {
  if (raw.length > MAX_MANIFEST_BYTES) throw new ManifestError('manifest_invalid', 'the manifest is too large');
  let sig: Buffer;
  try {
    const s = sigB64.trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length > 200) throw new Error('bad base64');
    sig = Buffer.from(s, 'base64');
    if (sig.length !== 64) throw new Error('bad length');
  } catch {
    throw new ManifestError('signature_invalid', 'the signature is not a base64 Ed25519 signature');
  }
  let ok = false;
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('not ed25519');
    ok = verify(null, raw, key, sig);
  } catch {
    ok = false;
  }
  if (!ok) throw new ManifestError('signature_invalid', 'the manifest signature does not match the pinned release key');
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ManifestError('manifest_invalid', 'the manifest is not valid JSON');
  }
  const p = ReleaseManifest.safeParse(json);
  if (!p.success) throw new ManifestError('manifest_invalid', `the manifest is invalid: ${p.error.issues[0]?.path.join('.') ?? ''} ${p.error.issues[0]?.message ?? ''}`.trim());
  return p.data;
}

/** SHA-256 (hex) of the SPKI DER of the key: what the panel shows as the key fingerprint. */
export function keyFingerprint(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}
