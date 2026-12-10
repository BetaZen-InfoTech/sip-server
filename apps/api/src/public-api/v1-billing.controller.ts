import { Controller, Get, Inject, Param, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { BillingError, periodOf } from '../billing/model';
import type { InvoiceView } from '../billing/invoice.service';
import { ApiError } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { BillingSummaryQuery, StatementsQuery } from './billing-contract';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { guarded, parseWith, uuidParam } from './views';

/** The statement as the application sees it: no internal ids of other records, no cost data. */
function statementModel(v: InvoiceView) {
  return {
    id: v.id,
    number: v.number,
    state: v.state,
    period: v.period,
    currency: v.currency,
    lines: v.lines,
    subtotalMicros: v.subtotalMicros,
    subtotal: v.subtotal,
    taxBps: v.taxBps,
    taxLabel: v.taxLabel,
    taxMicros: v.taxMicros,
    tax: v.tax,
    totalMicros: v.totalMicros,
    total: v.total,
    issuedAt: v.issuedAt,
    voidedAt: v.voidedAt,
    disclaimer: v.disclaimer,
  };
}

async function billingGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await guarded(fn);
  } catch (err) {
    if (err instanceof BillingError) throw new ApiError(err.status === 404 ? 404 : 422, err.status === 404 ? 'not_found' : 'validation_failed', err.message);
    throw err;
  }
}

/** Every query is filtered by the authenticated application's id; ids in URLs are only selectors within it. */
@Controller()
@UseGuards(AppTokenGuard)
export class V1BillingController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('billing/summary')
  @Route('billingSummary')
  summary(@Req() req: PublicRequest) {
    const q = parseWith(BillingSummaryQuery, req.query);
    return billingGuard(() => this.ctx.billing.invoices.appSummary(req.application!.app._id, q.period ?? periodOf(this.ctx.now()), q.currency));
  }

  @Get('billing/statements')
  @Route('listStatements')
  statements(@Req() req: PublicRequest) {
    const q = parseWith(StatementsQuery, req.query);
    return billingGuard(async () => {
      const page = await this.ctx.billing.invoices.listForApp(req.application!.app._id, q);
      return { items: page.items.map(statementModel), nextCursor: page.nextCursor };
    });
  }

  @Get('billing/statements/:id')
  @Route('getStatement')
  statement(@Param('id') id: string, @Req() req: PublicRequest) {
    return billingGuard(async () => statementModel(await this.ctx.billing.invoices.getForApp(req.application!.app._id, uuidParam(id))));
  }
}
