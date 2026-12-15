import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError, TOKEN_TTL_SECONDS, type ApplicationDoc, type CredentialDoc } from '../apps/application.service';
import { APP_KINDS, DEFAULT_SCOPES, SCOPES, SCOPE_NAMES, WEBHOOK_EVENTS } from '../apps/catalog';
import { WebhookError, type DeliveryDoc, type WebhookEndpointDoc } from '../apps/webhook.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const name = z.string().trim().min(2).max(80);
const scopes = z.array(z.enum(SCOPE_NAMES)).max(SCOPE_NAMES.length);
const notes = z.string().trim().max(1000);
const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length);
const url = z.string().trim().max(2048);

const CreateApp = z.object({ name, kind: z.enum(APP_KINDS), mapping: z.unknown(), scopes: scopes.optional(), notes: notes.optional() }).strict();
const UpdateApp = z.object({ name: name.optional(), mapping: z.unknown().optional(), scopes: scopes.optional(), notes: notes.nullable().optional() }).strict();
const SetStatus = z.object({ status: z.enum(['active', 'disabled']) }).strict();
const CreateCredential = z.object({ label: z.string().trim().max(80).optional() }).strict();
const CreateWebhook = z.object({ url, events, description: z.string().trim().max(200).optional() }).strict();
const RotateSecret = z.object({ overlapHours: z.number().int().min(0).max(168).optional() }).strict();
const UpdateWebhook = z.object({ url: url.optional(), events: events.optional(), enabled: z.boolean().optional(), description: z.string().trim().max(200).optional() }).strict();

function id(v: string, what: string): string {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
}

function mapErrors(err: unknown): never {
  if (err instanceof AppError) {
    const status = { not_found: 404, name_taken: 409, invalid_state: 409, invalid_client: 401, app_disabled: 403, invalid_token: 401, invalid_scope: 400, ip_not_allowed: 403 }[err.code];
    throw new ApiError(status, err.code, err.message);
  }
  if (err instanceof WebhookError) {
    throw new ApiError({ not_found: 404, unsafe_url: 422, limit: 409 }[err.code], err.code, err.message);
  }
  throw err;
}

export function appView(a: ApplicationDoc) {
  return {
    id: a._id,
    name: a.name,
    kind: a.kind,
    status: a.status,
    scopes: a.scopes,
    mapping: a.mapping,
    notes: a.notes ?? null,
    createdAt: a.created_at.toISOString(),
    updatedAt: a.updated_at.toISOString(),
    lastTokenAt: a.last_token_at ? a.last_token_at.toISOString() : null,
    // D13
    allowedCidrs: a.allowed_cidrs ?? [],
    tokenTtlSeconds: a.token_ttl_seconds ?? TOKEN_TTL_SECONDS,
  };
}

function credView(c: Omit<CredentialDoc, 'secret_hash'>) {
  return {
    id: c._id,
    clientId: c.client_id,
    label: c.label ?? null,
    createdAt: c.created_at.toISOString(),
    revokedAt: c.revoked_at ? c.revoked_at.toISOString() : null,
    revokesAt: !c.revoked_at && c.revoke_at ? c.revoke_at.toISOString() : null, // D13: scheduled revocation after a rotation
    lastUsedAt: c.last_used_at ? c.last_used_at.toISOString() : null,
  };
}

function hookView(e: WebhookEndpointDoc) {
  return {
    id: e._id,
    url: e.url,
    events: e.events,
    enabled: e.enabled,
    description: e.description ?? null,
    createdAt: e.created_at.toISOString(),
    lastDeliveryAt: e.last_delivery_at ? e.last_delivery_at.toISOString() : null,
    lastStatus: e.last_status ?? null,
    previousSecretValidUntil: e.previous_secret_expires_at && e.previous_secret_expires_at.getTime() > Date.now() ? e.previous_secret_expires_at.toISOString() : null,
    consecutiveFailures: e.consecutive_failures ?? 0,
  };
}

function deliveryView(d: DeliveryDoc) {
  return {
    id: d._id,
    event: d.event,
    eventId: d.event_id,
    status: d.status,
    httpStatus: d.http_status,
    error: d.error,
    durationMs: d.duration_ms,
    responseSnippet: d.response_snippet,
    createdAt: d.created_at.toISOString(),
    attempt: d.attempt ?? null,
    dispatchId: d.dispatch_id ?? null,
    signedWith: d.signed_with ?? 'current',
  };
}

