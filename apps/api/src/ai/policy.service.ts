import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { RequestMeta } from '../jobs/job.service';
import { aiCol } from './db';
import { AiError } from './errors';

export interface AppAiPolicyDoc {
  _id: string; // application id
  enabled: boolean;
  allowed_provider_ids: string[];
  allowed_agent_ids: string[];
  outbound_ai_allowed: boolean;
  max_concurrent: number;
  transcripts_access: boolean;
  max_audio_minutes_per_day?: number | null;
  max_tokens_per_day?: number | null;
  max_tts_chars_per_day?: number | null;
  updated_at: Date;
  updated_by: string;
}

export interface AppAiPolicy {
  appId: string;
  enabled: boolean;
  allowedProviderIds: string[];
  allowedAgentIds: string[];
  outboundAiAllowed: boolean;
  maxConcurrent: number;
  transcriptsAccess: boolean;
  maxAudioMinutesPerDay: number | null;
  maxTokensPerDay: number | null;
  maxTtsCharsPerDay: number | null;
  updatedAt: string | null;
}

const cap = z.number().int().min(0).max(100_000_000).nullable();
export const AppAiPolicyInput = z
  .object({
    enabled: z.boolean(),
    allowedProviderIds: z.array(z.string().uuid()).max(50),
    allowedAgentIds: z.array(z.string().uuid()).max(200),
    outboundAiAllowed: z.boolean(),
    maxConcurrent: z.number().int().min(0).max(100),
    transcriptsAccess: z.boolean(),
    maxAudioMinutesPerDay: cap.optional(),
    maxTokensPerDay: cap.optional(),
    maxTtsCharsPerDay: cap.optional(),
  })
  .strict();

/** Per-application AI permissions. A missing document means everything is off (safe default). */
export class AppAiPolicyService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col() {
    return aiCol<AppAiPolicyDoc>(this.store, 'app_ai_policies');
  }

  static view(appId: string, d: AppAiPolicyDoc | null): AppAiPolicy {
    return {
      appId,
      enabled: d?.enabled ?? false,
      allowedProviderIds: d?.allowed_provider_ids ?? [],
      allowedAgentIds: d?.allowed_agent_ids ?? [],
      outboundAiAllowed: d?.outbound_ai_allowed ?? false,
      maxConcurrent: d?.max_concurrent ?? 0,
      transcriptsAccess: d?.transcripts_access ?? false,
      maxAudioMinutesPerDay: d?.max_audio_minutes_per_day ?? null,
      maxTokensPerDay: d?.max_tokens_per_day ?? null,
      maxTtsCharsPerDay: d?.max_tts_chars_per_day ?? null,
      updatedAt: d ? d.updated_at.toISOString() : null,
    };
  }

  async get(appId: string): Promise<AppAiPolicy> {
    return AppAiPolicyService.view(appId, await this.col().findOne({ _id: appId }));
  }

  async put(appId: string, raw: unknown, actor: string, meta: RequestMeta = {}): Promise<AppAiPolicy> {
    const app = await aiCol(this.store, 'applications').findOne({ _id: appId as never }, { projection: { _id: 1 } });
    if (!app) throw new AiError('not_found', 'application not found');
    const p = AppAiPolicyInput.safeParse(raw);
    if (!p.success) throw new AiError('validation_failed', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const i = p.data;
    const doc: Omit<AppAiPolicyDoc, '_id'> = {
      enabled: i.enabled,
      allowed_provider_ids: [...new Set(i.allowedProviderIds)],
      allowed_agent_ids: [...new Set(i.allowedAgentIds)],
      outbound_ai_allowed: i.outboundAiAllowed,
      max_concurrent: i.maxConcurrent,
      transcripts_access: i.transcriptsAccess,
      max_audio_minutes_per_day: i.maxAudioMinutesPerDay ?? null,
      max_tokens_per_day: i.maxTokensPerDay ?? null,
      max_tts_chars_per_day: i.maxTtsCharsPerDay ?? null,
      updated_at: this.now(),
      updated_by: actor,
    };
    await this.col().updateOne({ _id: appId }, { $set: doc }, { upsert: true });
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.app_policy.updated', targetType: 'application', targetId: appId, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { enabled: i.enabled, outboundAiAllowed: i.outboundAiAllowed, transcriptsAccess: i.transcriptsAccess, maxConcurrent: i.maxConcurrent, providers: doc.allowed_provider_ids.length, agents: doc.allowed_agent_ids.length } });
    return this.get(appId);
  }
}
