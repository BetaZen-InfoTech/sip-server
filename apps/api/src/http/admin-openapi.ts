import { Controller, Get, Inject, RequestMethod, UseGuards } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { z } from 'zod';
import { EventsQuery, JobsQuery, RunsQuery, TlsActivateBody } from '../jobs/job-contract';
import { AttendedTransferInput, ParkInput, RetrieveInput } from '../telephony/call-model';
import { APP_VERSION } from './admin.controller';
import { OwnerSessionGuard, REQUIRE_STEP_UP } from './owner-session.guard';
import { IDEMPOTENT_ROUTES } from './admin-idempotency';

type Json = Record<string, unknown>;

/**
 * The owner-only OpenAPI 3.1 document of the admin API (`GET /admin/v1/openapi.json`, API-02).
 * The route list is read from the live controllers' decorators, so a new route appears here by
 * itself (with its guard and step-up requirement); request schemas are generated from the zod
 * schemas registered below (`registerAdminSchema`). A route without a registered schema is listed
 * without a body description and marked `x-schema: "not-registered"` instead of an invented one.
 */

interface SchemaRegistration {
  body?: z.ZodType;
  query?: z.ZodType;
  summary?: string;
}

const REGISTRY = new Map<string, SchemaRegistration>();
const key = (method: string, path: string) => `${method.toUpperCase()} ${path}`;

/** Registers the zod schemas a route parses with (path below /admin/v1, `:param` style). */
export function registerAdminSchema(method: string, path: string, reg: SchemaRegistration): void {
  REGISTRY.set(key(method, path), reg);
}

registerAdminSchema('GET', '/jobs', { query: JobsQuery, summary: 'List privileged jobs (filters and cursor pagination)' });
registerAdminSchema('GET', '/jobs/:id', { summary: 'One job with its redacted output' });
registerAdminSchema('GET', '/jobs/:id/events', { query: EventsQuery, summary: 'Server-sent event stream of a job (line, status, end)' });
registerAdminSchema('GET', '/jobs/:id/audit', { summary: 'Audit entries of one job' });
registerAdminSchema('GET', '/operations/runs', { query: RunsQuery, summary: 'Combined read-only view of detached runs' });
registerAdminSchema('GET', '/operations/catalog', { summary: 'Every operation of the agent registry with its label' });
registerAdminSchema('GET', '/operations/manual-commands', { summary: 'Copyable manual commands (never executed)' });
registerAdminSchema('POST', '/tls/activate', { body: TlsActivateBody, summary: 'Issue a certificate and serve the hostnames' });
registerAdminSchema('POST', '/tls/deactivate', { summary: 'Remove the hostname sites' });
registerAdminSchema('POST', '/tls/inspect', { summary: 'Read the certificate inventory' });
registerAdminSchema('GET', '/calls/parked', { summary: 'Calls waiting on hold music for someone to retrieve them (CALL-03)' });
registerAdminSchema('POST', '/calls/:id/transfer/attended', { body: AttendedTransferInput, summary: 'Start an attended transfer: the other party goes on hold and the agent talks to the target (CALL-03)' });
registerAdminSchema('POST', '/calls/:id/transfer/complete', { summary: 'Connect the held party to the target and drop the agent (CALL-03)' });
registerAdminSchema('POST', '/calls/:id/transfer/cancel', { summary: 'Cancel an attended transfer: the agent gets the held party back (CALL-03)' });
registerAdminSchema('POST', '/calls/:id/park', { body: ParkInput, summary: 'Park the call: the other party waits on hold music, the parking phone is rung back when the time is up (CALL-03)' });
registerAdminSchema('POST', '/calls/:id/retrieve', { body: RetrieveInput, summary: 'Ring an internal endpoint to take a parked call (CALL-03)' });

const METHODS: Record<number, string> = {
  [RequestMethod.GET]: 'get',
  [RequestMethod.POST]: 'post',
  [RequestMethod.PUT]: 'put',
  [RequestMethod.DELETE]: 'delete',
  [RequestMethod.PATCH]: 'patch',
};

function clean(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(clean);
  if (node && typeof node === 'object') {
    const o: Json = {};
    for (const [k, v] of Object.entries(node as Json)) {
      if (k === '$schema') continue;
      if (k === 'pattern' && (node as Json).format === 'uuid') continue;
      o[k] = clean(v);
    }
    return o;
  }
  return node;
}

const toSchema = (s: z.ZodType, io: 'input' | 'output' = 'input'): Json => clean(z.toJSONSchema(s, { target: 'draft-2020-12', io, unrepresentable: 'any' })) as Json;

