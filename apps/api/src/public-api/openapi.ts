import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { SCOPES } from '../apps/catalog';
import { ERROR_CODES, ErrorModel, ROUTES, WEBSOCKET_SPEC, type ErrorCode, type RouteSpec } from './contract';
import { BIZENLY_INT_OPTIONAL_BODY } from './bizenly-int-contract'; // 0.9.0

type Json = Record<string, unknown>;

/** HTTP status of each error code (§2.7). */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  invalid_json: 400,
  unauthenticated: 401,
  invalid_token: 401,
  insufficient_scope: 403,
  tenant_disabled: 403,
  tenant_not_mapped: 403,
  outbound_not_allowed: 403,
  destination_not_allowed: 403,
  destination_opted_out: 403,
  not_found: 404,
  voice_account_not_ready: 409,
  voice_account_disabled: 409,
  call_state_changed: 409,
  endpoint_offline: 409,
  outbound_blocked: 409,
  extension_range_missing: 409,
  extension_range_exhausted: 409,
  idempotency_in_progress: 409,
  in_use: 409,
  conflict: 409,
  payload_too_large: 413,
  validation_failed: 422,
  idempotency_key_reused: 422,
  mode_not_supported: 422,
  rate_limited: 429,
  call_rate_limited: 429,
  concurrency_limit: 429,
  quota_exceeded: 429,
  runtime_unavailable: 503,
  already_answered: 409,
  ring_not_active: 409,
  device_revoked: 409,
  not_eligible: 403,
  webrtc_unavailable: 503,
  graph_invalid: 422,
  draft_conflict: 409,
  flow_not_published: 409,
  prompt_missing: 422,
  target_not_allowed: 422,
  ai_disabled: 409,
  ai_budget_exceeded: 429,
  ai_capacity: 429,
  mode_conflict: 409,
  capability_not_supported: 422,
  provider_key_missing: 409,
  provider_not_allowed: 403,
  compliance_ack_required: 409,
  transcript_not_available: 409,
  media_unavailable: 503,
  disclosure_not_approved: 409,
  fraud_blocked: 403,
  spend_cap_reached: 403,
  // Phase 11
  binding_required: 403,
  binding_mismatch: 403,
  binding_not_allowed: 403,
  workstation_not_mapped: 404,
  agency_not_mapped: 403,
  storefront_not_mapped: 404,
  provisioning_not_allowed: 403,
  qr_session_not_supported: 409,
  app_not_eligible: 422,
  meta_not_ready: 409,
  meta_api_error: 502,
  whatsapp_permission_required: 403,
  permission_request_limited: 429,
  business_initiated_unavailable: 422,
  opted_out: 403,
  // 0.9.0 Bizenly deep integration (design D13)
  version_conflict: 409,
  field_not_writable: 422,
  workstation_decommissioned: 409,
  workstation_not_active: 409,
  did_not_available: 409,
  did_not_eligible: 409,
  did_busy: 409,
  did_not_assigned: 409,
  reservation_expired: 409,
  entitlement_exceeded: 403,
  self_service_disabled: 403,
  capacity_exceeded: 409,
  cursor_expired: 410,
  ip_not_allowed: 403,
  webhook_host_not_allowed: 422,
  operation_not_found: 404,
  integration_version_unsupported: 400,
  // 0.9.0 common call control and recordings
  recording_disabled: 409,
  recording_unreadable: 409,
  consent_prompt_missing: 409,
  insufficient_storage: 507,
};

export function apiVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Collected `$defs` (the named models) end up in components.schemas. */
class SchemaSink {
  readonly defs: Record<string, Json> = {};

  convert(schema: z.ZodType, io: 'input' | 'output'): Json {
    const out = z.toJSONSchema(schema, { target: 'draft-2020-12', io, unrepresentable: 'any' }) as Json;
    const defs = (out.$defs as Record<string, Json> | undefined) ?? {};
    for (const [k, v] of Object.entries(defs)) this.defs[k] = this.clean(v) as Json;
    delete out.$defs;
    delete out.$schema;
    return this.clean(out) as Json;
  }

  /** Rewrites refs to components and drops the very long generated UUID pattern (the `format` stays). */
  private clean(node: unknown): unknown {
    if (Array.isArray(node)) return node.map((n) => this.clean(n));
    if (node && typeof node === 'object') {
      const o: Json = {};
      for (const [k, v] of Object.entries(node as Json)) {
        if (k === '$ref' && typeof v === 'string') o[k] = v.replace('#/$defs/', '#/components/schemas/');
        else if (k === 'pattern' && (node as Json).format === 'uuid') continue;
        else o[k] = this.clean(v);
      }
      return o;
    }
    return node;
  }
}

