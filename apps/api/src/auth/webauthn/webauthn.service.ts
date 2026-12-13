import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Long } from 'mongodb';
import type { Store, Tx } from '../../database/mongo';
import { isDuplicateKey } from '../../database/mongo';
import { ApiError } from '../../http/http-support';
import type { AuditLog } from '../../security/audit-log';
import { hmacSha256Hex, sha256Hex } from '../../security/crypto-util';
import { p15col } from '../../security/p15-security';
import type { OwnerAuthService, RequestMeta, SessionInfo } from '../owner-auth.service';
import { b64urlDecode, b64urlEncode } from './b64url';
import { CborError, decodeCbor, decodeFirst } from './cbor';
import { CoseError, coseToKey, verifySignature, type CoseAlg } from './cose';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
  WebAuthnCredentialView,
  WebAuthnStatus,
} from './types';

/**
 * WebAuthn security keys as an additional second factor (SEC-05, ADR-79). Attestation is requested
 * as `none` and never trusted: any authenticator is accepted, the key that signs later logins is
 * what matters. The relying party is the active production admin hostname, so the feature is
 * unavailable on the IP address (no browser-trusted certificate, no secure context).
 */

export const WEBAUTHN_LIMITS = { maxCredentials: 10, challengeTtlMs: 2 * 60_000 } as const;
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

interface CredDoc {
  _id: string;
  owner_id: string;
  credential_id: string;
  public_key: string;
  alg: number;
  sign_count: number | Long;
  rp_id: string;
  name: string;
  created_at: Date;
  transports?: string[];
  aaguid?: string;
  backup_eligible?: boolean;
  backup_state?: boolean;
  last_used_at?: Date | null;
}
interface ChallengeRow {
  _id: string;
  purpose: 'register' | 'authenticate';
  challenge_hash: string;
  rp_id: string;
  expires_at: Date;
  created_at: Date;
  owner_id?: string;
  auth_challenge_id?: string;
  session_id?: string;
  used_at?: Date | null;
}

export interface WebAuthnDeps {
  store: Store;
  audit: AuditLog;
  auth: OwnerAuthService;
  now: () => Date;
  activeAdminHost: () => Promise<string | null>;
  hmacKey: Buffer;
  override?: { rpIdOverride?: string; originOverride?: string };
}

const fail = (code: string, message: string, status = 422) => new ApiError(status, code, message);

