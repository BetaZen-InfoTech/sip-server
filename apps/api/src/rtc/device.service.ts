import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ApplicationDoc, RequestMeta } from '../apps/application.service';
import { afterCursor, decodeCursor, encodeCursor, type Page } from '../apps/paging';
import type { PolicyService } from '../apps/policy.service';
import { TokenBucketLimiter } from '../apps/rate-limit';
import { TenancyError, type TenancyService } from '../apps/tenancy.service';
import { isDuplicateKey, type Store, type Tx } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { deriveKey, type MasterKeyring, type SecretVault } from '../security/secret-vault';
import type { PushResult, PushTarget } from './contracts';
import { apnsVoipTopic, pushMetaId } from './push/push-model';

// ---------------------------------------------------------------------------- documents

export interface DeviceDoc {
  _id: string;
  app_id: string;
  tenant_id: string;
  voice_account_id: string;
  installation_id: string;
  platform: 'android' | 'ios' | 'web';
  label: string | null;
  app_version: string | null;
  push_kind: 'fcm' | 'apns_voip' | 'none';
  push_env: 'sandbox' | 'production' | null;
  push_topic: string | null;
  push_secret_id: string | null;
  push_fingerprint: string | null;
  push_suffix: string | null;
  last_push_at: Date | null;
  last_push_error: string | null;
  push_failures: number;
  state: 'active' | 'revoked';
  revoked_at: Date | null;
  revoked_by: 'application' | 'owner' | 'system' | null;
  revoke_reason: string | null;
  last_seen_at: Date;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------- input schemas (shared with the /v1 contract)

const PushSpec = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fcm'), token: z.string().min(20).max(4096).regex(/^[A-Za-z0-9_:.\-]+$/, 'letters, digits and _ : . - only') }).strict(),
  z
    .object({
      kind: z.literal('apns_voip'),
      token: z.string().regex(/^[0-9a-fA-F]{64,200}$/, 'hexadecimal device token'),
      environment: z.enum(['sandbox', 'production']),
      topic: z.string().regex(/^[A-Za-z0-9.-]{3,150}\.voip$/, 'the bundle id followed by .voip'),
    })
    .strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);
export type PushSpec = z.infer<typeof PushSpec>;

const PLATFORM_KINDS: Record<'android' | 'ios' | 'web', string[]> = { android: ['fcm', 'none'], ios: ['apns_voip', 'none'], web: ['none'] };
const platformRefine = (v: { platform?: 'android' | 'ios' | 'web'; push: PushSpec }, ctx: z.RefinementCtx) => {
  if (v.platform && !PLATFORM_KINDS[v.platform].includes(v.push.kind)) {
    ctx.addIssue({ code: 'custom', path: ['push', 'kind'], message: `${v.platform} devices use ${PLATFORM_KINDS[v.platform].join(' or ')}` });
  }
};

