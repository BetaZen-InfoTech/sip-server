import type { EventBus, EventEnvelope, PublicEventType } from '../apps/contracts';
import type { Store, Tx } from '../database/mongo';
import { changeId, type ChangeOp, type ChangeResourceType, type IntegrationChangeDoc, type IntegrationCounterDoc } from './model';

/**
 * D11: the ONE writer of the integration change feed. `emit` runs inside the caller's transaction:
 *   1. per-application gap-free seq (`integration_counters`, `$inc` in the transaction: concurrent emitters write-conflict and
 *      the transaction retries, so commit order == seq order),
 *   2. one `integration_changes` row with the app-facing view at that version,
 *   3. optionally one event through EventBus.publishInTx with the D11 envelope fields.
 * Call `nudge(appId)` after the transaction committed (or use the bus's publish path) to wake webhook delivery and streams.
 */

export interface EmitInput {
  appId: string;
  tenantId: string | null;
  workstationId: string | null;
  agencyId?: string | null;
  resource: { type: ChangeResourceType; id: string; version: number };
  op: ChangeOp;
  /** The app-facing (camelCase) view at this version; null for a delete. Never secrets, trunk identity or other apps' data. */
  view: Record<string, unknown> | null;
  event?: { type: PublicEventType; data: Record<string, unknown>; dedupeKey?: string };
  correlationId?: string | null;
  sessionId?: string;
}

export interface EmitResult {
  seq: number;
  /** null when no event was asked for, or its dedupeKey was already published. */
  envelope: EventEnvelope | null;
}

export class IntegrationEmitter {
  constructor(private readonly d: { store: Store; bus: EventBus; now: () => Date }) {}

  async emit(tx: Tx, input: EmitInput): Promise<EmitResult> {
    const counter = await this.d.store
      .col<IntegrationCounterDoc>('integration_counters')
      .findOneAndUpdate({ _id: input.appId }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session: tx });
    const seq = counter!.seq;
    const row: IntegrationChangeDoc = {
      _id: changeId(input.appId, seq),
      app_id: input.appId,
      seq,
      resource_type: input.resource.type,
      resource_id: input.resource.id,
      version: input.resource.version,
      op: input.op,
      tenant_id: input.tenantId,
      workstation_id: input.workstationId,
      at: this.d.now(),
      data: input.view,
    };
    await this.d.store.col<IntegrationChangeDoc>('integration_changes').insertOne(row, { session: tx });
    let envelope: EventEnvelope | null = null;
    if (input.event) {
      envelope = await this.d.bus.publishInTx(
        {
          appId: input.appId,
          tenantId: input.tenantId,
          type: input.event.type,
          data: input.event.data,
          ...(input.event.dedupeKey ? { dedupeKey: input.event.dedupeKey } : {}),
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          workstationId: input.workstationId,
          agencyId: input.agencyId ?? null,
          resource: { type: input.resource.type, id: input.resource.id, version: input.resource.version },
          correlationId: input.correlationId ?? null,
        },
        tx,
      );
    }
    return { seq, envelope };
  }

  /** Publishes an event without a change row (e.g. `integration.resync.requested`, `channel.usage.updated`), in the caller's tx. */
  async event(
    tx: Tx,
    input: { appId: string; tenantId: string | null; workstationId: string | null; agencyId?: string | null; type: PublicEventType; data: Record<string, unknown>; dedupeKey?: string; resource?: { type: string; id: string; version: number } | null; correlationId?: string | null },
  ): Promise<EventEnvelope | null> {
    return this.d.bus.publishInTx(
      {
        appId: input.appId,
        tenantId: input.tenantId,
        type: input.type,
        data: input.data,
        ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
        workstationId: input.workstationId,
        agencyId: input.agencyId ?? null,
        resource: input.resource ?? null,
        correlationId: input.correlationId ?? null,
      },
      tx,
    );
  }

  /** Wakes webhook delivery and the application's streams after the caller's transaction committed. */
  nudge(appId: string): void {
    this.d.bus.nudge(appId);
  }

  /** The latest seq of the application (0 = no change yet). Read it BEFORE paging a snapshot (D12). */
  async latestSeq(appId: string, tx?: Tx): Promise<number> {
    const c = await this.d.store.col<IntegrationCounterDoc>('integration_counters').findOne({ _id: appId }, tx ? { session: tx } : {});
    return c?.seq ?? 0;
  }

  /** The oldest seq still in the feed (TTL 30 days), or null when the feed of the application is empty. */
  async oldestSeq(appId: string): Promise<number | null> {
    const row = await this.d.store.col<IntegrationChangeDoc>('integration_changes').findOne({ app_id: appId }, { sort: { seq: 1 }, projection: { seq: 1 } });
    return row?.seq ?? null;
  }
}
