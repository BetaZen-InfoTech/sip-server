import { z } from 'zod';
import type { Scope } from '../apps/catalog';
import type { RouteSpec } from './contract';

/**
 * /v1 routes of the AI module (Phase 10). `import type` only from contract.ts, so there is no import cycle;
 * contract.ts spreads AI_ROUTES into ROUTES. Scopes and error codes are the ones Phase 10 adds there.
 */
const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });
const Id = z.object({ id: uuid });
const lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/);

export const AiAgentModel = z
  .object({
    id: uuid, kind: z.enum(['voice_agent', 'translator']), name: z.string(), tenantId: z.string().nullable(), draftRev: z.number().int(), publishedVersion: z.number().int().nullable(), archived: z.boolean(),
    errorCount: z.number().int(), warningCount: z.number().int(), languages: z.array(z.string()), createdAt: stamp, updatedAt: stamp,
  })
  .meta({ id: 'AiAgent', description: 'A voice agent or translator owned by the application. Calls use the published version.' });
export const AiIssueModel = z.object({ severity: z.enum(['error', 'warning']), code: z.string(), nodeId: z.string().nullable(), path: z.string(), message: z.string() }).meta({ id: 'AiIssue' });
export const AiAgentVersionModel = z.object({ version: z.number().int(), createdAt: stamp, note: z.string(), published: z.boolean() }).meta({ id: 'AiAgentVersion' });
export const AiAgentDetailModel = AiAgentModel.extend({ config: z.record(z.string(), z.unknown()), issues: z.array(AiIssueModel), versions: z.array(AiAgentVersionModel) }).meta({ id: 'AiAgentDetail' });

export const AiTranscriptModel = z
  .object({
    id: uuid, callId: uuid, source: z.enum(['ai_agent', 'translation', 'post_call']), state: z.enum(['live', 'complete', 'failed']), aiGenerated: z.literal(true), languages: z.array(z.string()), createdAt: stamp, completedAt: stamp.nullable(),
    segments: z.array(z.object({ seq: z.number().int(), speaker: z.enum(['caller', 'agent', 'ai', 'mixed']), lang: z.string().nullable(), text: z.string(), translation: z.object({ lang: z.string(), text: z.string() }).nullable(), startMs: z.number().int(), endMs: z.number().int(), aiGenerated: z.boolean(), interrupted: z.boolean() })),
    summary: z.object({ id: uuid, text: z.string(), language: z.string(), aiGenerated: z.literal(true), label: z.string(), createdAt: stamp }).nullable(),
  })
  .meta({ id: 'AiTranscript', description: 'Machine-generated transcript. Every segment and the summary are marked as AI generated; they may contain errors.' });

const Create = z.object({ kind: z.enum(['voice_agent', 'translator']), name: z.string().trim().min(2).max(80), tenantId: uuid.optional() }).strict();
const Draft = z.object({ config: z.record(z.string(), z.unknown()), draftRev: z.number().int().min(1) }).strict();
const Publish = z.object({ draftRev: z.number().int().min(1), note: z.string().max(300).optional() }).strict();
const ListQ = z.object({ kind: z.enum(['voice_agent', 'translator']).optional() });
const StartAi = z.object({ agentId: uuid, agentLeg: z.enum(['leave', 'stay']).optional(), language: lang.optional() }).strict();
const StopAi = z.object({ handoverTo: z.record(z.string(), z.unknown()).nullable().optional() }).strict();
const StartTr = z.object({ translatorId: uuid, agentLegId: z.string().min(1).max(128), partyLegId: z.string().min(1).max(128).optional() }).strict();
const Ok = z.object({ ok: z.literal(true) });
const Empty = z.object({}).strict();
export const AiDisclosureTemplateModel = z
  .object({ id: uuid, name: z.string(), version: z.number().int(), languages: z.array(z.string()) })
  .meta({ id: 'AiDisclosureTemplate', description: 'An owner-approved AI disclosure template. An agent publishes with `disclosureTemplateId` to speak its text.' });

const COMMON = ['invalid_token', 'insufficient_scope', 'rate_limited'];
const e = (...extra: string[]) => [...COMMON, ...extra] as unknown as RouteSpec['errors'];
const AI_ERRORS = ['validation_failed', 'not_found', 'ai_disabled', 'compliance_ack_required', 'provider_key_missing', 'provider_not_allowed', 'capability_not_supported', 'ai_budget_exceeded', 'ai_capacity', 'mode_conflict', 'media_unavailable', 'runtime_unavailable'];
const scope = (s: string) => s as Scope;

