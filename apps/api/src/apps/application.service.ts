import { randomUUID } from 'node:crypto';
import { isDuplicateKey, type Store, type Tx } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { hmacSha256Hex, randomToken, safeEqualHex } from '../security/crypto-util';
import { DEFAULT_SCOPES, parseMapping, type AppKind, type Scope } from './catalog';
import type { TokenBinding } from './binding'; // Phase 11 (type only)
import { CidrError, ipAllowed, normalizeCidrList } from './ip-allow'; // D13

export type AppStatus = 'pending' | 'configured' | 'tested' | 'active' | 'disabled' | 'error';

export interface ApplicationDoc {
  _id: string;
  name: string;
  kind: AppKind;
  status: AppStatus;
  scopes: Scope[];
  mapping: Record<string, unknown>;
  notes?: string;
  created_at: Date;
  updated_at: Date;
  last_token_at?: Date | null;
  /** D13: IPv4/IPv6 CIDRs the application's API clients may call from; absent or empty = no restriction. */
  allowed_cidrs?: string[];
  /** D13: lifetime of issued access tokens (300..86400); absent = TOKEN_TTL_SECONDS. */
  token_ttl_seconds?: number;
}

export interface CredentialDoc {
  _id: string;
  app_id: string;
  client_id: string;
  /** HMAC-SHA256 (server key) of the client secret; the secret itself is never stored. */
  secret_hash: string;
  label?: string;
  created_at: Date;
  revoked_at?: Date | null;
  /** D13: scheduled revocation (credential rotation overlap). Enforced at authentication time and swept into `revoked_at`. */
  revoke_at?: Date | null;
  last_used_at?: Date | null;
}

export interface AccessTokenDoc {
  _id: string;
  token_hash: string;
  app_id: string;
  credential_id: string;
  scopes: Scope[];
  /** Phase 11: the agency / tenant (workstation) / voice account the token is limited to; absent = the whole application. */
  binding?: TokenBinding | null;
  expires_at: Date;
  created_at: Date;
}

export class AppError extends Error {
  constructor(
    readonly code: 'not_found' | 'name_taken' | 'invalid_client' | 'app_disabled' | 'invalid_token' | 'invalid_state' | 'invalid_scope' | 'ip_not_allowed',
    message: string,
  ) {
    super(message);
  }
}

export interface RequestMeta {
  ip?: string | null;
  requestId?: string | null;
}

export const TOKEN_TTL_SECONDS = 3600;
export const MIN_TOKEN_TTL_SECONDS = 300;
export const MAX_TOKEN_TTL_SECONDS = 86_400;
const IP_DENIED_THROTTLE_MS = 60_000;
const MAX_ACTIVE_CREDENTIALS = 5;

/**
 * Application clients (blueprint §16): Bizenly, WAapi, WhatsApp Business Calling and custom apps.
 * Each authenticates with OAuth2 client credentials and receives a short-lived bearer token
 * carrying only the application's scopes.
 */