function parameters(sink: SchemaSink, spec: RouteSpec): Json[] {
  const out: Json[] = [];
  for (const [where, schema] of [['path', spec.params], ['query', spec.query]] as const) {
    if (!schema) continue;
    const js = sink.convert(schema, 'input');
    const props = (js.properties as Record<string, Json> | undefined) ?? {};
    const required = new Set((js.required as string[] | undefined) ?? []);
    for (const [name, s] of Object.entries(props)) out.push({ name, in: where, required: where === 'path' || required.has(name), schema: s });
  }
  if (spec.idempotent) {
    out.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      description: 'Repeating a request with the same key and body returns the stored result instead of acting twice. 8-128 characters of letters, digits, - and _. Kept 24 hours. Secrets are never stored: a replayed response shows `sip.password` as null.',
      schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' },
    });
  }
  return out;
}

/** POST actions whose body is an empty object (or only optional fields): the client may send nothing. */
const OPTIONAL_BODY = new Set([...BIZENLY_INT_OPTIONAL_BODY, 'rotateVoiceAccount', 'disableVoiceAccount', 'enableVoiceAccount', 'hangupCall', 'completeAttendedTransfer', 'cancelAttendedTransfer', 'removeCallParticipant', 'startCallRecording', 'pauseCallRecording', 'resumeCallRecording', 'stopCallRecording', 'createRecordingAccess']);

let cached: Json | null = null;

/** The OpenAPI 3.1 document, built from the route registry and the zod schemas the controllers parse with. */
export function buildOpenApi(): Json {
  if (cached) return cached;
  const sink = new SchemaSink();
  sink.convert(ErrorModel, 'output'); // registers the ErrorEnvelope model in components
  const paths: Record<string, Record<string, Json>> = {};

  for (const spec of ROUTES) {
    const path = `/v1/${spec.path.replace(/:([A-Za-z]+)/g, '{$1}')}`;
    const params = parameters(sink, spec);
    const responses: Record<string, Json> = {
      [String(spec.response.status)]: {
        description: 'Success',
        headers: spec.scope || spec.operationId === 'me' ? { 'RateLimit-Limit': { schema: { type: 'integer' } }, 'RateLimit-Remaining': { schema: { type: 'integer' } }, 'RateLimit-Reset': { schema: { type: 'integer' }, description: 'Seconds until the bucket is full again' } } : undefined,
        content: { 'application/json': { schema: sink.convert(spec.response.schema, 'output') } },
      },
    };
    const byStatus = new Map<number, ErrorCode[]>();
    for (const code of spec.errors) byStatus.set(ERROR_STATUS[code], [...(byStatus.get(ERROR_STATUS[code]) ?? []), code]);
    if (spec.body) byStatus.set(422, [...new Set([...(byStatus.get(422) ?? []), 'validation_failed' as ErrorCode])]);
    for (const [status, codes] of [...byStatus.entries()].sort((a, b) => a[0] - b[0])) {
      responses[String(status)] = {
        description: `Error codes: ${codes.join(', ')}`,
        ...(status === 429 || (status === 409 && codes.includes('idempotency_in_progress')) ? { headers: { 'Retry-After': { schema: { type: 'integer' } } } } : {}),
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
      };
    }
    const op: Json = {
      operationId: spec.operationId,
      summary: spec.summary,
      ...(spec.description ? { description: spec.description } : {}),
      tags: [spec.tag],
      security: spec.scope ? [{ oauth2: [spec.scope] }] : [],
      ...(params.length ? { parameters: params } : {}),
      ...(spec.method !== 'get' && spec.body
        ? { requestBody: { required: !OPTIONAL_BODY.has(spec.operationId), content: { 'application/json': { schema: sink.convert(spec.body, 'input') } } } }
        : {}),
      responses,
      'x-idempotent': spec.idempotent,
      ...(spec.scope ? { 'x-required-scope': spec.scope } : {}),
    };
    (paths[path] ??= {})[spec.method] = op;
  }

  const doc: Json = {
    openapi: '3.1.0',
    info: {
      title: 'BetaZen SIP Controller application API',
      version: apiVersion(),
      description:
        'Server-side API for applications (Bizenly, WAapi and others). Authenticate with OAuth 2.0 client credentials; every route needs the scope shown. Never ship the client secret in a browser or mobile app.',
    },
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: { oauth2: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: '/v1/auth/token', scopes: { ...SCOPES } } } } },
      schemas: { ...sink.defs, ErrorCode: { type: 'string', enum: [...ERROR_CODES] } },
    },
    tags: [...new Set(ROUTES.map((r) => r.tag))].map((name) => ({ name })),
    'x-websocket': WEBSOCKET_SPEC,
  };
  cached = doc;
  return doc;
}