export const AI_ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'listAiAgents', method: 'get', path: 'ai/agents', scope: scope('ai:manage'), summary: 'List the application\'s AI agents and translators', tag: 'AI', query: ListQ,
    response: { status: 200, schema: z.object({ items: z.array(AiAgentModel) }) }, errors: e('validation_failed'), idempotent: false,
  },
  {
    operationId: 'createAiAgent', method: 'post', path: 'ai/agents', scope: scope('ai:manage'), summary: 'Create an AI agent or translator (a draft)', tag: 'AI', body: Create,
    response: { status: 200, schema: AiAgentDetailModel }, errors: e('validation_failed', 'conflict', 'ai_disabled'), idempotent: true,
  },
  {
    operationId: 'listAiDisclosureTemplates', method: 'get', path: 'ai/disclosure-templates', scope: scope('ai:manage'), summary: 'List the owner-approved AI disclosure templates', tag: 'AI',
    description: 'Only approved templates are listed. Set `disclosureTemplateId` in the agent configuration to use one; publishing an application agent without an approved template answers 409 `disclosure_not_approved`.',
    response: { status: 200, schema: z.object({ items: z.array(AiDisclosureTemplateModel) }) }, errors: e(), idempotent: false,
  },
  {
    operationId: 'getAiAgent', method: 'get', path: 'ai/agents/:id', scope: scope('ai:manage'), summary: 'Get one AI agent with its draft, issues and versions', tag: 'AI', params: Id,
    response: { status: 200, schema: AiAgentDetailModel }, errors: e('not_found'), idempotent: false,
  },
  {
    operationId: 'updateAiAgentDraft', method: 'patch', path: 'ai/agents/:id/draft', scope: scope('ai:manage'), summary: 'Save the draft configuration', tag: 'AI', params: Id, body: Draft,
    description: 'Send the `draftRev` you read; a different revision answers 409 `draft_conflict`. Issues are returned, they do not block saving.',
    response: { status: 200, schema: z.object({ draftRev: z.number().int(), issues: z.array(AiIssueModel) }) }, errors: e('validation_failed', 'not_found', 'conflict'), idempotent: false,
  },
  {
    operationId: 'publishAiAgent', method: 'post', path: 'ai/agents/:id/publish', scope: scope('ai:manage'), summary: 'Publish the draft as a new immutable version', tag: 'AI', params: Id, body: Publish,
    description: 'Generates the spoken notices with an allowed text-to-speech provider. Without a provider key this answers 409 `provider_key_missing` (BLOCKED).',
    response: { status: 200, schema: AiAgentVersionModel }, errors: e(...AI_ERRORS, 'conflict', 'disclosure_not_approved'), idempotent: true,
  },
  {
    operationId: 'startCallAi', method: 'post', path: 'calls/:id/ai/start', scope: scope('ai:control'), summary: 'Hand a live call to an AI agent', tag: 'AI', params: Id, body: StartAi,
    response: { status: 200, schema: Ok }, errors: e(...AI_ERRORS, 'call_state_changed'), idempotent: true,
  },
  {
    operationId: 'stopCallAi', method: 'post', path: 'calls/:id/ai/stop', scope: scope('ai:control'), summary: 'Stop the AI agent on a call', tag: 'AI', params: Id, body: StopAi,
    response: { status: 200, schema: Ok }, errors: e('validation_failed', 'not_found', 'mode_conflict', 'runtime_unavailable', 'call_state_changed'), idempotent: true,
  },
  {
    operationId: 'startCallTranslation', method: 'post', path: 'calls/:id/translation/start', scope: scope('ai:control'), summary: 'Start real-time translation between the two parties of a call', tag: 'AI', params: Id, body: StartTr,
    response: { status: 200, schema: Ok }, errors: e(...AI_ERRORS, 'call_state_changed'), idempotent: true,
  },
  {
    operationId: 'stopCallTranslation', method: 'post', path: 'calls/:id/translation/stop', scope: scope('ai:control'), summary: 'Stop translation on a call', tag: 'AI', params: Id, body: Empty,
    response: { status: 200, schema: Ok }, errors: e('not_found', 'mode_conflict', 'runtime_unavailable', 'call_state_changed'), idempotent: true,
  },
  {
    operationId: 'getCallTranscript', method: 'get', path: 'calls/:id/transcript', scope: scope('transcripts:read'), summary: 'Read the transcript of a call (AI generated)', tag: 'AI', params: Id,
    description: 'Needs the `transcripts:read` scope and the owner\'s transcript access for the application. Webhooks never carry transcript text.',
    response: { status: 200, schema: AiTranscriptModel }, errors: e('not_found', 'transcript_not_available'), idempotent: false,
  },
];