/** Applications, their credentials and webhooks (blueprint §16, §20). Secrets are shown once. */
@Controller('applications')
@UseGuards(OwnerSessionGuard)
export class ApplicationsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('catalog')
  catalog() {
    return {
      kinds: APP_KINDS.map((k) => ({ kind: k, defaultScopes: DEFAULT_SCOPES[k] })),
      scopes: Object.entries(SCOPES).map(([scope, description]) => ({ scope, description })),
      events: WEBHOOK_EVENTS,
    };
  }

  @Get()
  async list() {
    const apps = await this.ctx.apps.list();
    return { applications: apps.map(appView) };
  }

  @Post()
  async create(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(CreateApp, body);
    const a = await this.ctx.apps.create(input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return appView(a);
  }

  @Get(':id')
  async get(@Param('id') appId: string) {
    const a = await this.ctx.apps.get(id(appId, 'application')).catch(mapErrors);
    const [creds, hooks] = await Promise.all([this.ctx.apps.credentials(a._id), this.ctx.webhooks.list(a._id)]);
    return { ...appView(a), credentials: creds.map(credView), webhooks: hooks.map(hookView) };
  }

  @Patch(':id')
  async update(@Param('id') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(UpdateApp, body);
    // Scopes and tenant mapping decide what the application's tokens can reach.
    if ((input.scopes !== undefined || input.mapping !== undefined) && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) {
      throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    return appView(await this.ctx.apps.update(id(appId, 'application'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors));
  }

  @Post(':id/status')
  @HttpCode(200)
  async status(@Param('id') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { status } = parseBody(SetStatus, body);
    // Activating is the owner's approval step; disabling stays free as a protective action.
    if (status === 'active' && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) {
      throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    return appView(await this.ctx.apps.setStatus(id(appId, 'application'), status, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors));
  }

  @Delete(':id')
  @RequireStepUp()
  async remove(@Param('id') appId: string, @Req() req: AppRequest) {
    await this.ctx.apps.get(id(appId, 'application')).catch(mapErrors);
    // Voice accounts and DID allocations must be released first (409 in_use).
    await this.ctx.tenancy.assertAppRemovable(appId);
    await this.ctx.apps
      .remove(appId, req.ownerSession!.ownerId, metaOf(req), async (tx) => {
        await this.ctx.webhooks.removeAllForApp(appId, tx);
        await this.ctx.tenancy.removeAllForApp(appId, tx);
      })
      .catch(mapErrors);
    return { ok: true };
  }

  /** Issuing a credential hands out API access: critical, requires step-up. */
  @Post(':id/credentials')
  @RequireStepUp()
  async createCredential(@Param('id') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { label } = parseBody(CreateCredential, body);
    const c = await this.ctx.apps.createCredential(id(appId, 'application'), label, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return { id: c.id, clientId: c.clientId, clientSecret: c.clientSecret, createdAt: c.createdAt.toISOString(), notice: 'Copy the client secret now. It is not stored and cannot be shown again.' };
  }

  /** Revoking is protective: no step-up. */
  @Post(':id/credentials/:cid/revoke')
  @HttpCode(200)
  async revokeCredential(@Param('id') appId: string, @Param('cid') cid: string, @Req() req: AppRequest) {
    await this.ctx.apps.revokeCredential(id(appId, 'application'), id(cid, 'credential'), req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return { ok: true };
  }

  @Post(':id/webhooks')
  @RequireStepUp()
  async createWebhook(@Param('id') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(CreateWebhook, body);
    const r = await this.ctx.webhooks.create(id(appId, 'application'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return { ...hookView(r.endpoint), signingSecret: r.signingSecret, notice: 'Copy the signing secret now. It cannot be shown again.' };
  }

  @Patch(':id/webhooks/:wid')
  async updateWebhook(@Param('id') appId: string, @Param('wid') wid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(UpdateWebhook, body);
    if (input.url !== undefined) {
      // Pointing deliveries elsewhere is as sensitive as creating the endpoint.
      if (!this.ctx.auth.isStepUpFresh(req.ownerSession!)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    return hookView(await this.ctx.webhooks.update(id(appId, 'application'), id(wid, 'webhook'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors));
  }

  @Post(':id/webhooks/:wid/rotate-secret')
  @HttpCode(200)
  @RequireStepUp()
  async rotateWebhook(@Param('id') appId: string, @Param('wid') wid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(RotateSecret, body);
    const r = await this.ctx.webhooks.rotateSecret(id(appId, 'application'), id(wid, 'webhook'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return {
      signingSecret: r.signingSecret,
      previousValidUntil: r.previousValidUntil ? r.previousValidUntil.toISOString() : null,
      notice: r.previousValidUntil
        ? 'Copy the new signing secret now. X-BetaZen-Signature uses it from now on; until the time shown the old secret is also sent as X-BetaZen-Signature-Previous. Update the receiver, then end the overlap.'
        : 'Copy the new signing secret now. The old secret stops working immediately. Update the receiver.',
    };
  }

  /** Ends a rotation overlap early. Protective, so no step-up. */
  @Post(':id/webhooks/:wid/end-overlap')
  @HttpCode(200)
  async endOverlap(@Param('id') appId: string, @Param('wid') wid: string, @Req() req: AppRequest) {
    await this.ctx.webhooks.endOverlap(id(appId, 'application'), id(wid, 'webhook'), req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return { ok: true };
  }

  @Delete(':id/webhooks/:wid')
  async removeWebhook(@Param('id') appId: string, @Param('wid') wid: string, @Req() req: AppRequest) {
    await this.ctx.webhooks.remove(id(appId, 'application'), id(wid, 'webhook'), req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return { ok: true };
  }

  @Post(':id/webhooks/:wid/test')
  @HttpCode(200)
  async testWebhook(@Param('id') appId: string, @Param('wid') wid: string, @Req() req: AppRequest) {
    const d = await this.ctx.webhooks.sendTest(id(appId, 'application'), id(wid, 'webhook'), req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return deliveryView(d);
  }

  @Get(':id/webhooks/:wid/deliveries')
  async deliveries(@Param('id') appId: string, @Param('wid') wid: string) {
    const rows = await this.ctx.webhooks.deliveriesOf(id(appId, 'application'), id(wid, 'webhook')).catch(mapErrors);
    return { deliveries: rows.map(deliveryView) };
  }
}
