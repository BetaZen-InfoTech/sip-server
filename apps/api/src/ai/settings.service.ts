import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { RequestMeta } from '../jobs/job.service';
import { aiCol } from './db';
import { AiError } from './errors';

export const COMPLIANCE_VERSION = '2026-12-10.1';
export const COMPLIANCE_TEXT = [
  'Call audio and transcripts are sent to the AI providers you configure (OpenAI, Deepgram, ElevenLabs, Google). That is processing by a third party, possibly in another country. You are responsible for a lawful basis and for the providers\' retention terms.',
  'Every AI or translated call plays a disclosure to the caller before any AI audio. This cannot be switched off.',
  'Outbound AI calls and telemarketing are subject to telecom rules (for India: TRAI DLT and DND registration and consent). Enable outbound AI per application only after you have checked them.',
  'Recordings are transcribed only when the recording consent requirement was satisfied. Transcripts and summaries are machine generated and may contain errors.',
] as const;

export interface AiLimits { maxConcurrentSessions: number; maxConcurrentTranslations: number; latencyWarnMs: number }
export interface AiMediaSettings { portMin: number; portMax: number; byteOrder: 'be' | 'le' | 'auto'; leadMs: number; selfTest: Record<string, unknown> | null }
export interface AiTranscriptionSettings { mode: 'off' | 'auto' | 'on_demand'; providerId: string | null; model: string | null; summaries: boolean; summaryProviderId: string | null; retentionDays: number; /** Set by the 0.7.0 upgrade: live AI transcripts keep being stored until the owner saves the settings. */ legacyLiveTranscripts?: boolean }
export interface AiCompliance { acknowledged: boolean; version: string | null; at: string | null; by: string | null }

/** The wire byte order to use: 'auto' follows the last successful self-test and defaults to network order. */
export function effectiveByteOrder(m: AiMediaSettings): 'be' | 'le' {
  if (m.byteOrder === 'auto') return (m.selfTest as { ok?: boolean; byteOrder?: string } | null)?.ok && (m.selfTest as { byteOrder?: string }).byteOrder === 'le' ? 'le' : 'be';
  return m.byteOrder === 'le' ? 'le' : 'be';
}

export const DEFAULT_LIMITS: AiLimits = { maxConcurrentSessions: 10, maxConcurrentTranslations: 5, latencyWarnMs: 1500 };
export const DEFAULT_MEDIA: AiMediaSettings = { portMin: 40000, portMax: 40999, byteOrder: 'be', leadMs: 60, selfTest: null };
export const DEFAULT_TRANSCRIPTION: AiTranscriptionSettings = { mode: 'off', providerId: null, model: null, summaries: false, summaryProviderId: null, retentionDays: 90 };

