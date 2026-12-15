import { z } from 'zod';
import type { Scope } from '../apps/catalog';
import type { RouteSpec } from './contract';

/**
 * /v1 routes of the IVR module (Phase 10). `import type` only from contract.ts (no import cycle);
 * contract.ts spreads IVR_ROUTES into ROUTES. An application's flows use only text prompts that are
 * spoken by an allowed text-to-speech provider when the flow is published, and never dial external numbers.
 */
const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });
const Id = z.object({ id: uuid });
const lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/);

export const IvrIssueModel = z.object({ severity: z.enum(['error', 'warning']), code: z.string(), nodeId: z.string().nullable(), path: z.string(), message: z.string() }).meta({ id: 'IvrIssue' });
export const IvrVersionModel = z
  .object({ version: z.number().int(), createdAt: stamp, createdBy: z.string(), note: z.string(), nodeCount: z.number().int(), languages: z.array(z.string()), hasExternalTransfer: z.boolean(), published: z.boolean() })
  .meta({ id: 'IvrVersion' });
export const IvrFlowModel = z
  .object({
    id: uuid, name: z.string(), description: z.string(), tenantId: z.string().nullable(), languages: z.array(z.string()), defaultLanguage: z.string(), draftRev: z.number().int(), draftUpdatedAt: stamp,
    publishedVersion: z.number().int().nullable(), publishedAt: stamp.nullable(), archived: z.boolean(), routedDids: z.array(z.string()), errorCount: z.number().int(), warningCount: z.number().int(), createdAt: stamp, updatedAt: stamp,
  })
  .meta({ id: 'IvrFlow', description: 'An IVR flow owned by the application. Calls use the published version.' });
export const IvrFlowDetailModel = IvrFlowModel.extend({ graph: z.unknown(), issues: z.array(IvrIssueModel), versions: z.array(IvrVersionModel) }).meta({ id: 'IvrFlowDetail' });
export const DidRouteModel = z
  .object({
    did: z.string(), label: z.string(), trunk: z.string(),
    target: z.union([z.object({ kind: z.literal('ivr'), flowId: uuid, flowName: z.string(), publishedVersion: z.number().int().nullable() }), z.object({ kind: z.literal('ai_agent'), agentId: uuid, agentName: z.string(), publishedVersion: z.number().int().nullable() })]).nullable(),
    effective: z.enum(['endpoint', 'managed', 'apply_required', 'inactive_direct_mode', 'unrouted']),
  })
  .meta({ id: 'DidRoute', description: 'The routing of one of the application\'s numbers. `apply_required`: the owner must apply the SIP configuration before the route takes effect.' });

const TextPrompt = z.object({ key: z.string().min(1).max(40), lang, text: z.string().trim().min(1).max(1000) }).strict();
const Create = z.object({ name: z.string().trim().min(2).max(80), description: z.string().max(300).optional(), tenantId: uuid.optional(), languages: z.array(lang).min(1).max(10), defaultLanguage: lang, prompts: z.array(TextPrompt).max(200).optional() }).strict();
const Draft = z.object({ graph: z.unknown().optional(), draftRev: z.number().int().min(1), prompts: z.array(TextPrompt).max(200).optional() }).strict();
const Publish = z.object({ draftRev: z.number().int().min(1), note: z.string().max(300).optional(), ttsProviderId: z.string().min(1).max(64).optional() }).strict();
const Rollback = z.object({ version: z.number().int().min(1) }).strict();
const ListQ = z.object({ cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).default(50), q: z.string().max(80).optional(), archived: z.enum(['true', 'false']).optional() });
const SetRoute = z
  .object({ did: z.string().regex(/^\+[1-9][0-9]{6,14}$/), target: z.discriminatedUnion('kind', [z.object({ kind: z.literal('ivr'), flowId: uuid }).strict(), z.object({ kind: z.literal('ai_agent'), agentId: uuid }).strict()]) })
  .strict();

const PromptView = z
  .object({ id: uuid, ownerKind: z.enum(['ivr_flow', 'ai_agent']), ownerId: uuid, key: z.string(), lang: z.string(), text: z.string().nullable(), source: z.enum(['upload', 'tts']).nullable(), hasAudio: z.boolean(), durationMs: z.number().int().nullable(), updatedAt: stamp })
  .meta({ id: 'IvrPrompt', description: 'A spoken prompt of one of the application\'s IVR flows (text and/or audio). The audio hash and provider settings are not exposed.' });
const IvrRunModel = z
  .object({ sessionId: uuid, flowId: uuid, flowName: z.string(), version: z.number().int(), startedAt: stamp, endedAt: stamp.nullable(), outcome: z.string().nullable(), lang: z.string(), steps: z.number().int(), path: z.array(z.object({ node: z.string(), type: z.string(), at: stamp })), error: z.string().nullable() })
  .meta({ id: 'IvrRun', description: 'One execution of a flow (the call\'s session id).' });
