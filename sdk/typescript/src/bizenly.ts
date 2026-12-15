import type { BetaZenClient, RequestOptions } from './client.ts';
import { BetaZenApiError } from './client.ts';

/*
 * Hand-written wrappers for the Bizenly integration namespace (/v1/integrations/bizenly) and for the call-control,
 * recording, IVR, AI, billing and Meta routes. The generated operation types (types.gen.ts) are produced by
 * scripts/gen-sdk.sh from the live contract; until they are regenerated these wrappers are typed against the local
 * interfaces below, which mirror apps/api/src/public-api/bizenly-int-contract.ts. Views are open (index signature) so a
 * field the server adds later never breaks a compile.
 */

const enc = encodeURIComponent;

export type Page<T> = { items: T[]; nextCursor: string | null };
export interface Operation {
  id: string;
  kind: string;
  state: 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | string;
  [k: string]: unknown;
}
export interface OperationAccepted {
  operation: Operation;
}
type View = { [k: string]: unknown };

export interface Workstation extends View {
  workstationId: string;
  status: string;
  version: number;
}
export interface BizenlyDid extends View {
  id: string;
  number: string;
  version: number;
}
export interface ChannelAllocationFields {
  expectedVersion?: number;
  mode?: string;
  dedicated?: number;
  maxConcurrentCalls?: number;
  maxInbound?: number;
  maxOutbound?: number;
  [k: string]: unknown;
}

export interface PageQuery {
  cursor?: string;
  limit?: number;
}

export interface CreateWorkstationInput {
  workstationId: string;
  agencyId?: string;
  displayName?: string;
  agencyName?: string;
  externalTenantId?: string;
  subscriptionId?: string;
  services?: Record<string, boolean>;
  metadata?: Record<string, unknown>;
}
export interface UpdateWorkstationInput {
  expectedVersion: number;
  displayName?: string | null;
  agencyName?: string | null;
  externalTenantId?: string | null;
  subscriptionId?: string | null;
  services?: Record<string, boolean>;
  metadata?: Record<string, unknown>;
  defaultIncomingDidId?: string | null;
  defaultOutgoingDidId?: string | null;
  voiceAccountId?: string | null;
}
export type ReleaseActiveCalls = 'refuse' | 'wait' | 'terminate' | string;
export interface DidFilters extends PageQuery {
  operator?: string;
  region?: string;
  country?: string;
  numberType?: string;
  allocationStatus?: string;
  providerStatus?: string;
  operationalStatus?: string;
  health?: string;
  workstationId?: string;
  search?: string;
  sort?: 'number' | '-number' | 'updated' | '-updated';
}
/** Exactly one of didId and number. */
export type DidRef = { didId: string; number?: never } | { number: string; didId?: never };
export type ReserveDidInput = DidRef & { workstationId?: string; ttlSeconds?: number };
export type AssignDidInput = DidRef & { reservationId?: string; workstationId: string; setDefaultIncoming?: boolean; setDefaultOutgoing?: boolean; note?: string };
export interface BulkAssignDidsInput {
  workstationId: string;
  items: (DidRef & { reservationId?: string })[];
  note?: string;
}
export interface TransferDidInput {
  toWorkstationId: string;
  activeCalls?: 'refuse' | 'terminate';
  expectedVersion?: number;
}
export interface ReleaseDidInput {
  activeCalls?: ReleaseActiveCalls;
  reason?: string;
  expectedVersion?: number;
}
export interface ReplaceDidInput {
  replacementDidId?: string;
  activeCalls?: ReleaseActiveCalls;
  reason?: string;
}
export interface CreateSipEndpointInput {
  workstationId: string;
  displayName: string;
  externalRef?: string;
  outboundDidId?: string;
  allowedPrefixes?: string[];
  codecs?: ('alaw' | 'ulaw' | 'g722' | 'opus')[];
  maxContacts?: number;
  webrtc?: boolean;
  incomingMode?: 'sip' | 'claim';
  [k: string]: unknown;
}
export interface ProvisionWhatsappSipInput {
  workstationId: string;
  phoneNumberId: string;
  wabaId: string;
  businessNumber: string;
}
export interface CreateWebhookInput {
  url: string;
  events: string[];
  description?: string;
}
export type RedeliverWebhookInput = { eventId: string; deadSince?: never } | { deadSince: string; eventId?: never };

