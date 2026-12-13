import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Transcript text encrypted at rest (AI-08, ADR-113). AES-256-GCM, a fresh 96-bit nonce per row, the data key
 * derived from the master keyring (HKDF purpose `ai-transcripts`) and the additional authenticated data
 * bound to the row's place: `<transcript id>|<sequence>` for a segment, `<transcript id>|summary` for the
 * summary. A row copied to another transcript or position therefore fails authentication.
 */
export interface EncBlob { v: 1; n: string; c: string; t: string }

const VERSION = 1 as const;

export class TranscriptCrypto {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('transcript data key must be 32 bytes');
  }

  static segmentAad(transcriptId: string, seq: number): string {
    return `${transcriptId}|${seq}`;
  }
  static summaryAad(transcriptId: string): string {
    return `${transcriptId}|summary`;
  }

  seal(payload: unknown, aad: string): EncBlob {
    const nonce = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, nonce);
    c.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
    return { v: VERSION, n: nonce.toString('base64'), c: ct.toString('base64'), t: c.getAuthTag().toString('base64') };
  }

  open<T>(blob: EncBlob, aad: string): T {
    if (!blob || blob.v !== VERSION) throw new Error('unsupported transcript encryption version');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(blob.n, 'base64'));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(Buffer.from(blob.t, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(blob.c, 'base64')), d.final()]).toString('utf8')) as T;
  }
}
