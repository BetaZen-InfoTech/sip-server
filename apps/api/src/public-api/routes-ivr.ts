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
    operationId: 'listDidRoutes', method: 'get', path: 'did-routes', scope: scope('numbers:read'), summary: 'The routing of the application\'s numbers', tag: 'Numbers',
    response: { status: 200, schema: z.object({ items: z.array(DidRouteModel) }) }, errors: e(), idempotent: false,
  },
  {
    operationId: 'setDidRoute', method: 'post', path: 'did-routes', scope: scope('numbers:route'), summary: 'Route one of the application\'s numbers to a published IVR flow or AI agent', tag: 'Numbers', body: SetRoute,
    response: { status: 200, schema: DidRouteModel }, errors: e('validation_failed', 'not_found', 'flow_not_published', 'target_not_allowed'), idempotent: true,
  },
];
