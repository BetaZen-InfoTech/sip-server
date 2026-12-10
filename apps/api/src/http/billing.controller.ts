import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { BillingError, PERIOD_RE, periodOf } from '../billing/model';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: string): string => {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', 'not found');
  return v;
};

/** Domain errors to the API envelope; everything else (including zod errors) passes through. */
async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof BillingError) throw new ApiError(err.status, err.code, err.message, { ...(err.fields.length ? { fields: err.fields } : {}), ...err.extra });
    throw err;
  }
}

const RerateInput = z.object({ from: z.string().regex(PERIOD_RE), to: z.string().regex(PERIOD_RE), side: z.enum(['cost', 'price']).optional() }).strict();
const Empty = z.object({}).strict();
const DownloadQuery = z.object({ format: z.enum(['csv', 'json']).default('csv') });
const SummaryQuery = z.object({ period: z.string().regex(PERIOD_RE).optional() });

/** Rate cards, usage, ledger, usage statements and reconciliation (blueprint §21). */
@Controller('billing')
@UseGuards(OwnerSessionGuard)
export class BillingController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get b() {
    return this.ctx.billing;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  // ------------------------------------------------------------------ settings

  @Get('settings')
  settings() {
    return this.b.settings();
  }

  @Put('settings')
  @RequireStepUp()
  putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.putSettings(body, ...this.actor(req)));
  }

  // ------------------------------------------------------------------ rate cards

  @Get('rate-cards')
  listCards(@Query() query: unknown) {
    return guard(this.b.cards.list(query));
  }

  @Post('rate-cards')
  createCard(@Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.cards.create(body, ...this.actor(req)));
  }

  @Post('rate-cards/simulate')
  @HttpCode(200)
  simulate(@Body() body: unknown) {
    return guard(this.b.cards.simulate(body));
  }

  @Get('rate-cards/:id')
  getCard(@Param('id') cid: string) {
    return guard(this.b.cards.get(id(cid)));
  }

  @Patch('rate-cards/:id')
  updateCard(@Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.cards.update(id(cid), body, ...this.actor(req)));
  }

  @Delete('rate-cards/:id')
  @HttpCode(204)
  async deleteCard(@Param('id') cid: string, @Req() req: AppRequest) {
    await guard(this.b.cards.delete(id(cid), ...this.actor(req)));
  }

  @Post('rate-cards/:id/activate')
  @HttpCode(200)
  @RequireStepUp()
  activate(@Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.cards.activate(id(cid), body, ...this.actor(req)));
  }

  @Post('rate-cards/:id/retire')
  @HttpCode(200)
  @RequireStepUp()
  retire(@Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    Empty.parse(body ?? {});
    return guard(this.b.cards.retire(id(cid), ...this.actor(req)));
  }

  @Post('rate-cards/:id/clone')
  clone(@Param('id') cid: string, @Req() req: AppRequest) {
    return guard(this.b.cards.clone(id(cid), ...this.actor(req)));
  }

  // ------------------------------------------------------------------ usage and ledger

  @Get('usage')
  usage(@Query() query: unknown) {
    return guard(this.b.ledger.usageList(query));
  }

  @Get('ledger')
  ledger(@Query() query: unknown) {
    return guard(this.b.ledger.list(query));
  }

  @Post('adjustments')
  @RequireStepUp()
  adjust(@Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.ledger.adjust(body, ...this.actor(req)));
  }

  @Post('rate')
  @HttpCode(200)
  rate() {
    return this.b.rater.run();
  }

  @Post('rerate')
  @HttpCode(200)
  @RequireStepUp()
  rerate(@Body() body: unknown, @Req() req: AppRequest) {
    const b = RerateInput.parse(body ?? {});
    return guard(this.b.rater.rerate(b, ...this.actor(req)));
  }

  @Get('summary')
  summary(@Query() query: unknown) {
    const q = SummaryQuery.parse(query ?? {});
    return guard(this.b.ledger.summary(q.period ?? periodOf(this.ctx.now())));
  }

  // ------------------------------------------------------------------ usage statements

  @Get('invoices')
  invoices(@Query() query: unknown) {
    return guard(this.b.invoices.list(query));
  }

  // Declared before `invoices/:id`.
  @Get('invoices/preview')
  preview(@Query() query: unknown) {
    return guard(this.b.invoices.preview(query));
  }

  @Post('invoices')
  @RequireStepUp()
  issue(@Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.invoices.issue(body, ...this.actor(req)));
  }

  @Get('invoices/:id')
  invoice(@Param('id') iid: string) {
    return guard(this.b.invoices.get(id(iid)));
  }

  @Get('invoices/:id/download')
  async download(@Param('id') iid: string, @Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    const q = DownloadQuery.parse(query ?? {});
    const f = await guard(this.b.invoices.download(id(iid), q.format));
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return f.body;
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  @RequireStepUp()
  voidInvoice(@Param('id') iid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.invoices.void(id(iid), body, ...this.actor(req)));
  }

  // ------------------------------------------------------------------ reconciliation

  @Get('reconciliation')
  reconciliation(@Query() query: unknown) {
    const q = SummaryQuery.parse(query ?? {});
    return guard(this.b.reconciliation.report(q.period ?? periodOf(this.ctx.now())));
  }

  @Put('reconciliation/:period/:trunk')
  @RequireStepUp()
  setStatement(@Param('period') period: string, @Param('trunk') trunk: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.b.reconciliation.setStatement(period, trunk, body, ...this.actor(req)));
  }
}