const IvrCallbackModel = z
  .object({ id: uuid, sessionId: uuid, flowId: uuid, node: z.string(), number: z.string(), did: z.string().nullable(), state: z.enum(['pending', 'done', 'cancelled']), dueAt: stamp, createdAt: stamp })
  .meta({ id: 'IvrCallback', description: 'A call-back request stored by a callback node of the application\'s flow.' });
const Validate = z.object({ graph: z.unknown().optional() }).strict();
const Synth = z.object({ providerId: z.string().min(1).max(64), voice: z.string().max(64).optional(), model: z.string().max(64).optional() }).strict();
const RunsQ = z.object({ flowId: uuid.optional(), outcome: z.string().max(20).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const CallbacksQ = z.object({ flowId: uuid.optional(), state: z.enum(['pending', 'done', 'cancelled']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const RunParam = z.object({ sessionId: uuid });

const COMMON = ['invalid_token', 'insufficient_scope', 'rate_limited'];
const e = (...extra: string[]) => [...COMMON, ...extra] as unknown as RouteSpec['errors'];
const scope = (s: string) => s as Scope;

export const IVR_ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'listIvrFlows', method: 'get', path: 'ivr/flows', scope: scope('ivr:manage'), summary: 'List the application\'s IVR flows', tag: 'IVR', query: ListQ,
    response: { status: 200, schema: z.object({ items: z.array(IvrFlowModel), nextCursor: z.string().nullable() }) }, errors: e('validation_failed'), idempotent: false,
  },
  {
    operationId: 'createIvrFlow', method: 'post', path: 'ivr/flows', scope: scope('ivr:manage'), summary: 'Create an IVR flow (a draft)', tag: 'IVR', body: Create,
    description: 'Starts from a template graph. `prompts` are text prompts (key, language, text); they are spoken by a text-to-speech provider when the flow is published.',
    response: { status: 200, schema: IvrFlowDetailModel }, errors: e('validation_failed', 'conflict'), idempotent: true,
  },
  {
    operationId: 'getIvrFlow', method: 'get', path: 'ivr/flows/:id', scope: scope('ivr:manage'), summary: 'Get one IVR flow with its draft, issues and versions', tag: 'IVR', params: Id,
    response: { status: 200, schema: IvrFlowDetailModel }, errors: e('not_found'), idempotent: false,
  },
  {
    operationId: 'updateIvrFlowDraft', method: 'patch', path: 'ivr/flows/:id/draft', scope: scope('ivr:manage'), summary: 'Save the draft graph and text prompts', tag: 'IVR', params: Id, body: Draft,
    description: 'Send the `draftRev` you read; a different revision answers 409 `draft_conflict`. Issues are returned, they do not block saving.',
    response: { status: 200, schema: z.object({ draftRev: z.number().int(), issues: z.array(IvrIssueModel) }) }, errors: e('validation_failed', 'not_found', 'draft_conflict'), idempotent: false,
  },
  {
    operationId: 'publishIvrFlow', method: 'post', path: 'ivr/flows/:id/publish', scope: scope('ivr:manage'), summary: 'Publish the draft as a new immutable version', tag: 'IVR', params: Id, body: Publish,
    description: 'Text prompts without audio are synthesized with an allowed provider first; without a provider key this answers 409 `provider_key_missing` (BLOCKED). Graph errors answer 422 `graph_invalid`.',
    response: { status: 200, schema: IvrVersionModel }, errors: e('validation_failed', 'not_found', 'graph_invalid', 'draft_conflict', 'prompt_missing', 'provider_key_missing', 'provider_not_allowed', 'ai_disabled', 'target_not_allowed'), idempotent: true,
  },
  {
    operationId: 'rollbackIvrFlow', method: 'post', path: 'ivr/flows/:id/rollback', scope: scope('ivr:manage'), summary: 'Make an earlier version the published one', tag: 'IVR', params: Id, body: Rollback,
    response: { status: 200, schema: IvrFlowModel }, errors: e('validation_failed', 'not_found'), idempotent: true,
  },
  {
    operationId: 'archiveIvrFlow', method: 'post', path: 'ivr/flows/:id/archive', scope: scope('ivr:manage'), summary: 'Deactivate (archive) an IVR flow', tag: 'IVR', params: Id,
    description: 'An archived flow no longer answers calls; numbers routed to it stop routing to it. Nothing is deleted: unarchive restores it.',
    response: { status: 200, schema: IvrFlowModel }, errors: e('not_found'), idempotent: true,
  },
  {
    operationId: 'unarchiveIvrFlow', method: 'post', path: 'ivr/flows/:id/unarchive', scope: scope('ivr:manage'), summary: 'Reactivate an archived IVR flow', tag: 'IVR', params: Id,
    response: { status: 200, schema: IvrFlowModel }, errors: e('not_found'), idempotent: true,
  },
  {
    operationId: 'validateIvrFlow', method: 'post', path: 'ivr/flows/:id/validate', scope: scope('ivr:manage'), summary: 'Validate the draft (or a graph you send) without saving', tag: 'IVR', params: Id, body: Validate,
    response: { status: 200, schema: z.object({ issues: z.array(IvrIssueModel) }) }, errors: e('validation_failed', 'not_found'), idempotent: false,
  },
  {
    operationId: 'listIvrFlowVersions', method: 'get', path: 'ivr/flows/:id/versions', scope: scope('ivr:manage'), summary: 'Published versions of an IVR flow', tag: 'IVR', params: Id,
    response: { status: 200, schema: z.object({ items: z.array(IvrVersionModel) }) }, errors: e('not_found'), idempotent: false,
  },
  {
    operationId: 'listIvrPrompts', method: 'get', path: 'ivr/flows/:id/prompts', scope: scope('ivr:manage'), summary: 'Prompts (text and audio) of an IVR flow', tag: 'IVR', params: Id,
    response: { status: 200, schema: z.object({ items: z.array(PromptView) }) }, errors: e('not_found'), idempotent: false,
  },
  {
    operationId: 'uploadIvrPromptAudio', method: 'post', path: 'ivr/prompts/:id/audio', scope: scope('ivr:manage'), summary: 'Upload the audio of a prompt (greeting or multilingual prompt)', tag: 'IVR', params: Id,
    description: 'The request body is the raw audio, Content-Type `audio/wav` (at most 6 MB; converted to 16 kHz mono). It replaces the audio of that prompt (key and language). There is no JSON body.',
    response: { status: 200, schema: PromptView }, errors: e('validation_failed', 'not_found'), idempotent: false,
  },
  {
    operationId: 'synthesizeIvrPrompt', method: 'post', path: 'ivr/prompts/:id/synthesize', scope: scope('ivr:manage'), summary: 'Synthesize the audio of a prompt from its text', tag: 'IVR', params: Id, body: Synth,
    description: 'Needs a text-to-speech provider that is allowed for the application and has a key; otherwise 409 `provider_key_missing`.',
    response: { status: 200, schema: PromptView }, errors: e('validation_failed', 'not_found', 'provider_key_missing', 'provider_not_allowed', 'ai_disabled'), idempotent: false,
  },
  {
    operationId: 'getIvrPromptAudio', method: 'get', path: 'ivr/prompts/:id/audio', scope: scope('ivr:manage'), summary: 'Download the audio of a prompt', tag: 'IVR', params: Id,
    description: 'Answers `audio/wav` (16 kHz mono), not JSON.',
    response: { status: 200, schema: z.string().describe('audio/wav bytes'), contentType: 'audio/wav' }, errors: e('not_found'), idempotent: false,
  },
  {
    operationId: 'listIvrRuns', method: 'get', path: 'ivr/runs', scope: scope('ivr:manage'), summary: 'Executions (logs) of the application\'s IVR flows', tag: 'IVR', query: RunsQ,
    response: { status: 200, schema: z.object({ items: z.array(IvrRunModel), nextCursor: z.string().nullable() }) }, errors: e('validation_failed'), idempotent: false,
  },
  {
    operationId: 'getIvrRun', method: 'get', path: 'ivr/runs/:sessionId', scope: scope('ivr:manage'), summary: 'One execution of an IVR flow with its path', tag: 'IVR', params: RunParam,
    response: { status: 200, schema: IvrRunModel }, errors: e('not_found'), idempotent: false,
  },
  {
    operationId: 'listIvrCallbacks', method: 'get', path: 'ivr/callbacks', scope: scope('ivr:manage'), summary: 'Call-back requests collected by the application\'s IVR flows', tag: 'IVR', query: CallbacksQ,
    response: { status: 200, schema: z.object({ items: z.array(IvrCallbackModel) }) }, errors: e('validation_failed'), idempotent: false,
  },
  {
    operationId: 'listDidRoutes', method: 'get', path: 'did-routes', scope: scope('numbers:read'), summary: 'The routing of the application\'s numbers', tag: 'Numbers',
    response: { status: 200, schema: z.object({ items: z.array(DidRouteModel) }) }, errors: e(), idempotent: false,
  },
  {
    operationId: 'setDidRoute', method: 'post', path: 'did-routes', scope: scope('numbers:route'), summary: 'Route one of the application\'s numbers to a published IVR flow or AI agent', tag: 'Numbers', body: SetRoute,
    response: { status: 200, schema: DidRouteModel }, errors: e('validation_failed', 'not_found', 'flow_not_published', 'target_not_allowed'), idempotent: true,
  },
];
