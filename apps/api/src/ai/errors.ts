/** Errors of the AI module. Controllers map them to the API envelope (code, status, optional details). */
export type AiErrorCode =
  | 'validation_failed' | 'not_found' | 'conflict' | 'in_use' | 'step_up_required'
  | 'provider_key_missing' | 'provider_disabled' | 'provider_not_allowed' | 'capability_not_supported'
  | 'provider_error' | 'ai_disabled' | 'compliance_ack_required' | 'ai_budget_exceeded' | 'ai_capacity'
  | 'mode_conflict' | 'media_unavailable' | 'runtime_unavailable' | 'rate_limited' | 'draft_conflict'
  | 'graph_invalid' | 'prompt_missing' | 'transcript_not_available' | 'target_not_allowed' | 'mode_not_supported'
  | 'disclosure_not_approved';

export const AI_ERROR_STATUS: Record<AiErrorCode, number> = {
  validation_failed: 422, not_found: 404, conflict: 409, in_use: 409, step_up_required: 403,
  provider_key_missing: 409, provider_disabled: 409, provider_not_allowed: 403, capability_not_supported: 422,
  provider_error: 502, ai_disabled: 409, compliance_ack_required: 409, ai_budget_exceeded: 429, ai_capacity: 429,
  mode_conflict: 409, media_unavailable: 503, runtime_unavailable: 503, rate_limited: 429, draft_conflict: 409,
  graph_invalid: 422, prompt_missing: 422, transcript_not_available: 404, target_not_allowed: 422, mode_not_supported: 422,
  disclosure_not_approved: 409,
};

export class AiError extends Error {
  override readonly name = 'AiError';
  readonly status: number;
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = AI_ERROR_STATUS[code];
  }
}