export class ApplicationService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly hmacKey: Buffer,
    private readonly now: () => Date,
  ) {}

  private apps() {
    return this.store.col<ApplicationDoc>('applications');
  }
  private creds() {
    return this.store.col<CredentialDoc>('app_credentials');
  }
  private tokens() {
    return this.store.col<AccessTokenDoc>('app_access_tokens');
  }

  private hash(value: string): string {
    return hmacSha256Hex(this.hmacKey, value);
  }

  async list() {
    return this.apps().find({}, { sort: { created_at: 1 } }).toArray();
  }

  async get(id: string): Promise<ApplicationDoc> {
    const a = await this.apps().findOne({ _id: id });
    if (!a) throw new AppError('not_found', 'application not found');
    return a;
  }

  async credentials(appId: string) {
    return this.creds().find({ app_id: appId }, { sort: { created_at: -1 }, projection: { secret_hash: 0 } }).toArray();
  }

  async create(input: { name: string; kind: AppKind; mapping: unknown; scopes?: Scope[]; notes?: string }, actorId: string, meta: RequestMeta = {}) {
    const mapping = parseMapping(input.kind, input.mapping);
    const now = this.now();
    const doc: ApplicationDoc = {
      _id: randomUUID(),
      name: input.name.trim(),
      kind: input.kind,
      status: 'pending',
      scopes: [...new Set(input.scopes ?? DEFAULT_SCOPES[input.kind])],
      mapping,
      ...(input.notes ? { notes: input.notes } : {}),
      created_at: now,
      updated_at: now,
    };
    try {
      await this.store.transaction(async (tx) => {
        await this.apps().insertOne(doc, { session: tx });
        await this.audit.append(
          {
            actorType: 'owner',
            actorId,
            action: 'application.created',
            result: 'success',
            ip: meta.ip,
            requestId: meta.requestId,
            targetType: 'application',
            targetId: doc._id,
            details: { name: doc.name, kind: doc.kind, scopes: doc.scopes },
          },
          tx,
        );
      });
    } catch (err) {
      if (isDuplicateKey(err)) throw new AppError('name_taken', 'an application with this name already exists');
      throw err;
    }
    return doc;
  }

  async update(id: string, input: { name?: string; mapping?: unknown; scopes?: Scope[]; notes?: string | null }, actorId: string, meta: RequestMeta = {}) {
    const app = await this.get(id);
    const set: Partial<ApplicationDoc> = { updated_at: this.now() };
    if (input.name !== undefined) set.name = input.name.trim();
    if (input.mapping !== undefined) {
      set.mapping = parseMapping(app.kind, input.mapping);
      if (app.kind === 'waapi' || app.kind === 'meta_whatsapp') {
        // Phase 11 (ADR-57): a mapping change must not leave an official Meta connection behind (QR switch, other number or WABA).
        const old = app.mapping as Record<string, unknown>;
        const nu = set.mapping as Record<string, unknown>;
        if (['phoneNumberId', 'wabaId', 'connectionType'].some((k) => old[k] !== undefined && old[k] !== nu[k])) {
          const n = await this.store.col<{ _id: string }>('meta_connections').countDocuments({ app_id: id });
          if (n > 0) throw new AppError('invalid_state', 'this application has WhatsApp (Meta) connections: remove them before changing the phone number id, the WABA or the connection type');
        }
      }
    }
    if (input.scopes !== undefined) set.scopes = [...new Set(input.scopes)];
    const unset = input.notes === null ? { notes: '' as const } : undefined;
    if (typeof input.notes === 'string') set.notes = input.notes;
    try {
      await this.store.transaction(async (tx) => {
        await this.apps().updateOne({ _id: id }, { $set: set, ...(unset ? { $unset: unset } : {}) }, { session: tx });
        if (input.scopes !== undefined) {
          // Narrowed scopes apply immediately: outstanding tokens carry the old set, so end them.
          await this.tokens().deleteMany({ app_id: id }, { session: tx });
        }
        await this.audit.append(
          {
            actorType: 'owner',
            actorId,
            action: 'application.updated',
            result: 'success',
            ip: meta.ip,
            requestId: meta.requestId,
            targetType: 'application',
            targetId: id,
            details: { fields: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined), scopes: set.scopes },
          },
          tx,
        );
      });
    } catch (err) {
      if (isDuplicateKey(err)) throw new AppError('name_taken', 'an application with this name already exists');
      throw err;
    }
    return this.get(id);
  }

  /**
   * 0.9.0 (D2/D3): edits the mapping of a Bizenly application inside the caller's transaction (workstation provisioning adds,
   * decommission removes). `edit` receives a deep copy of the stored mapping and returns the new one, which is re-validated with
   * parseMapping (so every cross-field rule still holds). Concurrent edits conflict on the application row and are retried by
   * the transaction. Returns the application as stored after the edit. Not an owner action: the caller audits.
   */
  async editBizenlyMappingTx(id: string, edit: (mapping: Record<string, unknown>) => Record<string, unknown>, tx: Tx): Promise<ApplicationDoc> {
    const app = await this.apps().findOne({ _id: id }, { session: tx });
    if (!app) throw new AppError('not_found', 'application not found');
    if (app.kind !== 'bizenly') throw new AppError('invalid_state', 'only Bizenly applications have workstation mappings');
    const mapping = parseMapping('bizenly', edit(structuredClone(app.mapping)));
    const updated_at = this.now();
    await this.apps().updateOne({ _id: id }, { $set: { mapping, updated_at } }, { session: tx });
    return { ...app, mapping, updated_at };
  }

  /** Owner decisions: activate, or disable (immediately revokes all tokens). */
  /** Phase 13 (ADR-63): called after an application's status changed (endpoint suspension, ticket revocation). Errors never undo the change. */
  private readonly statusListeners: ((appId: string, status: 'active' | 'disabled', actorId: string, meta: RequestMeta) => Promise<void>)[] = [];
  addStatusListener(fn: (appId: string, status: 'active' | 'disabled', actorId: string, meta: RequestMeta) => Promise<void>): void {
    this.statusListeners.push(fn);
  }

  async setStatus(id: string, status: 'active' | 'disabled', actorId: string, meta: RequestMeta = {}) {
    const app = await this.get(id);
    if (status === 'active' && !(await this.creds().findOne({ app_id: id, revoked_at: null }))) {
      throw new AppError('invalid_state', 'create a credential before activating the application');
    }
    await this.store.transaction(async (tx) => {
      await this.apps().updateOne({ _id: id }, { $set: { status, updated_at: this.now() } }, { session: tx });
      if (status === 'disabled') await this.tokens().deleteMany({ app_id: id }, { session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: status === 'active' ? 'application.activated' : 'application.disabled',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'application',
          targetId: id,
          details: { name: app.name, previousStatus: app.status },
        },
        tx,
      );
    });
    for (const fn of this.statusListeners) {
      await fn(id, status, actorId, meta).catch((err) => console.error(`[api] error: application status listener failed: ${err instanceof Error ? err.message : String(err)}`));
    }
    return this.get(id);
  }

  async remove(id: string, actorId: string, meta: RequestMeta = {}, extra?: (tx: import('../database/mongo').Tx) => Promise<void>) {
    const app = await this.get(id);
    await this.store.transaction(async (tx) => {
      await this.tokens().deleteMany({ app_id: id }, { session: tx });
      await this.creds().deleteMany({ app_id: id }, { session: tx });
      if (extra) await extra(tx);
      await this.apps().deleteOne({ _id: id }, { session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'application.deleted',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'application',
          targetId: id,
          details: { name: app.name, kind: app.kind },
        },
        tx,
      );
    });
  }

  /** New client credential. The secret is returned exactly once. */
  async createCredential(appId: string, label: string | undefined, actorId: string, meta: RequestMeta = {}, extra?: (tx: import('../database/mongo').Tx, created: { id: string }) => Promise<void>) {
    const app = await this.get(appId);
    await this.sweepScheduledRevocations();
    if ((await this.creds().countDocuments({ app_id: appId, revoked_at: null })) >= MAX_ACTIVE_CREDENTIALS) {
      throw new AppError('invalid_state', `at most ${MAX_ACTIVE_CREDENTIALS} active credentials per application; revoke an old one first`);
    }
    const clientId = `bzc_${randomToken(18)}`;
    const clientSecret = `bzs_${randomToken(32)}`;
    const now = this.now();
    const doc: CredentialDoc = {
      _id: randomUUID(),
      app_id: appId,
      client_id: clientId,
      secret_hash: this.hash(clientSecret),
      ...(label ? { label } : {}),
      created_at: now,
      revoked_at: null,
      last_used_at: null,
    };
    await this.store.transaction(async (tx) => {
      await this.creds().insertOne(doc, { session: tx });
      if (extra) await extra(tx, { id: doc._id });
      if (app.status === 'pending') await this.apps().updateOne({ _id: appId }, { $set: { status: 'configured', updated_at: now } }, { session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'application.credential_created',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'app_credential',
          targetId: doc._id,
          details: { appId, clientId, label: label ?? null },
        },
        tx,
      );
    });
    return { id: doc._id, clientId, clientSecret, createdAt: now };
  }

  async revokeCredential(appId: string, credentialId: string, actorId: string, meta: RequestMeta = {}) {
    await this.store.transaction(async (tx) => {
      const r = await this.creds().updateOne({ _id: credentialId, app_id: appId, revoked_at: null }, { $set: { revoked_at: this.now() } }, { session: tx });
      if (r.matchedCount === 0) throw new AppError('not_found', 'credential not found or already revoked');
      await this.tokens().deleteMany({ credential_id: credentialId }, { session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'application.credential_revoked',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'app_credential',
          targetId: credentialId,
          details: { appId },
        },
        tx,
      );
    });
  }

  /** OAuth2 client_credentials grant. Failures are audited without revealing which part was wrong. */
  async issueToken(
    clientId: string,
    clientSecret: string,
    requestedScopes: Scope[] | null,
    meta: RequestMeta = {},
    /** Phase 11: resolves a requested binding once the client is authenticated; it may throw (BindingError) and then no token exists. */
    opts: { bind?: (app: ApplicationDoc) => Promise<TokenBinding | null> } = {},
  ) {
    const fail = async (reason: string, appId?: string): Promise<never> => {
      await this.audit.append({
        actorType: 'application',
        actorId: appId ?? null,
        action: 'api.token_denied',
        result: 'denied',
        ip: meta.ip,
        requestId: meta.requestId,
        targetType: 'app_credential',
        targetId: /^bzc_[A-Za-z0-9_-]{16,64}$/.test(clientId) ? clientId : null,
        details: { reason },
      });
      if (reason === 'app_disabled') throw new AppError('app_disabled', 'application is disabled');
      if (reason === 'scope_not_granted') throw new AppError('invalid_scope', 'requested scope is not granted to this application');
      throw new AppError('invalid_client', 'invalid client credentials');
    };
    const cred = /^bzc_[A-Za-z0-9_-]{16,64}$/.test(clientId) ? await this.creds().findOne({ client_id: clientId }) : null;
    // Hash even when the client is unknown so timing does not reveal valid client IDs.
    const presented = this.hash(clientSecret);
    if (!cred || !safeEqualHex(presented, cred.secret_hash)) return fail('bad_credentials', cred?.app_id);
    if (cred.revoked_at || (cred.revoke_at && cred.revoke_at.getTime() <= this.now().getTime())) return fail('revoked', cred.app_id);
    const app = await this.apps().findOne({ _id: cred.app_id });
    if (!app) return fail('bad_credentials');
    if (app.status === 'disabled' || app.status === 'error') return fail('app_disabled', app._id);
    if (!(await this.checkIp(app, meta.ip, { surface: 'token', requestId: meta.requestId, key: `token:${app._id}:${meta.ip ?? '?'}` }))) {
      throw new AppError('ip_not_allowed', 'this application may not request tokens from this address');
    }
    const scopes = requestedScopes ? requestedScopes.filter((s) => app.scopes.includes(s)) : app.scopes;
    if (requestedScopes && scopes.length !== requestedScopes.length) return fail('scope_not_granted', app._id);

    const binding = opts.bind ? await opts.bind(app) : null;
    const token = `bzt_${randomToken(32)}`;
    const now = this.now();
    const ttl = app.token_ttl_seconds ?? TOKEN_TTL_SECONDS;
    const expiresAt = new Date(now.getTime() + ttl * 1000);
    await this.tokens().insertOne({
      _id: randomUUID(),
      token_hash: this.hash(token),
      app_id: app._id,
      credential_id: cred._id,
      scopes,
      ...(binding ? { binding } : {}),
      expires_at: expiresAt,
      created_at: now,
    });
    await this.creds().updateOne({ _id: cred._id }, { $set: { last_used_at: now } });
    await this.apps().updateOne(
      { _id: app._id },
      { $set: { last_token_at: now, ...(app.status === 'configured' || app.status === 'pending' ? { status: 'tested' as const } : {}) } },
    );
    await this.audit.append({
      actorType: 'application',
      actorId: app._id,
      action: 'api.token_issued',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'app_credential',
      targetId: cred._id,
      details: { scopes, ...(binding ? { bound: true, agencyId: binding.agencyId, tenantId: binding.tenantId, workstationId: binding.workstationId, voiceAccountId: binding.voiceAccountId } : {}) },
    });
    return { accessToken: token, tokenType: 'Bearer' as const, expiresIn: ttl, scope: scopes.join(' '), binding };
  }

  /** Bearer token → application context. */
  async authenticate(token: string): Promise<{ app: ApplicationDoc; scopes: Scope[]; tokenId: string; binding: TokenBinding | null }> {
    if (!/^bzt_[A-Za-z0-9_-]{40,64}$/.test(token)) throw new AppError('invalid_token', 'invalid or expired token');
    const t = await this.tokens().findOne({ token_hash: this.hash(token) });
    if (!t || t.expires_at.getTime() <= this.now().getTime()) throw new AppError('invalid_token', 'invalid or expired token');
    const app = await this.apps().findOne({ _id: t.app_id });
    if (!app || app.status === 'disabled' || app.status === 'error') throw new AppError('invalid_token', 'invalid or expired token');
    // A token issued while the credential was being revoked must not survive the revoke.
    const cred = await this.creds().findOne({ _id: t.credential_id }, { projection: { revoked_at: 1, revoke_at: 1 } });
    if (!cred || cred.revoked_at || (cred.revoke_at && cred.revoke_at.getTime() <= this.now().getTime())) throw new AppError('invalid_token', 'invalid or expired token');
    // Activation is the owner's approval: until then a token identifies the app but grants no scopes.
    // Scopes narrowed after issuance apply at once.
    return { app, scopes: app.status === 'active' ? t.scopes.filter((s) => app.scopes.includes(s)) : [], tokenId: t._id, binding: t.binding ?? null };
  }

  // ------------------------------------------------------------------------ D13 security additions

  private readonly ipDenied = new Map<string, number>();

  /**
   * IP allow-list check (token issuance, every bearer request, event stream). Returns false when the client address is
   * outside `allowed_cidrs`; a refusal is audited as `api.ip_denied` at most once per key per minute.
   */
  async checkIp(app: Pick<ApplicationDoc, '_id' | 'allowed_cidrs'>, ip: string | null | undefined, info: { surface: 'token' | 'request' | 'stream'; key: string; requestId?: string | null }): Promise<boolean> {
    if (ipAllowed(app.allowed_cidrs, ip)) return true;
    const t = this.now().getTime();
    const last = this.ipDenied.get(info.key);
    if (last === undefined || t - last >= IP_DENIED_THROTTLE_MS) {
      this.ipDenied.set(info.key, t);
      if (this.ipDenied.size > 5000) for (const [k, v] of this.ipDenied) if (t - v >= IP_DENIED_THROTTLE_MS) this.ipDenied.delete(k);
      await this.audit
        .append({
          actorType: 'application',
          actorId: app._id,
          action: 'api.ip_denied',
          result: 'denied',
          ip: ip ?? null,
          requestId: info.requestId ?? null,
          targetType: 'application',
          targetId: app._id,
          details: { surface: info.surface },
        })
        .catch(() => undefined);
    }
    return false;
  }

  /** Owner: allowed networks and token lifetime. Validation errors are AppError('invalid_state') with the reason. */
  async updateSecurity(id: string, input: { allowedCidrs?: string[]; tokenTtlSeconds?: number }, actorId: string, meta: RequestMeta = {}) {
    const app = await this.get(id);
    const set: Partial<ApplicationDoc> = { updated_at: this.now() };
    if (input.allowedCidrs !== undefined) {
      try {
        set.allowed_cidrs = normalizeCidrList(input.allowedCidrs);
      } catch (err) {
        if (err instanceof CidrError) throw new AppError('invalid_state', err.message);
        throw err;
      }
    }
    if (input.tokenTtlSeconds !== undefined) {
      if (!Number.isInteger(input.tokenTtlSeconds) || input.tokenTtlSeconds < MIN_TOKEN_TTL_SECONDS || input.tokenTtlSeconds > MAX_TOKEN_TTL_SECONDS) {
        throw new AppError('invalid_state', `the token lifetime must be between ${MIN_TOKEN_TTL_SECONDS} and ${MAX_TOKEN_TTL_SECONDS} seconds`);
      }
      set.token_ttl_seconds = input.tokenTtlSeconds;
    }
    await this.store.transaction(async (tx) => {
      await this.apps().updateOne({ _id: id }, { $set: set }, { session: tx });
      // A shorter lifetime also applies to the tokens already issued (incident response): none lives longer than now + the new lifetime.
      if (set.token_ttl_seconds !== undefined) {
        await this.tokens().updateMany({ app_id: id }, { $min: { expires_at: new Date(this.now().getTime() + set.token_ttl_seconds * 1000) } }, { session: tx });
      }
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'application.security_updated',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'application',
          targetId: id,
          details: {
            ...(set.allowed_cidrs ? { allowedCidrs: set.allowed_cidrs, previousAllowedCidrs: app.allowed_cidrs ?? [] } : {}),
            ...(set.token_ttl_seconds !== undefined ? { lifetimeSeconds: set.token_ttl_seconds, previousLifetimeSeconds: app.token_ttl_seconds ?? TOKEN_TTL_SECONDS } : {}),
          },
        },
        tx,
      );
    });
    return this.get(id);
  }

  /**
   * Credential rotation: a new credential now, the old one revoked after `overlapHours` (0 = immediately). The schedule is
   * stored on the credential (`revoke_at`), enforced at authentication time and swept into `revoked_at`; no timer decides it.
   */
  async rotateCredential(appId: string, credentialId: string, input: { overlapHours: number; label?: string }, actorId: string, meta: RequestMeta = {}) {
    if (!Number.isInteger(input.overlapHours) || input.overlapHours < 0 || input.overlapHours > 168) throw new AppError('invalid_state', 'overlapHours must be between 0 and 168');
    await this.sweepScheduledRevocations();
    const old = await this.creds().findOne({ _id: credentialId, app_id: appId, revoked_at: null });
    if (!old) throw new AppError('not_found', 'credential not found or already revoked');
    const now = this.now();
    const revokeAt = new Date(now.getTime() + input.overlapHours * 3_600_000);
    const immediate = input.overlapHours === 0;
    const created = await this.createCredential(appId, input.label ?? (old.label ? `${old.label} (rotated)`.slice(0, 80) : undefined), actorId, meta, async (tx) => {
      if (immediate) {
        await this.creds().updateOne({ _id: old._id }, { $set: { revoked_at: now, revoke_at: null } }, { session: tx });
        await this.tokens().deleteMany({ credential_id: old._id }, { session: tx });
      } else {
        // never extend an earlier scheduled revocation
        const keep = old.revoke_at && old.revoke_at.getTime() < revokeAt.getTime() ? old.revoke_at : revokeAt;
        await this.creds().updateOne({ _id: old._id }, { $set: { revoke_at: keep } }, { session: tx });
      }
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'application.credential_rotated',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'app_credential',
          targetId: old._id,
          details: { appId, oldClientId: old.client_id, overlapHours: input.overlapHours, revokeAt: immediate ? now.toISOString() : revokeAt.toISOString() },
        },
        tx,
      );
    });
    return { ...created, oldCredentialId: old._id, oldCredentialRevokesAt: immediate ? now : old.revoke_at && old.revoke_at.getTime() < revokeAt.getTime() ? old.revoke_at : revokeAt };
  }

  /**
   * Turns scheduled revocations that are due into real ones (revoked_at set, tokens of the credential ended). Safe to
   * repeat and to run concurrently; authentication does not depend on it (it checks `revoke_at` itself).
   */
  async sweepScheduledRevocations(): Promise<number> {
    const now = this.now();
    const due = await this.creds().find({ revoked_at: null, revoke_at: { $ne: null, $lte: now } }).limit(200).toArray();
    let n = 0;
    for (const c of due) {
      try {
        await this.store.transaction(async (tx) => {
          const r = await this.creds().updateOne({ _id: c._id, revoked_at: null }, { $set: { revoked_at: c.revoke_at ?? now } }, { session: tx });
          if (r.matchedCount === 0) return;
          await this.tokens().deleteMany({ credential_id: c._id }, { session: tx });
          await this.audit.append(
            { actorType: 'system', actorId: null, action: 'application.credential_revoked', result: 'success', targetType: 'app_credential', targetId: c._id, details: { appId: c.app_id, reason: 'scheduled_after_rotation' } },
            tx,
          );
          n++;
        });
      } catch (err) {
        console.error(`[api] error: scheduled credential revocation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return n;
  }

  private sweepTimer: NodeJS.Timeout | null = null;
  startRevocationSweeper(everyMs = 60_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => void this.sweepScheduledRevocations().catch(() => undefined), everyMs);
    this.sweepTimer.unref();
  }
  stopRevocationSweeper(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  async markTested(appId: string) {
    await this.apps().updateOne({ _id: appId, status: { $in: ['pending', 'configured'] } }, { $set: { status: 'tested', updated_at: this.now() } });
  }
}