export const SNAPSHOT_RESOURCES = ['workstations', 'agencies', 'dids', 'channel_allocations', 'sip_endpoints', 'whatsapp_accounts', 'entitlements'] as const;
export type SnapshotResource = (typeof SNAPSHOT_RESOURCES)[number];
export interface Snapshot {
  resource: SnapshotResource;
  items: View[];
  nextCursor: string | null;
  snapshotCursor: string;
}
export interface Change {
  seq: number;
  resourceType: 'workstation' | 'agency' | 'did' | 'channel_allocation' | 'sip_endpoint' | 'whatsapp_account' | 'entitlements';
  resourceId: string;
  version: number;
  op: 'upsert' | 'delete' | string;
  workstationId: string | null;
  at: string;
  data: View | null;
}
export interface Changes {
  items: Change[];
  nextCursor: string;
  hasMore: boolean;
  latestSeq: number;
}

/** Event names of the Bizenly integration (0.9.0). The server may add names: handle unknown ones by ignoring them. */
export const BIZENLY_EVENTS = [
  'integration.connected',
  'integration.disconnected',
  'integration.degraded',
  'integration.resync.requested',
  'workstation.provisioned',
  'workstation.updated',
  'workstation.suspended',
  'workstation.reactivated',
  'workstation.archived',
  'workstation.decommissioned',
  'did.available',
  'did.reserved',
  'did.assigned',
  'did.updated',
  'did.invalid',
  'did.degraded',
  'did.restored',
  'did.replacement.completed',
  'did.release.requested',
  'did.release.completed',
  'did.release.failed',
  'did.quarantined',
  'channel.allocated',
  'channel.released',
  'channel.usage.updated',
  'sip.endpoint.created',
  'sip.endpoint.registered',
  'sip.endpoint.unregistered',
  'sip.endpoint.revoked',
  'whatsapp.sip.provisioned',
  'whatsapp.sip.activated',
  'whatsapp.sip.failed',
  'whatsapp.sip.disconnected',
  'call.rejected',
  'ivr.execution.started',
  'ivr.execution.completed',
  'ai.session.started',
  'ai.session.completed',
  'ai.session.failed',
  'usage.updated',
  'billing.reconciled',
] as const;
export type BizenlyEventName = (typeof BIZENLY_EVENTS)[number];
export function isBizenlyEvent(name: string): name is BizenlyEventName {
  return (BIZENLY_EVENTS as readonly string[]).includes(name);
}

const B = 'integrations/bizenly';
const ws = (id: string) => `${B}/workstations/${enc(id)}`;
const post = <T>(c: BetaZenClient, path: string, body: unknown, o?: RequestOptions) => c.request<T>('POST', path, { body, ...o });

