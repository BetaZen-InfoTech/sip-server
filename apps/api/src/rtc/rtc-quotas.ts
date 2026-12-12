import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { RtcError, type IceSubject } from './contracts';

/**
 * TURN issuance quotas (ADR-61). A TURN credential is a signed, expiring username: nothing at the TURN server counts how many
 * a client asks for. Every grant is therefore recorded (`turn_grants`) and counted before the next one is minted, per application,
 * per voice account (or owner endpoint) and for the owner. The coturn side (bandwidth cap, per-credential allocation quota) is set by
 * `bz-helper turn-apply` from the same setting.
 */
export const RTC_QUOTAS_SETTING = 'rtc.quotas';

export interface RtcQuotas {
  /** Grants per application in a rolling hour. */
  perAppPerHour: number;
  perVoiceAccountPerHour: number;
  ownerPerHour: number;
  /** Unexpired grants per application; null = off. */
  maxActivePerApp: number | null;
  serverBandwidthMbps: number;
  perAllocationKbps: number;
  allocationsPerCredential: number;
}

export const DEFAULT_RTC_QUOTAS: RtcQuotas = {
  perAppPerHour: 1200,
  perVoiceAccountPerHour: 60,
  ownerPerHour: 120,
  maxActivePerApp: null,
  serverBandwidthMbps: 100,
  perAllocationKbps: 64,
  allocationsPerCredential: 4,
};

export const RtcQuotasInput = z
  .object({
    perAppPerHour: z.number().int().min(10).max(100_000),
    perVoiceAccountPerHour: z.number().int().min(1).max(3600),
    ownerPerHour: z.number().int().min(1).max(100_000),
    maxActivePerApp: z.number().int().min(1).max(100_000).nullable(),
    serverBandwidthMbps: z.number().int().min(1).max(10_000),
    perAllocationKbps: z.number().int().min(32).max(512),
    allocationsPerCredential: z.number().int().min(1).max(8),
  })
  .partial()
  .strict();

export interface TurnGrantDoc {
  _id: string;
  app_id: string | null;
  subject_kind: 'voice_account' | 'owner_endpoint';
  subject_id: string;
  issued_at: Date;
  expires_at: Date;
}

interface SettingRow<T> {
  _id: string;
  value: T;
  updated_at: Date;
  updated_by: string;
}

const HOUR_MS = 3_600_000;

export class RtcQuotaService {
  constructor(private readonly deps: { store: Store; audit: AuditLog; now: () => Date }) {}

  private grants() {
    return this.deps.store.col<TurnGrantDoc>('turn_grants');
  }
  private settingsCol() {
    return this.deps.store.col<SettingRow<unknown>>('server_settings');
  }

  async get(): Promise<RtcQuotas> {
    const row = (await this.settingsCol().findOne({ _id: RTC_QUOTAS_SETTING })) as SettingRow<Partial<RtcQuotas>> | null;
    return { ...DEFAULT_RTC_QUOTAS, ...(row?.value ?? {}) };
  }

