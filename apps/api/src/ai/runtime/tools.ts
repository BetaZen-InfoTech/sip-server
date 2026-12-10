import { z } from 'zod';
import type { ToolSpec } from '../providers/types';

/** The only two tools a voice agent has in this phase. Arguments are validated; nothing else can be called. */
export const HandoverArgs = z.object({ reason: z.string().max(200).default('') });
export const EndCallArgs = z.object({ reason: z.string().max(200).default('') });

export function toolSpecs(enabled: { handover: boolean; endCall: boolean }): ToolSpec[] {
  const out: ToolSpec[] = [];
  const params = { type: 'object', properties: { reason: { type: 'string', maxLength: 200, description: 'Short reason' } }, additionalProperties: false };
  if (enabled.handover) out.push({ name: 'handover_to_human', description: 'Transfer the caller to a human agent.', parameters: params });
  if (enabled.endCall) out.push({ name: 'end_call', description: 'End the call politely when the conversation is finished.', parameters: params });
  return out;
}

export type ToolOutcome = { name: 'handover' | 'end_call'; reason: string } | null;

/** Maps a model tool call to an outcome; unknown tools and invalid arguments are ignored (never executed). */
export function parseToolCall(name: string, args: unknown, enabled: { handover: boolean; endCall: boolean }): ToolOutcome {
  const raw = typeof args === 'string' ? safeJson(args) : args;
  if (name === 'handover_to_human' && enabled.handover) {
    const p = HandoverArgs.safeParse(raw ?? {});
    return p.success ? { name: 'handover', reason: p.data.reason } : null;
  }
  if (name === 'end_call' && enabled.endCall) {
    const p = EndCallArgs.safeParse(raw ?? {});
    return p.success ? { name: 'end_call', reason: p.data.reason } : null;
  }
  return null;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
