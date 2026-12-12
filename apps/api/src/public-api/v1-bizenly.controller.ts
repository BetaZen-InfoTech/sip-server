import { Controller, Get, Inject, Param, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AppContext } from '../app-context';
import type { ApplicationDoc } from '../apps/application.service';
import { bizenlyStorefront, bizenlyWorkstations } from '../apps/bizenly';
import { tenantView, TenancyError } from '../apps/tenancy.service';
import { ApiError, metaOf } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { StorefrontQuery } from './bizenly-contract';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { guarded, parseWith } from './views';

const WS_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

function requireBizenly(app: ApplicationDoc): void {
  if (app.kind !== 'bizenly') throw new ApiError(422, 'app_not_eligible', 'this route exists for Bizenly applications only');
}

/**
 * Bizenly and WAapi routes (Phase 11, ADR-56, ADR-57). Everything is read from the owner-controlled
 * application mapping: a workstation, agency or storefront that is not mapped does not exist here.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1BizenlyController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('bizenly/workstations')
  @Route('listBizenlyWorkstations')
  async workstations(@Req() req: PublicRequest) {
    const app = req.application!.app;
    requireBizenly(app);
    const rows = await this.ctx.profiles.workstations(app);
    const allowed = req.bindingScope?.tenantIds ?? null;
    const items = rows
      .filter((r) => (allowed ? r.tenantId !== null && allowed.includes(r.tenantId) : true))
      .map((r) => ({ workstationId: r.workstationId, agencyId: r.agencyId, tenantId: r.tenantId, tenantStatus: r.tenantStatus, voiceAccounts: r.voiceAccounts, storefronts: r.storefronts }));
    return { items };
  }

  @Post('bizenly/workstations/:workstationId/provision')
  @Route('provisionBizenlyWorkstation')
  async provision(@Param('workstationId') workstationId: string, @Req() req: PublicRequest) {
    const app = req.application!.app;
    requireBizenly(app);
    if (!WS_RE.test(workstationId)) throw new ApiError(404, 'workstation_not_mapped', 'this workstation is not in the application mapping');
    const mapping = app.mapping as Record<string, unknown>;
    const agency = bizenlyWorkstations(mapping).get(workstationId);
    if (agency === undefined) throw new ApiError(404, 'workstation_not_mapped', 'this workstation is not in the application mapping');
    const binding = req.application!.binding;
    if (binding) {
      if (binding.voiceAccountId) throw new ApiError(403, 'binding_not_allowed', 'a token bound to a voice account cannot provision tenants');
      if ((binding.workstationId && binding.workstationId !== workstationId) || (binding.agencyId && binding.agencyId !== agency)) {
        throw new ApiError(403, 'binding_mismatch', 'the workstation is outside the agency or workstation of this token');
      }
    }
    if (!(await this.ctx.profiles.bizenly(app._id)).allowTenantProvisioning) {
      throw new ApiError(403, 'provisioning_not_allowed', 'the owner has not allowed this application to create tenants; ask the owner to enable it in the application profile');
    }
    const existing = await this.ctx.tenancy.tenantByRef(app, workstationId);
    if (existing) return { tenant: tenantView(existing, this.ctx.tenancy.tenantUsability(app, existing)), created: false };
    const actor = { type: 'application' as const, id: app._id };
    try {
      const tenant = await this.ctx.tenancy.createTenant(app, { name: `Workstation ${workstationId}`.slice(0, 80), externalRef: workstationId }, actor, metaOf(req));
      return { tenant, created: true };
    } catch (err) {
      if (err instanceof TenancyError && err.code === 'conflict') {
        // A concurrent request created it first.
        const won = await this.ctx.tenancy.tenantByRef(app, workstationId);
        if (won) return { tenant: tenantView(won, this.ctx.tenancy.tenantUsability(app, won)), created: false };
      }
      return guarded(() => Promise.reject(err));
    }
  }

  @Get('bizenly/storefronts/resolve')
  @Route('resolveBizenlyStorefront')
  async resolve(@Req() req: PublicRequest) {
    const app = req.application!.app;
    requireBizenly(app);
    const q = parseWith(StorefrontQuery, req.query);
    const sf = bizenlyStorefront(app.mapping as Record<string, unknown>, q.host);
    if (!sf) throw new ApiError(404, 'storefront_not_mapped', 'this storefront hostname is not in the application mapping');
    const binding = req.application!.binding;
    if (binding && ((binding.workstationId && binding.workstationId !== sf.workstationId) || (binding.agencyId && binding.agencyId !== sf.agencyId))) {
      throw new ApiError(403, 'binding_mismatch', 'the storefront belongs to another workstation or agency than this token');
    }
    const tenant = await this.ctx.tenancy.tenantByRef(app, sf.workstationId);
    return { host: q.host, agencyId: sf.agencyId, workstationId: sf.workstationId, tenantId: tenant?._id ?? null };
  }

  @Get('waapi/status')
  @Route('waapiStatus')
  async waapiStatus(@Req() req: PublicRequest) {
    const app = req.application!.app;
    if (app.kind !== 'waapi') throw new ApiError(422, 'app_not_eligible', 'this route exists for WAapi applications only');
    const s = await this.ctx.profiles.waapiState(app, req.bindingScope?.tenantIds ?? null);
    return { waapiAccountId: s.waapiAccountId, connectionType: s.connectionType, whatsappCalling: s.whatsappCalling, metaConnection: s.metaConnection, notice: s.notice };
  }
}