function guid(b: Buffer): string {
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function parseClientData(b64: unknown): { data: ClientData; raw: Buffer } | null {
  const raw = b64urlDecode(b64, 4096);
  if (!raw) return null;
  try {
    const j = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    if (typeof j.type !== 'string' || typeof j.challenge !== 'string' || typeof j.origin !== 'string') return null;
    return { data: { type: j.type, challenge: j.challenge, origin: j.origin, crossOrigin: j.crossOrigin === true }, raw };
  } catch {
    return null;
  }
}

interface AuthData {
  rpIdHash: Buffer;
  flags: number;
  counter: number;
  rest: Buffer;
}
function parseAuthData(buf: Buffer): AuthData | null {
  if (buf.length < 37) return null;
  return { rpIdHash: buf.subarray(0, 32), flags: buf.readUInt8(32), counter: buf.readUInt32BE(33), rest: buf.subarray(37) };
}

export class WebAuthnService {
  constructor(private readonly d: WebAuthnDeps) {}

  private creds() {
    return p15col<CredDoc>(this.d.store, 'webauthn_credentials');
  }
  private chals() {
    return p15col<ChallengeRow>(this.d.store, 'webauthn_challenges');
  }

  private chHash(challengeB64: string): string {
    return hmacSha256Hex(this.d.hmacKey, challengeB64);
  }

  private async rp(): Promise<{ rpId: string | null; origin: string | null; reason: string | null }> {
    const o = this.d.override;
    if (o?.rpIdOverride) return { rpId: o.rpIdOverride, origin: o.originOverride ?? `https://${o.rpIdOverride}`, reason: null };
    const host = await this.d.activeAdminHost();
    if (!host) return { rpId: null, origin: null, reason: 'Activate a production certificate for the admin hostname (Domains & SSL). Security keys need a browser-trusted HTTPS hostname, not the IP address.' };
    return { rpId: host, origin: `https://${host}`, reason: null };
  }

  private toView(c: CredDoc): WebAuthnCredentialView {
    return {
      id: c._id,
      name: c.name,
      createdAt: new Date(c.created_at).toISOString(),
      lastUsedAt: c.last_used_at ? new Date(c.last_used_at).toISOString() : null,
      transports: c.transports ?? [],
      backupEligible: c.backup_eligible ?? null,
      alg: c.alg,
    };
  }

  async status(requestHost: string | null): Promise<WebAuthnStatus> {
    const [rp, list] = await Promise.all([this.rp(), this.creds().find({}).sort({ created_at: 1 }).toArray()]);
    let blockedReason = rp.reason;
    if (!blockedReason && rp.rpId && requestHost !== rp.rpId) blockedReason = `Open the panel at https://${rp.rpId} to use security keys (you are on ${requestHost ?? 'an unknown host'}).`;
    return { available: !blockedReason, blockedReason, rpId: rp.rpId, origin: rp.origin, credentials: list.map((c) => this.toView(c)) };
  }

  async count(): Promise<number> {
    return this.creds().countDocuments({});
  }

  /** Credentials exist and the request host is the relying party (used by /auth/state). */
  async availableFor(requestHost: string | null): Promise<boolean> {
    const rp = await this.rp();
    if (!rp.rpId || requestHost !== rp.rpId) return false;
    return (await this.count()) > 0;
  }

  private async requireAvailable(requestHost: string | null): Promise<{ rpId: string; origin: string }> {
    const rp = await this.rp();
    if (!rp.rpId || !rp.origin) throw fail('webauthn_unavailable', rp.reason ?? 'security keys are not available', 409);
    if (requestHost !== rp.rpId) throw fail('webauthn_unavailable', `open the panel at https://${rp.rpId} to use security keys`, 409);
    return { rpId: rp.rpId, origin: rp.origin };
  }

  private async newChallenge(row: Omit<ChallengeRow, '_id' | 'challenge_hash' | 'created_at' | 'expires_at'>): Promise<string> {
    const challenge = b64urlEncode(randomBytes(32));
    const now = this.d.now();
    await this.chals().insertOne({
      _id: randomUUID(),
      ...row,
      challenge_hash: this.chHash(challenge),
      created_at: now,
      expires_at: new Date(now.getTime() + WEBAUTHN_LIMITS.challengeTtlMs),
    });
    return challenge;
  }

  async registrationOptions(session: SessionInfo, requestHost: string | null): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const { rpId } = await this.requireAvailable(requestHost);
    if ((await this.count()) >= WEBAUTHN_LIMITS.maxCredentials) throw fail('webauthn_limit', `at most ${WEBAUTHN_LIMITS.maxCredentials} security keys`, 409);
    const existing = await this.creds().find({ owner_id: session.ownerId }).toArray();
    const challenge = await this.newChallenge({ purpose: 'register', rp_id: rpId, owner_id: session.ownerId, session_id: session.sessionId });
    return {
      rp: { id: rpId, name: 'BetaZen SIP Controller' },
      user: { id: b64urlEncode(createHash('sha256').update(session.ownerId).digest()), name: session.email, displayName: 'Owner' },
      challenge,
      pubKeyCredParams: [-8, -7, -257].map((alg) => ({ type: 'public-key' as const, alg })),
      timeout: 120_000,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'discouraged', userVerification: 'preferred' },
      excludeCredentials: existing.map((c) => ({ type: 'public-key' as const, id: c.credential_id, ...(c.transports?.length ? { transports: c.transports } : {}) })),
    };
  }

  private async consumeChallenge(challengeB64: string, filter: Record<string, unknown>, tx?: Tx): Promise<ChallengeRow | null> {
    return this.chals().findOneAndUpdate(
      { challenge_hash: this.chHash(challengeB64), used_at: null, expires_at: { $gt: this.d.now() }, ...filter } as never,
      { $set: { used_at: this.d.now() } },
      { returnDocument: 'before', ...(tx ? { session: tx } : {}) },
    );
  }

  async verifyRegistration(session: SessionInfo, body: { name: string; credential: RegistrationResponseJSON }, requestHost: string | null, meta: RequestMeta): Promise<WebAuthnCredentialView> {
    const { rpId, origin } = await this.requireAvailable(requestHost);
    const name = (body.name ?? '').trim();
    if (!/^[\x20-\x7e]{1,60}$/.test(name)) throw fail('validation_failed', 'name must be 1-60 printable characters');
    const cred = body.credential;
    const invalid = (why: string) => {
      void this.d.audit.append({ actorType: 'owner', actorId: session.ownerId, action: 'auth.webauthn.register_failed', result: 'failure', ip: meta.ip, requestId: meta.requestId, details: { reason: why } }).catch(() => undefined);
      return fail('webauthn_invalid', `the security key response was rejected (${why})`);
    };
    if (!cred || cred.type !== 'public-key' || typeof cred.response !== 'object' || !cred.response) throw invalid('shape');
    const cd = parseClientData(cred.response.clientDataJSON);
    if (!cd) throw invalid('clientData');
    if (cd.data.type !== 'webauthn.create') throw invalid('type');
    if (cd.data.origin !== origin || cd.data.crossOrigin) throw invalid('origin');
    const row = await this.consumeChallenge(cd.data.challenge, { purpose: 'register', owner_id: session.ownerId, session_id: session.sessionId });
    if (!row) throw fail('webauthn_challenge_expired', 'the registration challenge is expired or already used; start again', 409);
    const att = b64urlDecode(cred.response.attestationObject, 16_384);
    if (!att) throw invalid('attestation');
    let attMap;
    try {
      attMap = decodeCbor(att);
    } catch (e) {
      throw invalid(e instanceof CborError ? e.message : 'cbor');
    }
    if (!(attMap instanceof Map)) throw invalid('attestation map');
    const authDataRaw = attMap.get('authData');
    if (!Buffer.isBuffer(authDataRaw)) throw invalid('authData');
    const ad = parseAuthData(authDataRaw);
    if (!ad) throw invalid('authData length');
    if (!ad.rpIdHash.equals(createHash('sha256').update(rpId).digest())) throw invalid('rpId');
    if (!(ad.flags & FLAG_UP) || !(ad.flags & FLAG_AT)) throw invalid('flags');
    if (ad.rest.length < 18) throw invalid('credential data');
    const aaguid = ad.rest.subarray(0, 16);
    const idLen = ad.rest.readUInt16BE(16);
    if (idLen < 1 || idLen > 1023 || ad.rest.length < 18 + idLen) throw invalid('credential id');
    const credIdBuf = ad.rest.subarray(18, 18 + idLen);
    const credId = b64urlEncode(credIdBuf);
    if (cred.rawId !== credId || cred.id !== credId) throw invalid('credential id mismatch');
    let coseBytes: Buffer;
    let alg: CoseAlg;
    try {
      const first = decodeFirst(ad.rest.subarray(18 + idLen));
      coseBytes = ad.rest.subarray(18 + idLen, 18 + idLen + first.length);
      alg = coseToKey(coseBytes).alg;
    } catch (e) {
      throw invalid(e instanceof CoseError || e instanceof CborError ? e.message : 'public key');
    }
    if ((await this.creds().countDocuments({ credential_id: credId })) > 0) throw fail('webauthn_credential_exists', 'this security key is already registered', 409);
    if ((await this.count()) >= WEBAUTHN_LIMITS.maxCredentials) throw fail('webauthn_limit', `at most ${WEBAUTHN_LIMITS.maxCredentials} security keys`, 409);
    const doc: CredDoc = {
      _id: randomUUID(),
      owner_id: session.ownerId,
      credential_id: credId,
      public_key: b64urlEncode(coseBytes),
      alg,
      sign_count: ad.counter > 0x7fffffff ? Long.fromNumber(ad.counter) : ad.counter,
      rp_id: rpId,
      name,
      created_at: this.d.now(),
      transports: (cred.response.transports ?? []).filter((t) => typeof t === 'string' && /^[a-z-]{2,20}$/.test(t)).slice(0, 6),
      aaguid: guid(aaguid),
      backup_eligible: !!(ad.flags & FLAG_BE),
      backup_state: !!(ad.flags & FLAG_BS),
      last_used_at: null,
    };
    try {
      await this.creds().insertOne(doc);
    } catch (e) {
      if (isDuplicateKey(e)) throw fail('webauthn_credential_exists', 'this security key is already registered', 409);
      throw e;
    }
    await this.d.audit.append({ actorType: 'owner', actorId: session.ownerId, action: 'auth.webauthn.registered', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webauthn_credential', targetId: doc._id, details: { name, alg } });
    return this.toView(doc);
  }

  async rename(id: string, name: string, actorId: string, meta: RequestMeta): Promise<WebAuthnCredentialView> {
    const n = (name ?? '').trim();
    if (!/^[\x20-\x7e]{1,60}$/.test(n)) throw fail('validation_failed', 'name must be 1-60 printable characters');
    const r = await this.creds().findOneAndUpdate({ _id: id }, { $set: { name: n } }, { returnDocument: 'after' });
    if (!r) throw new ApiError(404, 'not_found', 'security key not found');
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'auth.webauthn.renamed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webauthn_credential', targetId: id });
    return this.toView(r);
  }

  async remove(id: string, actorId: string, meta: RequestMeta): Promise<void> {
    const r = await this.creds().deleteOne({ _id: id });
    if (r.deletedCount !== 1) throw new ApiError(404, 'not_found', 'security key not found');
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'auth.webauthn.removed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webauthn_credential', targetId: id });
  }

  async assertionOptions(challengeToken: string, requestHost: string | null): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const { rpId } = await this.requireAvailable(requestHost);
    const ch = await this.d.store.db.collection('auth_challenges').findOne({ token_hash: sha256Hex(challengeToken), consumed_at: null, expires_at: { $gt: this.d.now() } });
    if (!ch) throw new ApiError(401, 'invalid_challenge', 'verification session is invalid or expired');
    const list = await this.creds().find({ owner_id: String(ch.owner_id) }).toArray();
    if (list.length === 0) throw fail('webauthn_unavailable', 'no security key is registered', 409);
    const challenge = await this.newChallenge({ purpose: 'authenticate', rp_id: rpId, owner_id: String(ch.owner_id), auth_challenge_id: String(ch._id) });
    return {
      challenge,
      rpId,
      timeout: 120_000,
      userVerification: 'preferred',
      allowCredentials: list.map((c) => ({ type: 'public-key' as const, id: c.credential_id, ...(c.transports?.length ? { transports: c.transports } : {}) })),
    };
  }

  /** Called inside OwnerAuthService's second-factor transaction. Returns false on any problem. */
  async verifyAssertion(tx: Tx, authChallengeId: string, ownerId: string, credential: unknown, requestHost: string | null): Promise<boolean> {
    const rp = await this.rp();
    if (!rp.rpId || !rp.origin || requestHost !== rp.rpId) return false;
    const c = credential as AuthenticationResponseJSON | null;
    if (!c || typeof c !== 'object' || c.type !== 'public-key' || !c.response || typeof c.id !== 'string') return false;
    const cd = parseClientData(c.response.clientDataJSON);
    if (!cd || cd.data.type !== 'webauthn.get' || cd.data.origin !== rp.origin || cd.data.crossOrigin) return false;
    const stored = await this.creds().findOne({ credential_id: c.id, owner_id: ownerId }, { session: tx });
    if (!stored) return false;
    const row = await this.consumeChallenge(cd.data.challenge, { purpose: 'authenticate', auth_challenge_id: authChallengeId, owner_id: ownerId }, tx);
    if (!row) return false;
    const adRaw = b64urlDecode(c.response.authenticatorData, 4096);
    const sig = b64urlDecode(c.response.signature, 1024);
    if (!adRaw || !sig) return false;
    const ad = parseAuthData(adRaw);
    if (!ad || !ad.rpIdHash.equals(createHash('sha256').update(rp.rpId).digest()) || !(ad.flags & FLAG_UP)) return false;
    let key;
    try {
      key = coseToKey(b64urlDecode(stored.public_key, 4096) ?? Buffer.alloc(0));
    } catch {
      return false;
    }
    const signed = Buffer.concat([adRaw, createHash('sha256').update(cd.raw).digest()]);
    if (!verifySignature(key.key, key.alg, signed, sig)) return false;
    const prev = Number(stored.sign_count);
    if ((prev > 0 || ad.counter > 0) && ad.counter <= prev) {
      await this.d.audit.append({ actorType: 'owner', actorId: ownerId, action: 'auth.webauthn.counter_regression', result: 'denied', targetType: 'webauthn_credential', targetId: stored._id, details: { stored: prev, received: ad.counter } }, tx);
      return false;
    }
    await this.creds().updateOne(
      { _id: stored._id },
      { $set: { sign_count: ad.counter > 0x7fffffff ? Long.fromNumber(ad.counter) : ad.counter, last_used_at: this.d.now(), backup_state: !!(ad.flags & FLAG_BS) } },
      { session: tx },
    );
    void FLAG_UV;
    return true;
  }
}
