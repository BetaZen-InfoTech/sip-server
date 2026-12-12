const RE = /^[A-Za-z0-9_-]*$/;

export function b64urlEncode(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

/** Strict base64url (no padding, no other alphabet); returns null on anything else. */
export function b64urlDecode(s: unknown, maxBytes = 65_536): Buffer | null {
  if (typeof s !== 'string' || s.length > Math.ceil((maxBytes * 4) / 3) + 4 || !RE.test(s) || s.length % 4 === 1) return null;
  return Buffer.from(s, 'base64url');
}