export class BizenlyApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }

  capabilities = () => this.c.request<View>('GET', `${B}/capabilities`);
  health = () => this.c.request<View>('GET', `${B}/health`);
  resources = (q?: { agencyId?: string }) => this.c.request<View>('GET', `${B}/resources`, { query: q });
  entitlements = () => this.c.request<View>('GET', `${B}/entitlements`);
  agencies = (q?: PageQuery) => this.c.request<Page<View>>('GET', `${B}/agencies`, { query: q });

  readonly workstations = {
    create: (input: CreateWorkstationInput, o?: RequestOptions) => post<View>(this.c, `${B}/workstations`, input, o),
    list: (q?: PageQuery & { status?: string; agencyId?: string; search?: string }) => this.c.request<Page<Workstation>>('GET', `${B}/workstations`, { query: q }),
    get: (workstationId: string) => this.c.request<Workstation>('GET', ws(workstationId)),
    update: (workstationId: string, input: UpdateWorkstationInput) => this.c.request<Workstation>('PATCH', ws(workstationId), { body: input }),
    suspend: (workstationId: string, input: { endActiveCalls?: boolean; reason?: string } = {}, o?: RequestOptions) => post<Workstation>(this.c, `${ws(workstationId)}/suspend`, input, o),
    reactivate: (workstationId: string, input: { reason?: string } = {}, o?: RequestOptions) => post<Workstation>(this.c, `${ws(workstationId)}/reactivate`, input, o),
    archive: (workstationId: string, input: { endActiveCalls?: boolean; reason?: string } = {}, o?: RequestOptions) => post<Workstation>(this.c, `${ws(workstationId)}/archive`, input, o),
    /** Asynchronous (202): poll `operations.get` until `succeeded`. */
    decommission: (workstationId: string, input: { activeCalls?: ReleaseActiveCalls; reason?: string } = {}, o?: RequestOptions) => post<OperationAccepted>(this.c, `${ws(workstationId)}/decommission`, input, o),
    resources: (workstationId: string) => this.c.request<View>('GET', `${ws(workstationId)}/resources`),
    usage: (workstationId: string, q?: { from?: string; to?: string }) => this.c.request<View>('GET', `${ws(workstationId)}/usage`, { query: q }),
    dids: (workstationId: string, q?: DidFilters) => this.c.request<Page<BizenlyDid>>('GET', `${ws(workstationId)}/dids`, { query: q }),
    channels: (workstationId: string) => this.c.request<View>('GET', `${ws(workstationId)}/channels`),
    setChannels: (workstationId: string, input: ChannelAllocationFields) => this.c.request<View>('PATCH', `${ws(workstationId)}/channels`, { body: input }),
  };

  readonly dids = {
    list: (q?: DidFilters) => this.c.request<Page<BizenlyDid>>('GET', `${B}/dids`, { query: q }),
    available: (q?: DidFilters) => this.c.request<Page<BizenlyDid>>('GET', `${B}/dids/available`, { query: q }),
    invalid: (q?: DidFilters) => this.c.request<Page<BizenlyDid>>('GET', `${B}/dids/invalid`, { query: q }),
    get: (id: string) => this.c.request<BizenlyDid>('GET', `${B}/dids/${enc(id)}`),
    history: (id: string, q?: PageQuery) => this.c.request<Page<View>>('GET', `${B}/dids/${enc(id)}/history`, { query: q }),
    replacementCandidates: (id: string) => this.c.request<{ items: BizenlyDid[] }>('GET', `${B}/dids/${enc(id)}/replacement-candidates`),
    reserve: (input: ReserveDidInput, o?: RequestOptions) => post<View>(this.c, `${B}/dids/reserve`, input, o),
    cancelReservation: (reservationId: string, o?: RequestOptions) => post<View>(this.c, `${B}/dids/reservations/${enc(reservationId)}/cancel`, {}, o),
    assign: (input: AssignDidInput, o?: RequestOptions) => post<View>(this.c, `${B}/dids/assign`, input, o),
    /** Each item succeeds or fails on its own: read `results[]`. */
    bulkAssign: (input: BulkAssignDidsInput, o?: RequestOptions) => post<View & { results: View[] }>(this.c, `${B}/dids/bulk-assign`, input, o),
    /** Asynchronous (202). */
    release: (id: string, input: ReleaseDidInput = {}, o?: RequestOptions) => post<OperationAccepted>(this.c, `${B}/dids/${enc(id)}/release`, input, o),
    transfer: (id: string, input: TransferDidInput, o?: RequestOptions) => post<View>(this.c, `${B}/dids/${enc(id)}/transfer`, input, o),
    /** Asynchronous (202). */
    replace: (id: string, input: ReplaceDidInput = {}, o?: RequestOptions) => post<OperationAccepted>(this.c, `${B}/dids/${enc(id)}/replace`, input, o),
    verify: (id: string, o?: RequestOptions) => post<View>(this.c, `${B}/dids/${enc(id)}/verify`, {}, o),
  };

  readonly channels = {
    allocate: (input: ChannelAllocationFields & { workstationId: string }, o?: RequestOptions) => post<View>(this.c, `${B}/channels/allocate`, input, o),
    release: (input: { workstationId: string; expectedVersion?: number }, o?: RequestOptions) => post<View>(this.c, `${B}/channels/release`, input, o),
    usage: () => this.c.request<View>('GET', `${B}/channels/usage`),
  };

  /** Usage of a period per application, agency or workstation (quantities only; apply your own pricing). Daily buckets: at most 92 days. */
  usageReport(q?: { period?: string; from?: string; to?: string; groupBy?: 'application' | 'agency' | 'workstation'; bucket?: 'none' | 'day' | 'month'; agencyId?: string; workstationId?: string }): Promise<View> {
    return this.c.request<View>('GET', `${B}/usage`, { query: q });
  }

  readonly sipEndpoints = {
    /** The SIP password in the answer is shown once. */
    create: (input: CreateSipEndpointInput, o?: RequestOptions) => post<View>(this.c, `${B}/sip/endpoints`, input, o),
    list: (q?: PageQuery & { workstationId?: string }) => this.c.request<Page<View>>('GET', `${B}/sip/endpoints`, { query: q }),
    rotate: (id: string, o?: RequestOptions) => post<View>(this.c, `${B}/sip/endpoints/${enc(id)}/rotate`, {}, o),
    revoke: (id: string, input: { reason?: string } = {}, o?: RequestOptions) => post<View>(this.c, `${B}/sip/endpoints/${enc(id)}/revoke`, input, o),
  };

  readonly whatsappSip = {
    provision: (input: ProvisionWhatsappSipInput, o?: RequestOptions) => post<View>(this.c, `${B}/whatsapp-sip/provision`, input, o),
    list: (q?: PageQuery & { workstationId?: string }) => this.c.request<Page<View>>('GET', `${B}/whatsapp-sip/accounts`, { query: q }),
    verify: (id: string, o?: RequestOptions) => post<View>(this.c, `${B}/whatsapp-sip/${enc(id)}/verify`, {}, o),
    disconnect: (id: string, o?: RequestOptions) => post<View>(this.c, `${B}/whatsapp-sip/${enc(id)}/disconnect`, {}, o),
  };

  readonly webhooks = {
    /** Not idempotent (no Idempotency-Key is sent): the signing secret is returned once. Store it immediately. */
    create: (input: CreateWebhookInput) => this.c.request<View & { signingSecret?: string }>('POST', `${B}/webhooks`, { body: input, noIdempotency: true }),
    list: () => this.c.request<{ items: View[] }>('GET', `${B}/webhooks`),
    test: (id: string, o?: RequestOptions) => post<View>(this.c, `${B}/webhooks/${enc(id)}/test`, {}, o),
    deliveries: (id: string, q?: { limit?: number }) => this.c.request<{ items: View[] }>('GET', `${B}/webhooks/${enc(id)}/deliveries`, { query: q }),
    redeliver: (id: string, input: RedeliverWebhookInput, o?: RequestOptions) => post<View>(this.c, `${B}/webhooks/${enc(id)}/redeliver`, input, o),
    disable: (id: string, o?: RequestOptions) => post<View>(this.c, `${B}/webhooks/${enc(id)}/disable`, {}, o),
  };

  readonly sync = {
    snapshot: (q: { resource: SnapshotResource; cursor?: string; limit?: number }) => this.c.request<Snapshot>('GET', `${B}/sync/snapshot`, { query: q }),
    changes: (q?: { cursor?: string; limit?: number }) => this.c.request<Changes>('GET', `${B}/sync/changes`, { query: q }),
    status: () => this.c.request<View>('GET', `${B}/sync/status`),
    resync: (input: { resources?: SnapshotResource[]; reason?: string } = {}, o?: RequestOptions) => post<OperationAccepted>(this.c, `${B}/sync/resync`, input, o),
  };

  readonly operations = {
    list: (q?: PageQuery & { state?: string; kind?: string }) => this.c.request<Page<Operation>>('GET', `${B}/operations`, { query: q }),
    get: (id: string) => this.c.request<Operation>('GET', `${B}/operations/${enc(id)}`),
    /** Polls until the operation is terminal (succeeded, failed or cancelled) or the deadline passes (then throws). */
    wait: async (id: string, o: { timeoutMs?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<Operation> => {
      const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      const deadline = Date.now() + (o.timeoutMs ?? 60_000);
      for (;;) {
        const op = await this.operations.get(id);
        if (op.state === 'succeeded' || op.state === 'failed' || op.state === 'cancelled') return op;
        if (Date.now() >= deadline) throw new Error(`operation ${id} still ${op.state} after the timeout`);
        await sleep(o.intervalMs ?? 1000);
      }
    },
  };

  /**
   * One synchronisation pass. Without a stored cursor (or after 410 cursor_expired) it takes a snapshot of every
   * resource and stores the lowest `snapshotCursor`; then it reads `sync/changes` until `hasMore` is false.
   * The cursor is persisted ONLY after your callback succeeded, so a crash replays a batch instead of losing it:
   * make `onChanges` idempotent (compare `version` per resource).
   */
  async syncOnce(o: SyncOptions): Promise<SyncResult> {
    const resources = o.resources ?? SNAPSHOT_RESOURCES;
    const limit = o.limit ?? 200;
    let cursor = await o.store.load();
    let resnapshotted = false;
    let snapshotItems = 0;
    let changeCount = 0;
    const snapshot = async () => {
      resnapshotted = true;
      let lowest: bigint | null = null;
      for (const resource of resources) {
        let page: string | undefined;
        do {
          const s = await this.sync.snapshot({ resource, ...(page ? { cursor: page } : {}), limit });
          const sc = BigInt(s.snapshotCursor);
          if (lowest === null || sc < lowest) lowest = sc;
          await o.onSnapshot(resource, s.items);
          snapshotItems += s.items.length;
          page = s.nextCursor ?? undefined;
        } while (page);
      }
      cursor = String(lowest ?? 0n);
      await o.store.save(cursor);
    };
    if (cursor === null || cursor === undefined) await snapshot();
    for (;;) {
      let res: Changes;
      try {
        res = await this.sync.changes({ cursor: cursor ?? '0', limit });
      } catch (e) {
        if (e instanceof BetaZenApiError && e.code === 'cursor_expired' && !resnapshotted) {
          await snapshot();
          continue;
        }
        throw e;
      }
      if (res.items.length) {
        await o.onChanges(res.items);
        changeCount += res.items.length;
      }
      cursor = res.nextCursor;
      await o.store.save(cursor);
      if (!res.hasMore) break;
    }
    return { cursor: cursor ?? '0', resnapshotted, snapshotItems, changes: changeCount };
  }

  /** Runs `syncOnce` every `intervalMs` until the signal aborts. Errors go to `onError`; the loop continues. */
  async syncLoop(o: SyncOptions & { intervalMs?: number; signal?: AbortSignal; onError?: (e: unknown) => void; sleep?: (ms: number) => Promise<void> }): Promise<void> {
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    while (!o.signal?.aborted) {
      try {
        await this.syncOnce(o);
      } catch (e) {
        o.onError?.(e);
      }
      if (o.signal?.aborted) break;
      await sleep(o.intervalMs ?? 15_000);
    }
  }
}

export interface SyncOptions {
  /** Persist the change-feed cursor (a decimal string). `load` returns null the first time. */
  store: { load: () => Promise<string | null | undefined>; save: (cursor: string) => Promise<void> };
  onSnapshot: (resource: SnapshotResource, items: View[]) => void | Promise<void>;
  onChanges: (changes: Change[]) => void | Promise<void>;
  resources?: readonly SnapshotResource[];
  limit?: number;
}
export interface SyncResult {
  cursor: string;
  resnapshotted: boolean;
  snapshotItems: number;
  changes: number;
}

// ---------------------------------------------------------------------------- call control and recordings

/** A party of the call: exactly one of legId and voiceAccountId. */
export type LegRef = { legId: string; voiceAccountId?: never } | { voiceAccountId: string; legId?: never };

const call = (id: string) => `calls/${enc(id)}`;

export class CallControlApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  private cmd<T = { ok: true }>(id: string, action: string, body: unknown, o?: RequestOptions) {
    return post<T>(this.c, `${call(id)}/${action}`, body, o);
  }
  hold = (id: string, leg: LegRef, o?: RequestOptions) => this.cmd(id, 'hold', leg, o);
  resume = (id: string, leg: LegRef, o?: RequestOptions) => this.cmd(id, 'resume', leg, o);
  mute = (id: string, leg: LegRef, o?: RequestOptions) => this.cmd(id, 'mute', leg, o);
  unmute = (id: string, leg: LegRef, o?: RequestOptions) => this.cmd(id, 'unmute', leg, o);
  dtmf = (id: string, leg: LegRef & { digits: string }, o?: RequestOptions) => this.cmd(id, 'dtmf', leg, o);
  play = (id: string, input: { url?: string; text?: string; legId?: string; voiceAccountId?: string }, o?: RequestOptions) => this.cmd(id, 'play', input, o);
  transfer = (id: string, input: LegRef & { targetVoiceAccountId: string }, o?: RequestOptions) => this.cmd(id, 'transfer', input, o);
  startAttendedTransfer = (id: string, input: LegRef & { targetVoiceAccountId: string }, o?: RequestOptions) => this.cmd(id, 'transfer/attended', input, o);
  completeAttendedTransfer = (id: string, o?: RequestOptions) => this.cmd(id, 'transfer/complete', {}, o);
  cancelAttendedTransfer = (id: string, o?: RequestOptions) => this.cmd(id, 'transfer/cancel', {}, o);
  forward = (id: string, input: { targetVoiceAccountId: string }, o?: RequestOptions) => this.cmd(id, 'forward', input, o);
  park = (id: string, input: LegRef & { timeoutSeconds?: number }, o?: RequestOptions) => this.cmd(id, 'park', input, o);
  retrieve = (id: string, input: { targetVoiceAccountId: string }, o?: RequestOptions) => this.cmd(id, 'retrieve', input, o);
  merge = (id: string, input: { otherCallId: string }, o?: RequestOptions) => this.cmd(id, 'merge', input, o);
  conference = (id: string, input: { targetVoiceAccountIds: string[] }, o?: RequestOptions) => this.cmd(id, 'conference', input, o);
  addParticipant = (id: string, input: { targetVoiceAccountId: string }, o?: RequestOptions) => this.cmd(id, 'participants', input, o);
  removeParticipant = (id: string, legId: string, o?: RequestOptions) => this.cmd(id, `participants/${enc(legId)}/remove`, {}, o);
  participants = (id: string) => this.c.request<View>('GET', `${call(id)}/participants`);
  events = (id: string, q?: PageQuery) => this.c.request<View>('GET', `${call(id)}/events`, { query: q });
  cdr = (id: string) => this.c.request<View>('GET', `${call(id)}/cdr`);
  quality = (id: string) => this.c.request<View>('GET', `${call(id)}/quality`);
  /** Needs scope transcripts:read and owner-enabled transcript access. */
  summary = (id: string) => this.c.request<View>('GET', `${call(id)}/summary`);
  readonly recording = {
    start: (id: string, o?: RequestOptions) => this.cmd<View>(id, 'recording/start', {}, o),
    pause: (id: string, o?: RequestOptions) => this.cmd<View>(id, 'recording/pause', {}, o),
    resume: (id: string, o?: RequestOptions) => this.cmd<View>(id, 'recording/resume', {}, o),
    stop: (id: string, o?: RequestOptions) => this.cmd<View>(id, 'recording/stop', {}, o),
  };
}