function joinPath(...parts: (string | undefined)[]): string {
  const p = parts
    .filter((x): x is string => !!x)
    .join('/')
    .split('/')
    .filter(Boolean)
    .join('/');
  return `/${p}`;
}

function queryParameters(schema: z.ZodType): Json[] {
  const js = toSchema(schema);
  const props = (js.properties ?? {}) as Record<string, Json>;
  const required = new Set((js.required as string[] | undefined) ?? []);
  return Object.entries(props).map(([name, s]) => ({ name, in: 'query', required: required.has(name), schema: s }));
}

export function buildAdminOpenApi(modules: ModulesContainer): Json {
  const paths: Record<string, Record<string, Json>> = {};
  for (const mod of modules.values()) {
    for (const wrapper of mod.controllers.values()) {
      const cls = wrapper.metatype as (new (...a: never[]) => unknown) | null;
      if (!cls) continue;
      const base = Reflect.getMetadata('path', cls) as string | string[] | undefined;
      const proto = cls.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        // Read the descriptor: a getter on a controller (e.g. a shortcut to a service) must not run on the prototype.
        const handler = Object.getOwnPropertyDescriptor(proto, name)?.value as unknown;
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const method = Reflect.getMetadata('method', handler) as number | undefined;
        if (method === undefined || METHODS[method] === undefined) continue;
        const sub = Reflect.getMetadata('path', handler) as string | string[] | undefined;
        const route = joinPath(Array.isArray(base) ? base[0] : base, Array.isArray(sub) ? sub[0] : sub);
        const verb = METHODS[method]!;
        const reg = REGISTRY.get(key(verb, route));
        const guarded = (Reflect.getMetadata('__guards__', handler) as unknown[] | undefined) ?? (Reflect.getMetadata('__guards__', cls) as unknown[] | undefined) ?? [];
        const isPublic = guarded.length === 0;
        const stepUp = Boolean(Reflect.getMetadata(REQUIRE_STEP_UP, handler));
        const status = (Reflect.getMetadata('__httpCode__', handler) as number | undefined) ?? (verb === 'post' ? 201 : 200);
        const idem = IDEMPOTENT_ROUTES.some((r) => r.method.toLowerCase() === verb && r.path.test(route));
        const params: Json[] = [...route.matchAll(/:([A-Za-z]+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
        if (reg?.query) params.push(...queryParameters(reg.query));
        if (idem) params.push({ name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' }, description: 'Repeats of the same key and request return the first response (24 h).' });
        if (/^\/config\/sets\/:[A-Za-z]+\/apply$/.test(route)) params.push({ name: 'If-Match', in: 'header', required: false, schema: { type: 'string' }, description: 'ETag from GET /config/sets/{id}; 412 when the configuration changed since.' });
        const op: Json = {
          operationId: `${cls.name}.${name}`,
          tags: [cls.name.replace(/Controller$/, '')],
          ...(reg?.summary ? { summary: reg.summary } : {}),
          ...(isPublic ? { security: [] } : { security: [{ sessionCookie: [] }] }),
          ...(params.length ? { parameters: params } : {}),
          ...(verb !== 'get' && reg?.body ? { requestBody: { required: true, content: { 'application/json': { schema: toSchema(reg.body) } } } } : {}),
          responses: {
            [String(status)]: { description: 'Success' },
            ...(isPublic ? {} : { 401: { description: 'No valid owner session', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } } } }),
            ...(verb !== 'get' ? { 422: { description: 'validation_failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } } } } : {}),
          },
          'x-step-up': stepUp,
          'x-idempotent': idem,
          ...(reg ? {} : { 'x-schema': 'not-registered' }),
        };
        (paths[route.replace(/:([A-Za-z]+)/g, '{$1}')] ??= {})[verb] = op;
      }
    }
  }
  const sorted = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    openapi: '3.1.0',
    info: {
      title: 'BetaZen SIP Controller admin API',
      version: APP_VERSION,
      description:
        'Owner-only API of the Super Admin Panel. Authenticated by the session cookie; mutations also need the X-CSRF-Token header; routes marked x-step-up need a recent second-factor confirmation. Not for applications: they use /v1.',
    },
    servers: [{ url: '/admin/v1' }],
    paths: sorted,
    components: {
      securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'bz_session' } },
      schemas: {
        ErrorEnvelope: {
          type: 'object',
          required: ['error', 'requestId'],
          properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } }, additionalProperties: true }, requestId: { type: 'string' } },
        },
      },
    },
  };
}

@Controller()
@UseGuards(OwnerSessionGuard)
export class AdminOpenApiController {
  constructor(@Inject(ModulesContainer) private readonly modules: ModulesContainer) {}

  @Get('openapi.json')
  doc() {
    return buildAdminOpenApi(this.modules);
  }
}
