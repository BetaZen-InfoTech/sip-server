import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError, type ApplicationDoc } from '../apps/application.service';
import { BindingError } from '../apps/binding';
import { ProfileError, SaveProfileInput } from '../apps/profiles.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ref = z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,128}$/, 'letters, digits and _ . : - only');
const BindingTestInput = z
  .object({
    workstationId: ref.optional(),
    agencyId: ref.optional(),
    tenantId: z.string().uuid().optional(),
    storefrontHost: z.string().trim().toLowerCase().max(253).optional(),
    voiceAccountId: z.string().uuid().optional(),
  })
  .strict();

/**
 * Phase 11 (ADR-56): behaviour profile of Bizenly and WAapi applications, the workstation directory and a
 * dry run of token binding. The identity mapping itself stays on PATCH /applications/:id.
 */
@Controller('applications')
@UseGuards(OwnerSessionGuard)
export class AppProfilesController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private async app(raw: string): Promise<ApplicationDoc> {
    if (!UUID.test(raw)) throw new ApiError(404, 'not_found', 'application not found');
    try {
      return await this.ctx.apps.get(raw);
    } catch (err) {
      if (err instanceof AppError) throw new ApiError(404, 'not_found', err.message);
      throw err;
    }
  }

  private async view(app: ApplicationDoc) {
    if (app.kind === 'bizenly') return { kind: app.kind, bizenly: await this.ctx.profiles.bizenly(app._id), waapi: null };
    if (app.kind === 'waapi') {
      const s = await this.ctx.profiles.waapiState(app);
      const saved = await this.ctx.profiles.get(app);
      return {
        kind: app.kind,
        bizenly: null,
        waapi: { connectionType: s.connectionType, whatsappCalling: s.whatsappCalling, metaConnectionId: s.metaConnectionId, notice: s.notice, notes: saved?.kind === 'waapi' ? saved.waapi.notes : null },
      };
    }
    return { kind: app.kind, bizenly: null, waapi: null };
  }

  @Get(':id/profile')
  async get(@Param('id') id: string) {
    return this.view(await this.app(id));
  }

  @Put(':id/profile')
  async put(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    const input = parseBody(SaveProfileInput, body);
    if (app.kind === 'bizenly' && input.bizenly) {
      // Loosening isolation (binding off, tenant provisioning on, per-workstation cap raised or removed): fresh MFA.
      const current = (await this.ctx.profiles.exists(app._id)) ? await this.ctx.profiles.bizenly(app._id) : await this.ctx.profiles.ensureDefaults(app);
      const next = input.bizenly;
      const capLoosened = next.maxVoiceAccountsPerWorkstation !== undefined && current.maxVoiceAccountsPerWorkstation !== null && (next.maxVoiceAccountsPerWorkstation === null || next.maxVoiceAccountsPerWorkstation > current.maxVoiceAccountsPerWorkstation);
      const loosened =
        (next.requireBinding === 'none' && current.requireBinding === 'workstation') || (next.allowTenantProvisioning === true && !current.allowTenantProvisioning) || capLoosened;
      if (loosened && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) {
        throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
      }
    }
    try {
      await this.ctx.profiles.save(app, input, { id: req.ownerSession!.ownerId }, metaOf(req));
    } catch (err) {
      if (err instanceof ProfileError) throw new ApiError(err.status, err.code, err.message);
      throw err;
    }
    return this.view(app);
  }

  @Get(':id/bizenly/workstations')
  async workstations(@Param('id') id: string) {
    const app = await this.app(id);
    if (app.kind !== 'bizenly') throw new ApiError(422, 'app_not_eligible', 'only Bizenly applications have workstations');
    return { items: await this.ctx.profiles.workstations(app) };
  }

  /** Dry run: what a token with these parameters would be bound to. Issues nothing and stores nothing. */
  @Post(':id/bizenly/binding-test')
  @HttpCode(200)
  async bindingTest(@Param('id') id: string, @Body() body: unknown) {
    const app = await this.app(id);
    if (app.kind !== 'bizenly') throw new ApiError(422, 'app_not_eligible', 'only Bizenly applications have token binding');
    const input = parseBody(BindingTestInput, body ?? {});
    try {
      const binding = await this.ctx.binding.resolveForToken(app, input);
      if (!binding) return { ok: true, binding: null, error: null, tenantIds: [] as string[] };
      const scope = await this.ctx.binding.scopeOf(app, binding);
      return { ok: true, binding, error: null, tenantIds: (scope.tenantIds ?? []).slice(0, 1000) };
    } catch (err) {
      if (err instanceof BindingError) return { ok: false, binding: null, error: { code: err.code, message: err.message }, tenantIds: [] as string[] };
      throw err;
    }
  }
}
