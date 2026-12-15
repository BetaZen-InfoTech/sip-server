import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { signWebhook } from '../../src/apps/webhook.service';
import { ROUTE_ID, REQUIRED_SCOPE } from '../../src/public-api/guard';
import { ROUTES, WEBSOCKET_SPEC } from '../../src/public-api/contract';
import { PublicController } from '../../src/public-api/public-app';
import { V1Controller } from '../../src/public-api/v1.controller';
import { RtcPublicController } from '../../src/public-api/rtc.controller';
import { RtcTicketPublicController } from '../../src/public-api/rtc-ticket.controller'; // Phase 13
import { RingPublicController } from '../../src/public-api/ring.controller';
import { V1AiController } from '../../src/public-api/v1-ai.controller'; // Phase 10
import { V1IvrController } from '../../src/public-api/v1-ivr.controller'; // Phase 10
import { V1BillingController } from '../../src/public-api/v1-billing.controller';
import { V1ComplianceController } from '../../src/public-api/v1-compliance.controller';
import { V1MetaController } from '../../src/public-api/v1-meta.controller'; // Phase 11 (A)
import { V1BizenlyController } from '../../src/public-api/v1-bizenly.controller'; // Phase 11 (B)
import { V1CallControlController, V1RecordingAudioController } from '../../src/public-api/v1-call-control.controller'; // 0.9.0
import { V1BzIntCoreController } from '../../src/public-api/v1-bzint-core.controller'; // 0.9.0 Bizenly integration
import { V1BzIntDidsController } from '../../src/public-api/v1-bzint-dids.controller'; // 0.9.0 Bizenly integration
import { V1BzIntResourcesController } from '../../src/public-api/v1-bzint-resources.controller'; // 0.9.0 Bizenly integration
import { buildOpenApi } from '../../src/public-api/openapi';
import { generateDart, generateTypeScript } from '../../src/public-api/sdk-codegen';

type Json = Record<string, any>;
const METHODS: Record<number, string> = { [RequestMethod.GET]: 'get', [RequestMethod.POST]: 'post', [RequestMethod.PATCH]: 'patch', [RequestMethod.PUT]: 'put', [RequestMethod.DELETE]: 'delete' };

/** Every handler of the two public controllers with its path (below /v1), method and registry id. */
function handlers() {
  const out: { id: string | undefined; method: string; path: string; scope: unknown }[] = [];
  for (const [ctrl, prefix] of [[PublicController, ''], [V1Controller, ''], [RtcPublicController, ''], [RtcTicketPublicController, ''], [RingPublicController, ''], [V1IvrController, ''], [V1AiController, ''], [V1BillingController, ''], [V1ComplianceController, ''], [V1MetaController, ''], [V1BizenlyController, ''], [V1CallControlController, ''], [V1RecordingAudioController, ''], [V1BzIntCoreController, ''], [V1BzIntDidsController, ''], [V1BzIntResourcesController, '']] as const) {
    const proto = ctrl.prototype as unknown as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      // Phase 10: read the descriptor, never invoke accessors (controllers have private getters over `ctx`).
      const fn = Object.getOwnPropertyDescriptor(proto, name)?.value as unknown;
      if (typeof fn !== 'function' || name === 'constructor') continue;
      const path = Reflect.getMetadata(PATH_METADATA, fn as object);
      const method = Reflect.getMetadata(METHOD_METADATA, fn as object);
      if (path === undefined || method === undefined) continue;
      out.push({ id: Reflect.getMetadata(ROUTE_ID, fn as object), method: METHODS[method]!, path: `${prefix}${path}`.replace(/^\/+/, ''), scope: Reflect.getMetadata(REQUIRED_SCOPE, fn as object) });
    }
  }
  return out;
}

describe('OpenAPI document and route registry', () => {
  const doc = buildOpenApi() as Json;

  it('every registry route is implemented by a handler with the same method, path and scope', () => {
    const hs = handlers();
    for (const r of ROUTES) {
      const h = hs.find((x) => x.id === r.operationId);
      expect(h).toBeDefined();
      expect(h!.method).toBe(r.method);
      expect(h!.path).toBe(r.path);
      expect(h!.scope ?? null).toBe(r.scope);
    }
  });

  it('every public handler is in the registry, so nothing is undocumented or unscoped', () => {
    const ids = new Set(ROUTES.map((r) => r.operationId));
    for (const h of handlers()) {
      // The OAuth token endpoint is documented but has no scope; anything else must carry a registry id.
      expect(h.id).toBeDefined();
      expect(ids.has(h.id!)).toBe(true);
    }
  });

  it('documents each route once with the required scope and idempotency flag', () => {
    for (const r of ROUTES) {
      const op = doc.paths[`/v1/${r.path.replace(/:(\w+)/g, '{$1}')}`]?.[r.method];
      expect(op?.operationId).toBe(r.operationId);
      expect(op['x-required-scope'] ?? null).toBe(r.scope);
      expect(Boolean(op['x-idempotent'])).toBe(r.idempotent);
    }
    expect(doc.openapi).toMatch(/^3\.1/);
    expect(doc.components.securitySchemes.oauth2).toBeDefined();
    expect(doc['x-websocket']).toBeDefined();
    expect(WEBSOCKET_SPEC).toBeDefined();
  });

  it('exposes no infrastructure: no trunk, apply, config, job or admin path', () => {
    for (const p of Object.keys(doc.paths)) {
      expect(p.startsWith('/v1/')).toBe(true);
      // Phase 11: the two tenant/WhatsApp provisioning routes are application-scoped, not infrastructure.
      expect(p.replace(/integrations\/meta\/provision|bizenly\/workstations\/\{workstationId\}\/provision|integrations\/bizenly\/whatsapp-sip\/provision/, '')).not.toMatch(/trunk|apply|config|jobs|admin|provision|secret/i);
    }
  });

  it('the committed SDK model files match the generator output', () => {
    const root = join(__dirname, '..', '..', '..', '..');
    const norm = (s: string) => s.replace(/\r\n/g, '\n');
    expect(norm(readFileSync(join(root, 'sdk/typescript/src/types.gen.ts'), 'utf8'))).toBe(norm(generateTypeScript(doc)));
    expect(norm(readFileSync(join(root, 'sdk/dart/lib/src/models.g.dart'), 'utf8'))).toBe(norm(generateDart(doc)));
  });

  it('the SDK webhook test vectors are what the server signs (TypeScript and Dart copies)', () => {
    const root = join(__dirname, '..', '..', '..', '..');
    const ts = JSON.parse(readFileSync(join(root, 'sdk/typescript/test/vectors.json'), 'utf8')) as { secret: string; timestamp: number; body: string; signature: string }[];
    const dart = JSON.parse(readFileSync(join(root, 'sdk/dart/test/vectors.json'), 'utf8'));
    expect(dart).toEqual(ts);
    expect(ts.length).toBeGreaterThan(0);
    for (const v of ts) expect(signWebhook(v.secret, v.timestamp, v.body)).toBe(v.signature);
  });
});
