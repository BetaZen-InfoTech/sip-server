import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { METRIC_RANGES, type MetricRange } from '../monitoring/model';
import { ApiError, parseBody } from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const SeriesQuery = z.object({
  keys: z
    .string()
    .max(700)
    .transform((s) => s.split(',').map((k) => k.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[a-z0-9_.-]{1,80}$/)).min(1).max(8)),
  range: z.enum(Object.keys(METRIC_RANGES) as [MetricRange, ...MetricRange[]]).default('1h'),
});

const QualityQuery = z.object({
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  poorOnly: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
});

interface QualityDoc {
  _id: string;
  session_id: string;
  channel_id: string;
  trunk: string | null;
  endpoint: string | null;
  samples: number;
  last: { at: Date; jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null } | null;
  worst: { jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null } | null;
  poor: boolean;
  updated_at: Date;
}

/** Live metrics, history series and per-leg call quality (blueprint §23). Read only. */
@Controller('monitoring')
@UseGuards(OwnerSessionGuard)
export class MonitoringController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('summary')
  summary() {
    return this.ctx.monitoring.summary();
  }

  @Get('series')
  series(@Query() query: unknown) {
    const q = parseBody(SeriesQuery, query);
    return this.ctx.monitoring.collector.series(q.keys, q.range);
  }

  @Get('quality')
  async quality(@Query() query: unknown) {
    const q = parseBody(QualityQuery, query);
    const and: Record<string, unknown>[] = [];
    if (q.poorOnly) and.push({ poor: true });
    if (q.cursor) {
      try {
        const [ms, id] = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()) as [number, string];
        and.push({ $or: [{ updated_at: { $lt: new Date(ms) } }, { updated_at: new Date(ms), _id: { $lt: id } }] });
      } catch {
        throw new ApiError(422, 'validation_failed', 'invalid cursor');
      }
    }
    const rows = await this.ctx.store
      .col<QualityDoc>('call_quality')
      .find(and.length ? { $and: and } : {}, { sort: { updated_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r._id,
        sessionId: r.session_id,
        channelId: r.channel_id,
        trunk: r.trunk,
        endpoint: r.endpoint,
        samples: r.samples,
        last: r.last ? { at: r.last.at.toISOString(), jitterMs: r.last.jitter_ms, lossPct: r.last.loss_pct, rttMs: r.last.rtt_ms } : null,
        worst: r.worst ? { jitterMs: r.worst.jitter_ms, lossPct: r.worst.loss_pct, rttMs: r.worst.rtt_ms } : null,
        poor: r.poor,
        updatedAt: r.updated_at.toISOString(),
      })),
      nextCursor: rows.length > q.limit && last ? Buffer.from(JSON.stringify([last.updated_at.getTime(), last._id])).toString('base64url') : null,
    };
  }
}
