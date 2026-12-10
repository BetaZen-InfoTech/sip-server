/**
 * Voice-layer error (IVR, prompts, DID routes, orchestrator). Same shape as AiError and CallError:
 * a stable machine-readable code, an HTTP status and optional structured details. The HTTP
 * controllers map it to the API envelope.
 */
export type VoiceErrorCode =
  | 'not_found'
  | 'validation_failed'
  | 'graph_invalid'
  | 'draft_conflict'
  | 'flow_not_published'
  | 'in_use'
  | 'prompt_missing'
  | 'audio_invalid'
  | 'unsupported_media_type'
  | 'payload_too_large'
  | 'target_not_allowed'
  | 'provider_key_missing'
  | 'provider_error'
  | 'mode_conflict'
  | 'conflict'
  | 'runtime_unavailable'
  | 'step_up_required'
  | 'ai_disabled'
  | 'media_unavailable'
  | 'limit_exceeded';

export const VOICE_ERROR_STATUS: Record<VoiceErrorCode, number> = {
  not_found: 404,
  validation_failed: 422,
  graph_invalid: 422,
  draft_conflict: 409,
  flow_not_published: 409,
  in_use: 409,
  prompt_missing: 422,
  audio_invalid: 422,
  unsupported_media_type: 415,
  payload_too_large: 413,
  target_not_allowed: 422,
  provider_key_missing: 409,
  provider_error: 502,
  mode_conflict: 409,
  conflict: 409,
  runtime_unavailable: 503,
  step_up_required: 403,
  ai_disabled: 409,
  media_unavailable: 503,
  limit_exceeded: 422,
};

export class VoiceError extends Error {
  override readonly name = 'VoiceError';
  readonly status: number;
  constructor(
    readonly code: VoiceErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = VOICE_ERROR_STATUS[code];
  }
}
