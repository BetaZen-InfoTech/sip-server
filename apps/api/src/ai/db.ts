import type { Document } from 'mongodb';
import type { Store } from '../database/mongo';

/** Collections added by migration 0008_ai_ivr that the AI module uses. */
export type AiCollection =
  | 'ai_providers' | 'ai_disclosure_templates' | 'ai_agents' | 'ai_agent_versions' | 'ai_sessions' | 'translation_sessions' | 'transcripts' | 'transcript_segments'
  | 'summaries' | 'ai_usage_daily' | 'ai_jobs' | 'app_ai_policies' | 'voice_prompts' | 'did_routes' | 'ivr_flows' | 'ivr_versions'
  | 'server_settings' | 'call_sessions' | 'recordings' | 'applications' | 'voice_accounts' | 'sip_endpoints' | 'sip_trunks' | 'did_numbers' | 'did_allocations';

/** Typed collection access that does not depend on the name being in the shared COLLECTIONS list at compile time. */
export function aiCol<T extends Document = Document>(store: Store, name: AiCollection) {
  return store.col<T>(name as never);
}

export function isDup(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}
