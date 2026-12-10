import { Body, Controller, Get, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import { ApiError, metaOf } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { OpsError } from '../ops/model';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { OptOutBody, OptOutParams } from './compliance-contract';
import { guarded, parseWith } from './views';

async function complianceGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await guarded(fn);
  } catch (err) {
    if (err instanceof OpsError) throw new ApiError(err.status === 404 ? 404 : 422, err.status === 404 ? 'not_found' : 'validation_failed', err.message);
    throw err;
  }
}

/** Applications may add and look up opt-outs; removal is owner-only. */
@Controller()
@UseGuards(AppTokenGuard)
export class V1ComplianceController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Post('compliance/opt-outs')
  @Route('addOptOut')
  addOptOut(@Body() body: unknown, @Req() req: PublicRequest, @Res({ passthrough: true }) res: Response) {
    const b = parseWith(OptOutBody, body);
    const appId = req.application!.app._id;
    return complianceGuard(async () => {
      const r = await this.ctx.ops.compliance.add(b, { source: 'application', actorId: appId, appId }, metaOf(req));
      res.status(r.created ? 201 : 200);
      return { number: r.entry.number, scope: r.entry.scope, createdAt: r.entry.createdAt };
    });
  }

  @Get('compliance/opt-outs/:number')
  @Route('getOptOut')
  getOptOut(@Param('number') number: string, @Req() req: PublicRequest) {
    const p = parseWith(OptOutParams, { number });
    return complianceGuard(async () => {
      const row = await this.ctx.ops.compliance.find(p.number, req.application!.app._id);
      return { number: row?._id ?? p.number, optedOut: row !== null, scope: row?.scope ?? null };
    });
  }
}
