import type { Store, Tx } from '../../database/mongo';
import { inTx } from '../../database/mongo';
import type { RequestMeta } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import { RtcError, type PushMessage, type PushResult, type PushSender, type PushTarget } from '../contracts';
import { ApnsClient, type ApnsOptions } from './apns';
import { FcmClient, type FcmOptions } from './fcm';
import { ApnsInput, FcmInput, PushInputError, checkApnsKey, parseFcmServiceAccount, type ApnsCredential, type FcmCredential, type PushStatusView, apnsVoipTopic } from './push-model';

export interface PushServiceOptions {
  fcm?: FcmOptions;
  apns?: ApnsOptions;
  ca?: string;
  timeoutMs?: number;
}

interface PushMeta {
  _id: string;
  value: {
    fcm: { projectId: string; clientEmail: string; updatedAt: string } | null;
    apns: { keyId: string; teamId: string; bundleId: string; environment: 'sandbox' | 'production'; updatedAt: string } | null;
  };
  updated_at: Date;
  updated_by: string;
}

/** Collection ids and vault names only allow [a-z0-9_.], so UUID-style application ids are folded into that alphabet. */
const safe = (appId: string) => appId.toLowerCase().replace(/[^a-z0-9]/g, '_');
const metaId = (appId: string) => `push.${safe(appId)}`;
const fcmSecret = (appId: string) => `push.fcm.${safe(appId)}`;
const apnsSecret = (appId: string) => `push.apns.${safe(appId)}`;
const CONCURRENCY = 8;

/**
 * Optional direct push (ADR-33): FCM HTTP v1 and APNs VoIP with credentials the owner enters per application. They
 * live in the SecretVault (AES-256-GCM); the settings row holds only non-secret identifiers. Without credentials
 * nothing is sent and `configured()` says so: no mock success.
 */
export class PushService implements PushSender {
  private readonly fcm: FcmClient;
  private readonly apns: ApnsClient;