export class RecordingsApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  list = (q?: PageQuery & { callId?: string; from?: string; to?: string }) => this.c.request<Page<View>>('GET', 'recordings', { query: q });
  get = (id: string) => this.c.request<View>('GET', `recordings/${enc(id)}`);
  /** A short-lived signed URL (`url`); fetch it without an Authorization header. */
  access = (id: string) => this.c.request<{ url: string; expiresAt: string; expiresInSeconds: number; method: 'GET' }>('POST', `recordings/${enc(id)}/access`, { body: {}, noIdempotency: true });
}

export class DidRoutesApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  list = (q?: PageQuery) => this.c.request<Page<View>>('GET', 'did-routes', { query: q });
  set = (input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, 'did-routes', input, o);
}

// ---------------------------------------------------------------------------- IVR, AI, billing, Meta

export class IvrApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  listFlows = (q?: PageQuery) => this.c.request<Page<View>>('GET', 'ivr/flows', { query: q });
  createFlow = (input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, 'ivr/flows', input, o);
  getFlow = (id: string) => this.c.request<View>('GET', `ivr/flows/${enc(id)}`);
  updateDraft = (id: string, input: Record<string, unknown>) => this.c.request<View>('PATCH', `ivr/flows/${enc(id)}/draft`, { body: input });
  publish = (id: string, input: Record<string, unknown> = {}, o?: RequestOptions) => post<View>(this.c, `ivr/flows/${enc(id)}/publish`, input, o);
  rollback = (id: string, input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, `ivr/flows/${enc(id)}/rollback`, input, o);
}