  async update(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<RtcQuotas> {
    const input = RtcQuotasInput.parse(raw);
    const before = await this.get();
    const next: RtcQuotas = { ...before, ...input };
    await this.settingsCol().updateOne({ _id: RTC_QUOTAS_SETTING }, { $set: { value: next, updated_at: this.deps.now(), updated_by: actorId } }, { upsert: true });
    await this.deps.audit.append({
      actorType: 'owner',
      actorId,
      action: 'rtc.quotas.updated',
      targetType: 'rtc_quotas',
      targetId: RTC_QUOTAS_SETTING,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { changed: Object.keys(input), before, after: next },
    });
    return next;
  }

  /** Throws RtcError(429) when one more grant would exceed a quota. Counts only; the grant is recorded after it is minted. */
  async admit(subject: IceSubject, appId: string | null): Promise<void> {
    const q = await this.get();
    const now = this.deps.now();
    const since = new Date(now.getTime() - HOUR_MS);
    const tooMany = (what: string, retryAfter = 60) => new RtcError(429, 'rate_limited', `too many TURN credentials were requested ${what}`, { retryAfter });
    if (appId) {
      const [perApp, perSubject, active] = await Promise.all([
        this.grants().countDocuments({ app_id: appId, issued_at: { $gte: since } }),
        this.grants().countDocuments({ subject_id: subject.id, issued_at: { $gte: since } }),
        q.maxActivePerApp === null ? Promise.resolve(0) : this.grants().countDocuments({ app_id: appId, expires_at: { $gt: now } }),
      ]);
      if (perApp >= q.perAppPerHour) throw tooMany('for this application in the last hour');
      if (perSubject >= q.perVoiceAccountPerHour) throw tooMany('for this voice account in the last hour');
      if (q.maxActivePerApp !== null && active >= q.maxActivePerApp) throw tooMany('(the application has too many unexpired credentials)', 300);
    } else {
      const owner = await this.grants().countDocuments({ app_id: null, issued_at: { $gte: since } });
      if (owner >= q.ownerPerHour) throw tooMany('by the owner in the last hour');
    }
  }

  /**
   * Atomic admission: the grant row is inserted first, then the windows are counted (the row itself included);
   * a window over its limit removes the row again and throws 429. Parallel requests can over-reject, never over-admit.
   */
  async reserve(subject: IceSubject, appId: string | null, expiresAt: Date): Promise<void> {
    const q = await this.get();
    const now = this.deps.now();
    const since = new Date(now.getTime() - HOUR_MS);
    const id = randomUUID();
    await this.grants().insertOne({ _id: id, app_id: appId, subject_kind: subject.kind, subject_id: subject.id, issued_at: now, expires_at: expiresAt });
    const tooMany = (what: string, retryAfter = 60) => new RtcError(429, 'rate_limited', `too many TURN credentials were requested ${what}`, { retryAfter });
    try {
      if (appId) {
        const [perApp, perSubject, active] = await Promise.all([
          this.grants().countDocuments({ app_id: appId, issued_at: { $gte: since } }),
          this.grants().countDocuments({ subject_id: subject.id, issued_at: { $gte: since } }),
          q.maxActivePerApp === null ? Promise.resolve(0) : this.grants().countDocuments({ app_id: appId, expires_at: { $gt: now } }),
        ]);
        if (perApp > q.perAppPerHour) throw tooMany('for this application in the last hour');
        if (perSubject > q.perVoiceAccountPerHour) throw tooMany('for this voice account in the last hour');
        if (q.maxActivePerApp !== null && active > q.maxActivePerApp) throw tooMany('(the application has too many unexpired credentials)', 300);
      } else {
        const owner = await this.grants().countDocuments({ app_id: null, issued_at: { $gte: since } });
        if (owner > q.ownerPerHour) throw tooMany('by the owner in the last hour');
      }
    } catch (e) {
      await this.grants().deleteOne({ _id: id }).catch(() => undefined);
      throw e;
    }
  }

  async record(subject: IceSubject, appId: string | null, expiresAt: Date): Promise<void> {
    await this.grants().insertOne({ _id: randomUUID(), app_id: appId, subject_kind: subject.kind, subject_id: subject.id, issued_at: this.deps.now(), expires_at: expiresAt });
  }

  /** Per-application usage for the panel: grants in the last hour and unexpired grants. */
  async usage(appNames: Map<string, string>): Promise<{ appId: string | null; name: string; lastHour: number; active: number }[]> {
    const now = this.deps.now();
    const since = new Date(now.getTime() - HOUR_MS);
    const rows = await this.grants()
      .aggregate<{ _id: string | null; lastHour: number; active: number }>([
        { $match: { issued_at: { $gte: since } } },
        { $group: { _id: '$app_id', lastHour: { $sum: 1 }, active: { $sum: { $cond: [{ $gt: ['$expires_at', now] }, 1, 0] } } } },
        { $sort: { lastHour: -1 } },
        { $limit: 200 },
      ])
      .toArray();
    return rows.map((r) => ({ appId: r._id, name: r._id ? (appNames.get(r._id) ?? r._id) : 'Owner (panel)', lastHour: r.lastHour, active: r.active }));
  }
}