export const AiSettingsInput = z
  .object({
    enabled: z.boolean().optional(),
    limits: z.object({ maxConcurrentSessions: z.number().int().min(1).max(100), maxConcurrentTranslations: z.number().int().min(1).max(100), latencyWarnMs: z.number().int().min(200).max(10_000) }).strict().optional(),
    media: z.object({ byteOrder: z.enum(['be', 'le', 'auto']), leadMs: z.number().int().min(20).max(200) }).strict().optional(),
    transcription: z
      .object({
        mode: z.enum(['off', 'auto', 'on_demand']),
        providerId: z.string().uuid().nullable(),
        model: z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/).nullable(),
        summaries: z.boolean(),
        summaryProviderId: z.string().uuid().nullable(),
        retentionDays: z.number().int().min(1).max(3650),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AiSettingsInput = z.infer<typeof AiSettingsInput>;

export interface AiSettings { enabled: boolean; limits: AiLimits; media: AiMediaSettings; transcription: AiTranscriptionSettings; compliance: AiCompliance & { currentVersion: string; text: readonly string[] } }

/** The `ai.*` settings and the compliance acknowledgment (ADR-41). */
export class AiSettingsService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col() {
    return aiCol<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>(this.store, 'server_settings');
  }
  private async read<T>(id: string, fallback: T): Promise<T> {
    const d = await this.col().findOne({ _id: id });
    return d && d.value !== undefined && d.value !== null ? (d.value as T) : fallback;
  }
  private async write(id: string, value: unknown, actor: string): Promise<void> {
    await this.col().updateOne({ _id: id }, { $set: { value, updated_at: this.now(), updated_by: actor } }, { upsert: true });
  }

  async get(): Promise<AiSettings> {
    const [enabled, limits, media, transcription, compliance] = await Promise.all([
      this.read<boolean>('ai.enabled', false),
      this.read<AiLimits>('ai.limits', DEFAULT_LIMITS),
      this.read<AiMediaSettings>('ai.media', DEFAULT_MEDIA),
      this.read<AiTranscriptionSettings>('ai.transcription', DEFAULT_TRANSCRIPTION),
      this.read<AiCompliance>('ai.compliance', { acknowledged: false, version: null, at: null, by: null }),
    ]);
    return {
      enabled: enabled === true,
      limits: { ...DEFAULT_LIMITS, ...limits },
      media: { ...DEFAULT_MEDIA, ...media },
      transcription: { ...DEFAULT_TRANSCRIPTION, ...transcription },
      compliance: { ...compliance, acknowledged: compliance.acknowledged === true && compliance.version === COMPLIANCE_VERSION, currentVersion: COMPLIANCE_VERSION, text: COMPLIANCE_TEXT },
    };
  }

  /** Whether the controller must demand step-up for this change (enabling AI, raising limits, changing transcription). */
  needsStepUp(before: AiSettings, input: AiSettingsInput): boolean {
    if (input.enabled === true && !before.enabled) return true;
    const l = input.limits;
    if (l && (l.maxConcurrentSessions > before.limits.maxConcurrentSessions || l.maxConcurrentTranslations > before.limits.maxConcurrentTranslations)) return true;
    if (input.transcription && JSON.stringify(input.transcription) !== JSON.stringify({ ...before.transcription })) return true;
    return false;
  }

  async update(raw: unknown, actor: string, meta: RequestMeta = {}): Promise<AiSettings> {
    const parsed = AiSettingsInput.safeParse(raw);
    if (!parsed.success) throw new AiError('validation_failed', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;
    const before = await this.get();
    if (input.enabled === true && !before.compliance.acknowledged) throw new AiError('compliance_ack_required', 'acknowledge the data-processing notice before enabling AI');
    if (input.enabled !== undefined) await this.write('ai.enabled', input.enabled, actor);
    if (input.limits) await this.write('ai.limits', input.limits, actor);
    if (input.media) await this.write('ai.media', { ...before.media, ...input.media }, actor);
    if (input.transcription) {
      if (input.transcription.mode !== 'off' && !before.compliance.acknowledged) throw new AiError('compliance_ack_required', 'acknowledge the data-processing notice before enabling transcription');
      await this.write('ai.transcription', input.transcription, actor);
    }
    const after = await this.get();
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.settings.updated', targetType: 'setting', targetId: 'ai', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { enabled: after.enabled, limits: after.limits, media: { byteOrder: after.media.byteOrder, leadMs: after.media.leadMs }, transcription: after.transcription } });
    return after;
  }

  async acknowledge(version: string, actor: string, meta: RequestMeta = {}): Promise<AiSettings['compliance']> {
    if (version !== COMPLIANCE_VERSION) throw new AiError('validation_failed', `the current notice version is ${COMPLIANCE_VERSION}`);
    await this.write('ai.compliance', { acknowledged: true, version, at: this.now().toISOString(), by: actor }, actor);
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.compliance.acknowledged', targetType: 'setting', targetId: 'ai.compliance', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { version } });
    return (await this.get()).compliance;
  }

  async storeMediaSelfTest(result: Record<string, unknown>, actor: string): Promise<void> {
    const cur = await this.read<AiMediaSettings>('ai.media', DEFAULT_MEDIA);
    await this.write('ai.media', { ...DEFAULT_MEDIA, ...cur, selfTest: result }, actor);
  }

  async requireReady(): Promise<AiSettings> {
    const s = await this.get();
    if (!s.enabled) throw new AiError('ai_disabled', 'AI features are switched off');
    if (!s.compliance.acknowledged) throw new AiError('compliance_ack_required', 'the data-processing notice has not been acknowledged');
    return s;
  }
}