export const RegisterDeviceInput = z
  .object({
    voiceAccountId: z.string().uuid(),
    installationId: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/, 'letters, digits and _ . : - only (8-128)'),
    platform: z.enum(['android', 'ios', 'web']),
    push: PushSpec,
    label: z.string().trim().regex(/^[A-Za-z0-9 _.,()@&'+-]{1,60}$/).optional(),
    appVersion: z.string().regex(/^[A-Za-z0-9._+-]{1,40}$/).optional(),
  })
  .strict()
  .superRefine(platformRefine);
export type RegisterDeviceInput = z.infer<typeof RegisterDeviceInput>;
export const UpdateDeviceTokenInput = z.object({ push: PushSpec }).strict();

// ---------------------------------------------------------------------------- views

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Application view: never contains the token, only its last characters. */
export function publicDeviceView(d: DeviceDoc) {
  return {
    id: d._id,
    voiceAccountId: d.voice_account_id,
    tenantId: d.tenant_id,
    installationId: d.installation_id,
    platform: d.platform,
    label: d.label,
    appVersion: d.app_version,
    push: { kind: d.push_kind, environment: d.push_env, tokenSuffix: d.push_suffix },
    state: d.state,
    revokedAt: iso(d.revoked_at),
    lastSeenAt: iso(d.last_seen_at)!,
    createdAt: iso(d.created_at)!,
    updatedAt: iso(d.updated_at)!,
  };
}

/** Owner panel view (adds the application and the push health). */
export function deviceView(d: DeviceDoc) {
  const base = publicDeviceView(d);
  return {
    ...base,
    applicationId: d.app_id,
    push: { ...base.push, lastPushAt: iso(d.last_push_at), lastPushError: d.last_push_error },
    revokedBy: d.revoked_by,
  };
}
export type DeviceView = ReturnType<typeof deviceView>;
export type PublicDeviceView = ReturnType<typeof publicDeviceView>;

const MAX_PUSH_TARGETS = 50;
const secretName = (id: string) => `device:${id}:push`;
const notFound = () => new TenancyError(404, 'not_found', 'device not found');

/**
 * Devices of an application's voice accounts (RTC-03). Everything is scoped by `app_id` taken from
 * the authenticated application; push tokens live in the SecretVault and are never returned.
 */
export class DeviceService {
  private readonly limiter: TokenBucketLimiter;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly fingerprintKey: Buffer;

  constructor(
    private readonly deps: {
      store: Store;
      vault: SecretVault;
      audit: AuditLog;
      keyring: MasterKeyring;
      tenancy: TenancyService;
      policies: PolicyService;
      now: () => Date;
    },
  ) {
    this.limiter = new TokenBucketLimiter(() => deps.now().getTime());
    this.fingerprintKey = deriveKey(deps.keyring, 'device-push-token');
  }

  private col() {
    return this.deps.store.col<DeviceDoc>('devices');
  }

  private fingerprint(token: string): string {
    return createHmac('sha256', this.fingerprintKey).update(token, 'utf8').digest('hex');
  }

  /** One registration at a time per voice account, so the device limit cannot be overshot. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.chains.set(key, next);
    const cleanup = () => {
      if (this.chains.get(key) === next) this.chains.delete(key);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  private async log(actorType: 'application' | 'owner' | 'system', actorId: string | undefined, meta: RequestMeta, action: string, targetId: string, details: Record<string, unknown>, tx?: Tx) {
    await this.deps.audit.append({ actorType, actorId, action, result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'device', targetId, details }, tx);
  }

  // ------------------------------------------------------------------------ register

  register(app: ApplicationDoc, raw: unknown, meta: RequestMeta = {}): Promise<{ device: PublicDeviceView; created: boolean }> {
    const input = RegisterDeviceInput.parse(raw);
    return this.serial(`${app._id}:${input.voiceAccountId}`, () => this.registerLocked(app, input, meta));
  }

  private async registerLocked(app: ApplicationDoc, input: RegisterDeviceInput, meta: RequestMeta) {
    const { tenancy, policies, store, vault } = this.deps;
    const va = await tenancy.getAccountDoc(app._id, input.voiceAccountId); // a foreign id is a 404
    await tenancy.usableTenant(app, va.tenant_id);
    const t = this.limiter.take(`va:${va._id}`, 10);
    const ta = this.limiter.take(`app:${app._id}`, 60);
    if (!t.ok || !ta.ok) {
      const wait = Math.max(t.retryAfterSec, ta.retryAfterSec);
      throw new TenancyError(429, 'rate_limited', 'too many device registrations', { retryAfter: wait });
    }
    await this.assertApnsTopic(app._id, input.push);
    const policy = await policies.get(app._id);
    const existing = await this.col().findOne({ app_id: app._id, installation_id: input.installationId });
    const others = await this.col().countDocuments({ app_id: app._id, voice_account_id: va._id, state: 'active', installation_id: { $ne: input.installationId } });
    if (others >= policy.ring.maxDevicesPerVoiceAccount) {
      throw new TenancyError(429, 'quota_exceeded', `a voice account may have at most ${policy.ring.maxDevicesPerVoiceAccount} devices`, { quota: 'devices', limit: policy.ring.maxDevicesPerVoiceAccount });
    }
    if (existing?.state === 'revoked' && (existing.revoked_by === 'owner' || existing.revoked_by === 'system')) {
      throw new TenancyError(409, 'device_revoked', 'this device was revoked by the owner; register it again with a new installationId');
    }
    const now = this.deps.now();
    const id = existing?._id ?? randomUUID();
    const push = input.push;
    const token = push.kind === 'none' ? null : push.token;
    const fp = token ? this.fingerprint(token) : null;
    const set: Partial<DeviceDoc> = {
      tenant_id: va.tenant_id,
      voice_account_id: va._id,
      platform: input.platform,
      label: input.label ?? existing?.label ?? null,
      app_version: input.appVersion ?? null,
      push_kind: push.kind,
      push_env: push.kind === 'apns_voip' ? push.environment : null,
      push_topic: push.kind === 'apns_voip' ? push.topic : null,
      push_suffix: token ? token.slice(-6) : null,
      push_fingerprint: fp,
      push_failures: 0,
      last_push_error: null,
      state: 'active',
      revoked_at: null,
      revoked_by: null,
      revoke_reason: null,
      last_seen_at: now,
      updated_at: now,
    };
    const moved = !!existing && existing.voice_account_id !== va._id;
    const write = async (tx: Tx) => {
      // The same token on another installation of this application means a reinstall: the older row loses it.
      if (fp) await this.clearTokenWhere({ app_id: app._id, push_fingerprint: fp, _id: { $ne: id } }, tx);
      if (token) set.push_secret_id = (await vault.put(secretName(id), 'push-token', token, tx)).id;
      else {
        set.push_secret_id = null;
        if (existing?.push_secret_id) await vault.delete(secretName(id), tx);
      }
      if (existing) {
        await this.col().updateOne({ _id: id, app_id: app._id }, { $set: set }, { session: tx });
      } else {
        const doc = { ...set, _id: id, app_id: app._id, installation_id: input.installationId, created_at: now, last_push_at: null, push_secret_id: set.push_secret_id ?? null } as DeviceDoc;
        await this.col().insertOne(doc, { session: tx });
      }
      await this.log('application', app._id, meta, existing ? (moved ? 'device.moved' : 'device.updated') : 'device.registered', id, { appId: app._id, voiceAccountId: va._id, platform: input.platform, pushKind: push.kind, reactivated: existing?.state === 'revoked' });
    };
    try {
      await store.transaction(write);
    } catch (err) {
      if (isDuplicateKey(err)) throw new TenancyError(409, 'conflict', 'this device is being registered by another request; try again');
      throw err;
    }
    const doc = (await this.col().findOne({ _id: id, app_id: app._id }))!;
    return { device: publicDeviceView(doc), created: !existing };
  }

  /** Removes the push token from devices matching the filter (their rows stay). */
  private async clearTokenWhere(filter: Record<string, unknown>, tx?: Tx): Promise<void> {
    const rows = await this.col().find({ ...filter, push_kind: { $ne: 'none' } }, tx ? { session: tx } : {}).toArray();
    for (const r of rows) {
      await this.col().updateOne({ _id: r._id }, { $set: { push_kind: 'none', push_env: null, push_topic: null, push_secret_id: null, push_fingerprint: null, push_suffix: null, updated_at: this.deps.now() } }, tx ? { session: tx } : {});
      await this.deps.vault.delete(secretName(r._id), tx);
    }
  }

  // ------------------------------------------------------------------------ reads

  async getDoc(appId: string, id: string): Promise<DeviceDoc> {
    const d = await this.col().findOne({ _id: id, app_id: appId });
    if (!d) throw notFound();
    return d;
  }

  async get(appId: string, id: string): Promise<PublicDeviceView> {
    return publicDeviceView(await this.getDoc(appId, id));
  }

  async page(appId: string, q: { voiceAccountId?: string; state?: 'active' | 'revoked'; limit: number; cursor?: string }): Promise<Page<PublicDeviceView>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new TenancyError(422, 'validation_failed', 'invalid cursor', { fields: [{ path: 'cursor', message: 'invalid cursor' }] });
    const rows = await this.col()
      .find({ app_id: appId, ...(q.voiceAccountId ? { voice_account_id: q.voiceAccountId } : {}), ...(q.state ? { state: q.state } : {}), ...afterCursor('created_at', cur, -1) }, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return { items: slice.map(publicDeviceView), nextCursor: more && last ? encodeCursor(last.created_at, last._id) : null };
  }

  /** Owner panel: every application, optional filters. */
  async pageAdmin(q: { appId?: string; voiceAccountId?: string; state?: 'active' | 'revoked'; limit: number; cursor?: string }): Promise<Page<DeviceView>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new TenancyError(422, 'validation_failed', 'invalid cursor', { fields: [{ path: 'cursor', message: 'invalid cursor' }] });
    const rows = await this.col()
      .find(
        { ...(q.appId ? { app_id: q.appId } : {}), ...(q.voiceAccountId ? { voice_account_id: q.voiceAccountId } : {}), ...(q.state ? { state: q.state } : {}), ...afterCursor('created_at', cur, -1) },
        { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 },
      )
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return { items: slice.map(deviceView), nextCursor: more && last ? encodeCursor(last.created_at, last._id) : null };
  }

  // ------------------------------------------------------------------------ token and revoke

  /** With APNs configured for the application the topic must be `<bundleId>.voip` (ADR-65); without APNs only the format is checked. */
  private async assertApnsTopic(appId: string, push: PushSpec): Promise<void> {
    if (push.kind !== 'apns_voip') return;
    const row = await this.deps.store.col<{ _id: string; value?: { apns?: { bundleId?: string } | null } }>('server_settings').findOne({ _id: pushMetaId(appId) });
    const bundle = row?.value?.apns?.bundleId;
    if (!bundle) return;
    const want = apnsVoipTopic(bundle);
    if (push.topic !== want) throw new TenancyError(422, 'validation_failed', `push.topic must be ${want}`, { fields: [{ path: 'push.topic', message: `must be ${want}` }] });
  }

  async updateToken(app: ApplicationDoc, id: string, raw: unknown, meta: RequestMeta = {}): Promise<PublicDeviceView> {
    const input = UpdateDeviceTokenInput.parse(raw);
    const cur = await this.getDoc(app._id, id);
    if (cur.state === 'revoked') throw new TenancyError(409, 'device_revoked', 'this device was revoked; register it again');
    const bad: z.core.$ZodIssue[] = [];
    platformRefine({ platform: cur.platform, push: input.push }, { addIssue: (i: never) => bad.push(i) } as never);
    if (bad.length) throw new TenancyError(422, 'validation_failed', `${cur.platform} devices use ${PLATFORM_KINDS[cur.platform].join(' or ')}`, { fields: [{ path: 'push.kind', message: `${cur.platform} devices use ${PLATFORM_KINDS[cur.platform].join(' or ')}` }] });
    await this.assertApnsTopic(app._id, input.push);
    const push = input.push;
    const token = push.kind === 'none' ? null : push.token;
    const fp = token ? this.fingerprint(token) : null;
    const now = this.deps.now();
    await this.deps.store.transaction(async (tx) => {
      if (fp) await this.clearTokenWhere({ app_id: app._id, push_fingerprint: fp, _id: { $ne: id } }, tx);
      let secretId: string | null = null;
      if (token) secretId = (await this.deps.vault.put(secretName(id), 'push-token', token, tx)).id;
      else if (cur.push_secret_id) await this.deps.vault.delete(secretName(id), tx);
      await this.col().updateOne(
        { _id: id, app_id: app._id, state: 'active' },
        {
          $set: {
            push_kind: push.kind,
            push_env: push.kind === 'apns_voip' ? push.environment : null,
            push_topic: push.kind === 'apns_voip' ? push.topic : null,
            push_secret_id: secretId,
            push_fingerprint: fp,
            push_suffix: token ? token.slice(-6) : null,
            push_failures: 0,
            last_push_error: null,
            last_seen_at: now,
            updated_at: now,
          },
        },
        { session: tx },
      );
      await this.log('application', app._id, meta, 'device.token_updated', id, { appId: app._id, pushKind: push.kind });
    });
    return this.get(app._id, id);
  }

  /** Idempotent: a device that is already revoked is returned unchanged. */
  async revoke(appId: string, id: string, by: 'application' | 'owner' | 'system', reason: string | null, actorId: string | undefined, meta: RequestMeta = {}): Promise<PublicDeviceView> {
    const cur = await this.getDoc(appId, id);
    if (cur.state === 'revoked') return publicDeviceView(cur);
    await this.deps.store.transaction(async (tx) => {
      await this.revokeInTx(cur, by, reason, tx);
      await this.log(by, actorId, meta, 'device.revoked', id, { appId, reason });
    });
    return this.get(appId, id);
  }

  private async revokeInTx(d: DeviceDoc, by: 'application' | 'owner' | 'system', reason: string | null, tx: Tx): Promise<void> {
    const now = this.deps.now();
    await this.col().updateOne(
      { _id: d._id, state: 'active' },
      { $set: { state: 'revoked', revoked_at: now, revoked_by: by, revoke_reason: reason ? reason.slice(0, 200) : null, push_kind: 'none', push_env: null, push_topic: null, push_secret_id: null, push_fingerprint: null, push_suffix: null, updated_at: now } },
      { session: tx },
    );
    await this.deps.vault.delete(secretName(d._id), tx);
  }

  /** Owner panel revoke (any application). */
  async adminRevoke(id: string, reason: string | null, actorId: string, meta: RequestMeta = {}): Promise<DeviceView> {
    const d = await this.col().findOne({ _id: id });
    if (!d) throw notFound();
    await this.revoke(d.app_id, id, 'owner', reason, actorId, meta);
    return deviceView((await this.col().findOne({ _id: id }))!);
  }

  /** A deleted voice account takes its devices with it. */
  async revokeForVoiceAccount(appId: string, voiceAccountId: string, tx?: Tx): Promise<number> {
    const rows = await this.col().find({ app_id: appId, voice_account_id: voiceAccountId, state: 'active' }, tx ? { session: tx } : {}).toArray();
    const run = async (session: Tx) => {
      for (const d of rows) await this.revokeInTx(d, 'system', 'voice account deleted', session);
    };
    if (rows.length) await (tx ? run(tx) : this.deps.store.transaction(run));
    return rows.length;
  }

  /** Application removal: devices and their push secrets are deleted. */
  async removeAllForApp(appId: string, tx: Tx): Promise<void> {
    const rows = await this.col().find({ app_id: appId }, { session: tx, projection: { _id: 1 } }).toArray();
    for (const r of rows) await this.deps.vault.delete(secretName(r._id), tx);
    await this.col().deleteMany({ app_id: appId }, { session: tx });
  }

  // ------------------------------------------------------------------------ push helpers

  /** Active devices with a push token for a ring (at most 50), tokens decrypted. */
  async targetsFor(appId: string, tenantId: string | null, voiceAccountId: string, scope: 'voice_account' | 'tenant'): Promise<PushTarget[]> {
    const filter =
      scope === 'tenant' && tenantId ? { app_id: appId, tenant_id: tenantId } : { app_id: appId, voice_account_id: voiceAccountId };
    const rows = await this.col()
      .find({ ...filter, state: 'active', push_kind: { $in: ['fcm', 'apns_voip'] }, push_secret_id: { $ne: null } }, { sort: { last_seen_at: -1 }, limit: MAX_PUSH_TARGETS })
      .toArray();
    const out: PushTarget[] = [];
    for (const d of rows) {
      if (d.platform === 'web' || d.push_kind === 'none' || !d.push_secret_id) continue;
      let token: string | null = null;
      try {
        token = await this.deps.vault.getById(d.push_secret_id);
      } catch {
        token = null;
      }
      if (!token) continue;
      out.push({ deviceId: d._id, platform: d.platform, kind: d.push_kind, token, environment: d.push_env, topic: d.push_topic });
    }
    return out;
  }

  async markPushResult(r: PushResult): Promise<void> {
    const now = this.deps.now();
    if (r.ok) {
      await this.col().updateOne({ _id: r.deviceId }, { $set: { last_push_at: now, last_push_error: null, push_failures: 0 } });
      return;
    }
    if (r.error === 'skipped_voip_cancel') return;
    if (r.tokenInvalid) {
      const d = await this.col().findOne({ _id: r.deviceId });
      if (!d || d.push_kind === 'none') return;
      await this.deps.store.transaction(async (tx) => {
        await this.col().updateOne(
          { _id: d._id },
          { $set: { push_kind: 'none', push_env: null, push_topic: null, push_secret_id: null, push_fingerprint: null, push_suffix: null, last_push_error: 'token_invalid', updated_at: now } },
          { session: tx },
        );
        await this.deps.vault.delete(secretName(d._id), tx);
        await this.log('system', undefined, {}, 'device.push_token_invalid', d._id, { appId: d.app_id, status: r.status });
      });
      return;
    }
    await this.col().updateOne({ _id: r.deviceId }, { $set: { last_push_at: now, last_push_error: (r.error ?? 'push_failed').slice(0, 200) }, $inc: { push_failures: 1 } });
  }
}