export class AiApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  listAgents = (q?: PageQuery) => this.c.request<Page<View>>('GET', 'ai/agents', { query: q });
  createAgent = (input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, 'ai/agents', input, o);
  disclosureTemplates = () => this.c.request<View>('GET', 'ai/disclosure-templates');
  getAgent = (id: string) => this.c.request<View>('GET', `ai/agents/${enc(id)}`);
  updateDraft = (id: string, input: Record<string, unknown>) => this.c.request<View>('PATCH', `ai/agents/${enc(id)}/draft`, { body: input });
  publish = (id: string, input: Record<string, unknown> = {}, o?: RequestOptions) => post<View>(this.c, `ai/agents/${enc(id)}/publish`, input, o);
  startOnCall = (callId: string, input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, `${call(callId)}/ai/start`, input, o);
  stopOnCall = (callId: string, input: Record<string, unknown> = {}, o?: RequestOptions) => post<View>(this.c, `${call(callId)}/ai/stop`, input, o);
  startTranslation = (callId: string, input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, `${call(callId)}/translation/start`, input, o);
  stopTranslation = (callId: string, o?: RequestOptions) => post<View>(this.c, `${call(callId)}/translation/stop`, {}, o);
  /** Needs scope transcripts:read and owner-enabled transcript access. */
  transcript = (callId: string) => this.c.request<View>('GET', `${call(callId)}/transcript`);
}

