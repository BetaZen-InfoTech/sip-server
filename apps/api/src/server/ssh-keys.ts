import { createHash } from 'node:crypto';

/**
 * Public key parsing for the SSH key manager (ADR-77). The helper repeats every check with
 * ssh-keygen; the fingerprint computed here must equal the one it computes.
 */
export class SshKeyError extends Error {
  constructor(
    readonly code: 'ssh_key_invalid' | 'ssh_key_weak',
    message: string,
  ) {
    super(message);
  }
}

export const KEY_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com', 'ssh-rsa'] as const;
export type KeyType = (typeof KEY_TYPES)[number];

export interface ParsedPublicKey {
  type: KeyType;
  /** Base64 key blob exactly as supplied. */
  blob: string;
  comment: string;
  fingerprint: string;
  bits: number | null;
}

export const MAX_KEY_LINE = 16_384;
export const LABEL_RE = /^[\x20-\x7e]{0,60}$/;

function readString(buf: Buffer, off: number): { value: Buffer; next: number } {
  if (off + 4 > buf.length) throw new SshKeyError('ssh_key_invalid', 'the key data is truncated');
  const n = buf.readUInt32BE(off);
  if (n > buf.length - off - 4) throw new SshKeyError('ssh_key_invalid', 'the key data is truncated');
  return { value: buf.subarray(off + 4, off + 4 + n), next: off + 4 + n };
}

export function fingerprintOf(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

/** Parses one public key line (no options). Throws SshKeyError. */
export function parsePublicKey(line: string): ParsedPublicKey {
  if (typeof line !== 'string' || line.length === 0) throw new SshKeyError('ssh_key_invalid', 'paste a public key line');
  if (line.length > MAX_KEY_LINE) throw new SshKeyError('ssh_key_invalid', 'the key line is too long');
  if (/[\r\n\0]/.test(line.trim())) throw new SshKeyError('ssh_key_invalid', 'paste exactly one key on one line');
  const parts = line.trim().split(/\s+/);
  const type = parts[0] as KeyType;
  if (!(KEY_TYPES as readonly string[]).includes(type)) {
    throw new SshKeyError('ssh_key_invalid', 'the line must start with a key type such as ssh-ed25519 (keys with options like command= or from= are not accepted)');
  }
  const blobText = parts[1];
  if (!blobText || !/^[A-Za-z0-9+/]+={0,3}$/.test(blobText)) throw new SshKeyError('ssh_key_invalid', 'the key data is not valid base64');
  const blob = Buffer.from(blobText, 'base64');
  const embedded = readString(blob, 0);
  if (embedded.value.toString('latin1') !== type) throw new SshKeyError('ssh_key_invalid', 'the key data does not match its declared type');
  let bits: number | null = null;
  if (type === 'ssh-rsa') {
    const e = readString(blob, embedded.next);
    const n = readString(blob, e.next);
    let mod = n.value;
    while (mod.length > 0 && mod[0] === 0) mod = mod.subarray(1);
    bits = mod.length === 0 ? 0 : (mod.length - 1) * 8 + (32 - Math.clz32(mod[0]!));
    if (bits < 3072) throw new SshKeyError('ssh_key_weak', `RSA keys need at least 3072 bits (this one has ${bits}); create an ed25519 key instead`);
  } else if (type === 'ssh-ed25519') {
    if (readString(blob, embedded.next).value.length !== 32) throw new SshKeyError('ssh_key_invalid', 'an ed25519 public key is 32 bytes');
  }
  const comment = parts.slice(2).join(' ').replace(/[^\x20-\x7e]/g, '').slice(0, 120);
  return { type, blob: blobText, comment, fingerprint: fingerprintOf(blob), bits };
}

/** Label for a managed key; refuses anything but printable ASCII. */
export function checkLabel(label: string): string {
  if (!LABEL_RE.test(label)) throw new SshKeyError('ssh_key_invalid', 'the label may contain printable ASCII only (60 characters at most)');
  return label.trim();
}
