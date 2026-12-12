/**
 * Phase 13 (ADR-65): live transcripts of AI agent and translation sessions follow the owner's transcription mode and
 * the recording consent. Pure function; the modes apply it at session start.
 */
export type LiveTranscriptDecision = { store: true } | { store: false; reason: 'transcription_off' | 'on_demand_only' | 'consent_not_given' | 'app_policy' };

export function liveTranscriptPolicy(i: {
  mode: 'off' | 'auto' | 'on_demand';
  /** The call's active recording consent, if any (null: the call is not recorded). */
  recordingConsent: { required: boolean; announced: boolean } | null;
  /** The application's transcript permission; null for owner calls. */
  appTranscriptsAllowed: boolean | null;
}): LiveTranscriptDecision {
  if (i.mode === 'off') return { store: false, reason: 'transcription_off' };
  if (i.mode === 'on_demand') return { store: false, reason: 'on_demand_only' };
  if (i.recordingConsent && i.recordingConsent.required && !i.recordingConsent.announced) return { store: false, reason: 'consent_not_given' };
  if (i.appTranscriptsAllowed === false) return { store: false, reason: 'app_policy' };
  return { store: true };
}