  constructor(
    private readonly deps: { store: Store; vault: SecretVault; audit: AuditLog; now: () => Date },
    opts: PushServiceOptions = {},
  ) {
    const common = { ...(opts.ca ? { ca: opts.ca } : {}), ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) };
    this.fcm = new FcmClient(deps.now, { ...common, ...opts.fcm });
    this.apns = new ApnsClient(deps.now, { ...common, ...opts.apns });
  }

  private col() {
    return this.deps.store.col<PushMeta>('server_settings');
  }

  private async meta(appId: string, tx?: Tx): Promise<PushMeta['value']> {
    const row = await this.col().findOne({ _id: metaId(appId) }, inTx(tx));
    return row?.value ?? { fcm: null, apns: null };
  }

  private async saveMeta(appId: string, value: PushMeta['value'], actorId: string) {
    await this.col().updateOne({ _id: metaId(appId) }, { $set: { value, updated_at: this.deps.now(), updated_by: actorId } }, { upsert: true });
  }

  private view(v: PushMeta['value']): PushStatusView {
    return {
      fcm: v.fcm ? { configured: true, ...v.fcm } : null,
      apns: v.apns ? { configured: true, ...v.apns } : null,
    };
  }

  async status(appId: string): Promise<PushStatusView> {
    return this.withMismatch(appId, this.view(await this.meta(appId)));
  }

  private async withMismatch(appId: string, v: PushStatusView): Promise<PushStatusView> {
    if (!v.apns) return { ...v, apnsTopicMismatch: 0 };
    const n = await this.deps.store.col('devices').countDocuments({ app_id: appId, state: 'active', push_kind: 'apns_voip', push_topic: { $ne: apnsVoipTopic(v.apns.bundleId) } } as never);
    return { ...v, apnsTopicMismatch: n };
  }

  async configured(appId: string): Promise<{ fcm: boolean; apns: boolean }> {
    const m = await this.meta(appId);
    return { fcm: !!m.fcm, apns: !!m.apns };
  }

  private async audit(actorId: string, action: string, appId: string, meta: RequestMeta, details: Record<string, unknown>) {
    await this.deps.audit.append({ actorType: 'owner', actorId, action, targetType: 'application', targetId: appId, result: 'success', ip: meta.ip, requestId: meta.requestId, details });
  }

  async setFcm(appId: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<PushStatusView> {
    const input = FcmInput.parse(raw);
    let cred: FcmCredential;
    try {
      cred = parseFcmServiceAccount(input.serviceAccountJson);
    } catch (err) {
      if (err instanceof PushInputError) throw new RtcError(422, 'validation_failed', err.message, { fields: [{ path: err.path, message: err.message }] });
      throw err;
    }
    await this.deps.vault.put(fcmSecret(appId), 'push-fcm-credential', JSON.stringify(cred));
    this.fcm.forget(appId);
    const m = await this.meta(appId);
    m.fcm = { projectId: cred.projectId, clientEmail: cred.clientEmail, updatedAt: this.deps.now().toISOString() };
    await this.saveMeta(appId, m, actorId);
    await this.audit(actorId, 'push.fcm.configured', appId, meta, { projectId: cred.projectId, clientEmail: cred.clientEmail });
    return this.view(m);
  }

  async setApns(appId: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<PushStatusView> {
    const input = ApnsInput.parse(raw);
    try {
      checkApnsKey(input.privateKeyPem);
    } catch (err) {
      if (err instanceof PushInputError) throw new RtcError(422, 'validation_failed', err.message, { fields: [{ path: err.path, message: err.message }] });
      throw err;
    }
    const cred: ApnsCredential = { keyId: input.keyId, teamId: input.teamId, bundleId: input.bundleId, environment: input.environment, privateKeyPem: input.privateKeyPem };
    await this.deps.vault.put(apnsSecret(appId), 'push-apns-credential', JSON.stringify(cred));
    this.apns.forget(appId);
    const m = await this.meta(appId);
    m.apns = { keyId: cred.keyId, teamId: cred.teamId, bundleId: cred.bundleId, environment: cred.environment, updatedAt: this.deps.now().toISOString() };
    await this.saveMeta(appId, m, actorId);
    await this.audit(actorId, 'push.apns.configured', appId, meta, { keyId: cred.keyId, teamId: cred.teamId, bundleId: cred.bundleId, environment: cred.environment });
    return this.withMismatch(appId, this.view(m));
  }

  async remove(appId: string, kind: 'fcm' | 'apns', actorId: string, meta: RequestMeta = {}): Promise<PushStatusView> {
    const m = await this.meta(appId);
    if (kind === 'fcm') {
      await this.deps.vault.delete(fcmSecret(appId));
      m.fcm = null;
      this.fcm.forget(appId);
    } else {
      await this.deps.vault.delete(apnsSecret(appId));
      m.apns = null;
      this.apns.forget(appId);
    }
    await this.saveMeta(appId, m, actorId);
    await this.audit(actorId, `push.${kind}.removed`, appId, meta, {});
    return this.view(m);
  }

  async removeForApp(appId: string, tx: Tx): Promise<void> {
    await this.deps.vault.delete(fcmSecret(appId), tx);
    await this.deps.vault.delete(apnsSecret(appId), tx);
    await this.col().deleteOne({ _id: metaId(appId) }, inTx(tx));
    this.fcm.forget(appId);
    this.apns.forget(appId);
  }

  private async credential<T>(name: string): Promise<T | null> {
    const raw = await this.deps.vault.getByName(name);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  async send(appId: string, targets: PushTarget[], msg: PushMessage, ttlSeconds: number): Promise<PushResult[]> {
    if (targets.length === 0) return [];
    const [fcm, apns] = await Promise.all([
      targets.some((t) => t.kind === 'fcm') ? this.credential<FcmCredential>(fcmSecret(appId)) : null,
      targets.some((t) => t.kind === 'apns_voip') ? this.credential<ApnsCredential>(apnsSecret(appId)) : null,
    ]);
    const results: PushResult[] = new Array<PushResult>(targets.length);
    let next = 0;
    const one = async (t: PushTarget): Promise<PushResult> => {
      if (t.kind === 'fcm') {
        if (!fcm) return { deviceId: t.deviceId, ok: false, status: null, error: 'push_not_configured: no FCM credentials for this application', tokenInvalid: false };
        return this.fcm.send(appId, fcm, t.deviceId, t.token, msg, ttlSeconds);
      }
      if (!apns) return { deviceId: t.deviceId, ok: false, status: null, error: 'push_not_configured: no APNs credentials for this application', tokenInvalid: false };
      return this.apns.send(appId, apns, { deviceId: t.deviceId, token: t.token, environment: t.environment, topic: t.topic }, msg, ttlSeconds);
    };
    const worker = async () => {
      while (next < targets.length) {
        const i = next++;
        results[i] = await one(targets[i]!);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
    return results;
  }
}
