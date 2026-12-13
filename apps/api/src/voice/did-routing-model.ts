import { z } from 'zod';
import { isValidTimezone } from './hours';

/**
 * DID-level business hours and fallback (ADR-95). Stored per number in `did_routing`, evaluated by
 * DidRoutesService and the call runtime. Only the owner sets them; every target is checked when saved
 * and again when a call is routed.
 */

const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
function isRealDate(v: string): boolean {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
const DATE = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

export const DidTargetInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('endpoint'), endpointId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('voice_account'), voiceAccountId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal('ivr'), flowId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal('reject') }).strict(),
]);
export type DidTargetInput = z.infer<typeof DidTargetInput>;

export const WeeklyWindowInput = z
  .object({
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    from: z.string().regex(HHMM, 'HH:MM'),
    to: z.string().regex(HHMM, 'HH:MM'),
  })
  .strict()
  .refine((w) => w.from < w.to, { message: 'from must be before to (a window never crosses midnight; add a second window)', path: ['to'] });

export const DidScheduleInput = z
  .object({
    tz: z.string().min(1).max(64).refine(isValidTimezone, 'unknown time zone (use an IANA name such as Asia/Kolkata)'),
    weekly: z.array(WeeklyWindowInput).min(1).max(14),
    holidays: z.array(z.string().regex(DATE, 'YYYY-MM-DD').refine(isRealDate, 'not a real calendar date')).max(100).default([]),
    closedTarget: DidTargetInput,
  })
  .strict();
export type DidScheduleInput = z.infer<typeof DidScheduleInput>;

export const DidFallbackInput = z
  .object({
    /** Seconds the primary destination rings before the fallback applies (no-answer). */
    afterSec: z.number().int().min(5).max(120).default(25),
    onBusy: DidTargetInput.nullable().default(null),
    onNoAnswer: DidTargetInput.nullable().default(null),
    onOffline: DidTargetInput.nullable().default(null),
  })
  .strict()
  .refine((f) => f.onBusy || f.onNoAnswer || f.onOffline, { message: 'set at least one of onBusy, onNoAnswer, onOffline', path: ['onBusy'] });
export type DidFallbackInput = z.infer<typeof DidFallbackInput>;

/** Stored form (ids only). */
export type StoredTarget = { kind: 'endpoint'; endpoint_id: string } | { kind: 'voice_account'; voice_account_id: string } | { kind: 'ivr'; flow_id: string } | { kind: 'reject' };

export interface DidRoutingDoc {
  _id: string; // E.164
  schedule: { tz: string; weekly: { days: number[]; from: string; to: string }[]; holidays: string[]; closed_target: StoredTarget } | null;
  fallback: { after_sec: number; on_busy: StoredTarget | null; on_no_answer: StoredTarget | null; on_offline: StoredTarget | null } | null;
  updated_at: Date;
  updated_by: string;
}

export const toStored = (t: DidTargetInput): StoredTarget => {
  switch (t.kind) {
    case 'endpoint':
      return { kind: 'endpoint', endpoint_id: t.endpointId };
    case 'voice_account':
      return { kind: 'voice_account', voice_account_id: t.voiceAccountId };
    case 'ivr':
      return { kind: 'ivr', flow_id: t.flowId };
    case 'reject':
      return { kind: 'reject' };
  }
};

export const fromStored = (t: StoredTarget): DidTargetInput => {
  switch (t.kind) {
    case 'endpoint':
      return { kind: 'endpoint', endpointId: t.endpoint_id };
    case 'voice_account':
      return { kind: 'voice_account', voiceAccountId: t.voice_account_id };
    case 'ivr':
      return { kind: 'ivr', flowId: t.flow_id };
    case 'reject':
      return { kind: 'reject' };
  }
};

/** What the runtime acts on: a target resolved to a name it can dial. */
export type ResolvedTarget = { kind: 'endpoint'; username: string } | { kind: 'ivr'; flowId: string } | { kind: 'reject' };

export type FallbackReason = 'busy' | 'no_answer' | 'offline';

export type DidAdmission =
  | { action: 'continue'; did: string | null; /** Ring time of the primary destination when a fallback exists; null = default. */ afterSec: number | null }
  | { action: 'reject'; did: string }
  | { action: 'endpoint'; did: string; username: string };

/** Implemented by DidRoutesService; called by the call runtime (controlled mode only). Both calls never throw into the call path. */
export interface DidPolicy {
  admission(q: { trunk: string; exten: string | null }): Promise<DidAdmission>;
  fallback(q: { trunk: string; exten: string | null; reason: FallbackReason }): Promise<ResolvedTarget | null>;
}

/** Maps a hangup cause of the primary leg to a fallback reason; null = no fallback applies (e.g. rejected, congestion). */
export function fallbackReasonOf(cause: number | null): FallbackReason | null {
  switch (cause) {
    case 17:
      return 'busy';
    case 18:
    case 19:
    case 102:
      return 'no_answer';
    case 1:
    case 3:
    case 20:
    case 27:
      return 'offline';
    default:
      return null;
  }
}