export class BillingApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  summary = (q?: { period?: string; currency?: string }) => this.c.request<View>('GET', 'billing/summary', { query: q });
  statements = (q?: PageQuery) => this.c.request<Page<View>>('GET', 'billing/statements', { query: q });
  statement = (id: string) => this.c.request<View>('GET', `billing/statements/${enc(id)}`);
}

export class MetaApi {
  private readonly c: BetaZenClient;
  constructor(c: BetaZenClient) {
    this.c = c;
  }
  provision = (input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, 'integrations/meta/connections', input, o);
  list = (q?: PageQuery) => this.c.request<Page<View>>('GET', 'integrations/meta/connections', { query: q });
  get = (id: string) => this.c.request<View>('GET', `integrations/meta/connections/${enc(id)}`);
  setRoute = (id: string, input: Record<string, unknown>) => this.c.request<View>('PATCH', `integrations/meta/connections/${enc(id)}/route`, { body: input });
  requestCallPermission = (id: string, input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, `integrations/meta/connections/${enc(id)}/permission-requests`, input, o);
  getCallPermission = (id: string, waId: string) => this.c.request<View>('GET', `integrations/meta/connections/${enc(id)}/permissions/${enc(waId)}`);
  createWhatsAppCall = (input: Record<string, unknown>, o?: RequestOptions) => post<View>(this.c, 'whatsapp/calls', input, o);
}
