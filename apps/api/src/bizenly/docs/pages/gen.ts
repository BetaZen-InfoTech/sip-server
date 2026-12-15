import { SCOPES, WEBHOOK_EVENTS } from '../../../apps/catalog';
import { ERROR_CODES, ROUTES, type ErrorCode, type RouteSpec } from '../../../public-api/contract';
import { ERROR_STATUS } from '../../../public-api/openapi';
import { exampleFromSchema } from '../postman';

type Json = Record<string, unknown>;

/** Where each page lives in the downloadable package (the same generators build both). */
export const PAGE_FILE: Record<string, string> = {
  index: 'BIZENLY_MASTER_INTEGRATION.md',
  'quick-start': 'BIZENLY_MASTER_INTEGRATION.md',
  authentication: 'BIZENLY_MASTER_INTEGRATION.md',
  errors: 'BIZENLY_MASTER_INTEGRATION.md',
  changelog: 'BIZENLY_MASTER_INTEGRATION.md',
  migration: 'BIZENLY_MASTER_INTEGRATION.md',
  troubleshooting: 'BIZENLY_MASTER_INTEGRATION.md',
  'app-settings': 'BIZENLY_APP_SETTINGS_SETUP.md',
  ivr: 'BIZENLY_IVR_APP_INTEGRATION.md',
  'whatsapp-sip': 'BIZENLY_WHATSAPP_SIP_INTEGRATION.md',
  workstations: 'BIZENLY_WORKSTATION_RESOURCE_MANAGEMENT.md',
  'billing-usage': 'BIZENLY_WORKSTATION_RESOURCE_MANAGEMENT.md',
  'did-management': 'BIZENLY_DID_MANAGEMENT.md',
  channels: 'BIZENLY_CHANNEL_MANAGEMENT.md',
  'sip-endpoints': 'BIZENLY_CHANNEL_MANAGEMENT.md',
  'internal-app-communication': 'BIZENLY_INTERNAL_APP_COMMUNICATION.md',
  'ai-calling': 'BIZENLY_AI_CALLING_INTEGRATION.md',
  translation: 'BIZENLY_AI_CALLING_INTEGRATION.md',
  'incoming-calls': 'BIZENLY_MOBILE_CALLING_INTEGRATION.md',
  'mobile-calling': 'BIZENLY_MOBILE_CALLING_INTEGRATION.md',
  'call-control': 'BIZENLY_MOBILE_CALLING_INTEGRATION.md',
  webhooks: 'BIZENLY_WEBHOOK_INTEGRATION.md',
  sync: 'BIZENLY_WEBHOOK_INTEGRATION.md',
  security: 'BIZENLY_SECURITY_REQUIREMENTS.md',
};

export type DocMode = 'portal' | 'package';

/** Valid placeholder ids used in samples. */
export const PH = { uuid: '00000000-0000-4000-8000-000000000001', uuid2: '00000000-0000-4000-8000-000000000002', ws: 'ws-1001', agency: 'agency-01', e164: '+910000000000' } as const;

/** Default documented API origin; the package, prompt and portal use the controller's real host when it is known. */
export const DOC_BASE_URL = 'https://sip-api.betazeninfotech.com';

export const ERROR_MEANING: Record<ErrorCode, string> = {
  invalid_json: 'The body is not valid JSON.',
  unauthenticated: 'No bearer token was sent.',
  invalid_token: 'The token is unknown, expired or revoked. Request a new one.',
  insufficient_scope: 'The token does not carry the scope this route requires.',
  tenant_disabled: 'The tenant (workstation) is disabled or suspended.',
  tenant_not_mapped: 'The tenant is not part of the application mapping.',
  outbound_not_allowed: 'Outbound calling is not enabled for this application.',
  destination_not_allowed: 'The destination is outside the allowed prefixes or blocked.',
  not_found: 'The resource does not exist for this application (resources of other applications are never revealed).',
  voice_account_not_ready: 'The voice account is not ready yet (configuration pending).',
  voice_account_disabled: 'The voice account is disabled.',
  call_state_changed: 'The call is no longer in a state that allows this action.',
  endpoint_offline: 'The SIP endpoint is not registered.',
  outbound_blocked: 'Outbound calling is blocked by policy or fraud protection.',
  extension_range_missing: 'The owner has not configured an extension range for the application.',
  extension_range_exhausted: 'No free extension is left in the configured range.',
  idempotency_in_progress: 'A request with the same Idempotency-Key is still running. Retry after Retry-After.',
  in_use: 'The resource is in use and cannot be changed now.',
  conflict: 'The request conflicts with the current state.',
  payload_too_large: 'The request body is too large.',
  validation_failed: 'The request failed validation; the `fields` array names each problem.',
  idempotency_key_reused: 'The Idempotency-Key was already used with a different request body.',
  mode_not_supported: 'The runtime mode does not support this action.',
  rate_limited: 'Too many requests. Wait for Retry-After seconds.',
  call_rate_limited: 'Too many calls started per minute.',
  concurrency_limit: 'The concurrent call limit of the application is reached.',
  quota_exceeded: 'A quota (accounts, minutes) is exhausted.',
  runtime_unavailable: 'The telephony runtime is not available right now.',
  already_answered: 'Another device already claimed this incoming call.',
  ring_not_active: 'The incoming call is no longer ringing.',
  device_revoked: 'The device was revoked.',
  not_eligible: 'The voice account or device is not eligible for this action.',
  webrtc_unavailable: 'WebRTC is not available on this server.',
  graph_invalid: 'The IVR graph is invalid.',
  draft_conflict: 'The draft changed since you read it.',
  flow_not_published: 'The flow has no published version.',
  prompt_missing: 'A prompt required by the flow is missing.',
  target_not_allowed: 'The routing target is not allowed.',
  ai_disabled: 'AI features are disabled for this application.',
  ai_budget_exceeded: 'The AI budget is used up.',
  ai_capacity: 'No AI session capacity is free.',
  mode_conflict: 'The call is already in an incompatible mode.',
  capability_not_supported: 'The selected provider does not support this capability.',
  provider_key_missing: 'The owner has not configured the AI provider key.',
  provider_not_allowed: 'The provider is not allowed for this application.',
  compliance_ack_required: 'A compliance acknowledgement is required first.',
  transcript_not_available: 'No transcript exists for this call.',
  media_unavailable: 'The media needed for this action is not available.',
  destination_opted_out: 'The destination is on the opt-out list.',
  disclosure_not_approved: 'The AI disclosure text is not an approved template.',
  fraud_blocked: 'Fraud protection blocked the request.',
  spend_cap_reached: 'The spend cap of the application is reached.',
  binding_required: 'The token must be bound to a workstation, tenant or voice account for this action.',
  binding_mismatch: 'The resource is outside the workstation, tenant or agency the token is bound to.',
  binding_not_allowed: 'This token cannot be bound that way.',
  workstation_not_mapped: 'The workstation is not in the application mapping (the owner adds it, or enables application-managed workstations).',
  agency_not_mapped: 'The agency is not in the application mapping.',
  storefront_not_mapped: 'The storefront host is not mapped.',
  provisioning_not_allowed: 'Provisioning is not allowed for this application.',
  qr_session_not_supported: 'QR-based WhatsApp sessions are not supported; only official Meta Business Calling is.',
  app_not_eligible: 'The application kind cannot use this namespace.',
  meta_not_ready: 'Meta (WhatsApp) calling is not configured on this server.',
  meta_api_error: 'Meta answered with an error.',
  whatsapp_permission_required: 'The WhatsApp user has not granted call permission.',
  permission_request_limited: 'Too many call permission requests to this user.',
  business_initiated_unavailable: 'Business-initiated WhatsApp calling is not available for this connection.',
  opted_out: 'The user opted out.',
  version_conflict: 'expectedVersion does not match; the response carries the current version. Re-read and retry.',
  field_not_writable: 'The field is controller-owned and cannot be written by the application.',
  workstation_decommissioned: 'The workstation is decommissioned and cannot be provisioned or changed again.',
  workstation_not_active: 'The workstation is not active.',
  did_not_available: 'The DID is not available (already reserved, assigned or quarantined).',
  did_not_eligible: 'The DID is not eligible for this use (provider status, capabilities or entitlements).',
  did_busy: 'Calls are live on the DID. Wait, or choose activeCalls=terminate where allowed.',
  did_not_assigned: 'The DID is not assigned to that workstation.',
  reservation_expired: 'The DID reservation expired.',
  entitlement_exceeded: 'The owner-set entitlement (counts, operators, regions) does not allow this.',
  self_service_disabled: 'The owner has not enabled this self-service function for the application.',
  capacity_exceeded: 'The channel pool of the application cannot cover the request.',
  cursor_expired: 'The change-feed cursor is older than the retention window. Take a new snapshot.',
  ip_not_allowed: 'The client IP is not in the application allow-list.',
  webhook_host_not_allowed: 'The webhook host is not in the owner-approved host list.',
  operation_not_found: 'The operation does not exist for this application.',
  integration_version_unsupported: 'The X-Bizenly-Integration-Version value is not supported.',
  recording_disabled: 'Recording is disabled for this call or tenant.',
  recording_unreadable: 'The recording file cannot be read.',
  consent_prompt_missing: 'Recording needs a consent prompt that is not configured.',
  insufficient_storage: 'The server has no space left for recordings.',
};

type EventInfo = { when: string; data: string };
/** Fields of the app-safe call view carried in `data` of every `call.*` event (see `bzGetCall`/`getCall`). */
export const CALL_VIEW_FIELDS = 'id, state, direction, from, to, did, tenantId, voiceAccountId, createdAt, ringingAt, answeredAt, endedAt, talkSeconds, endReason, metadata';
const CALL_DATA = `The call view (${CALL_VIEW_FIELDS})`;
export const EVENT_INFO: Record<(typeof WEBHOOK_EVENTS)[number], EventInfo> = {
  'call.incoming': { when: 'An inbound call arrived for the application.', data: CALL_DATA },
  'call.created': { when: 'An outbound or internal call was created.', data: CALL_DATA },
  'call.ringing': { when: 'The call is ringing (ring offer details in `ring`).', data: `${CALL_DATA}: ring` },
  'call.answered': { when: 'The call was answered.', data: `${CALL_DATA}: claim (when a device claimed it)` },
  'call.held': { when: 'A party was put on hold.', data: `${CALL_DATA}: legId` },
  'call.resumed': { when: 'A party was taken off hold.', data: `${CALL_DATA}: legId` },
  'call.transferred': { when: 'A transfer completed.', data: `${CALL_DATA}: legId, attended` },
  'call.merged': { when: 'Two calls were merged.', data: `${CALL_DATA}: mergedWith` },
  'call.consult_started': { when: 'An attended transfer started its consultation call.', data: `${CALL_DATA}: legId, target` },
  'call.transfer_failed': { when: 'A transfer failed.', data: `${CALL_DATA}: legId, reason, attended` },
  'call.parked': { when: 'A call was parked.', data: `${CALL_DATA}: legId, park.expiresAt` },
  'call.park_retrieved': { when: 'A parked call was retrieved.', data: `${CALL_DATA}: legId, ringback` },
  'call.park_timeout': { when: 'A parked call timed out.', data: `${CALL_DATA}: action` },
  'call.missed': { when: 'An inbound call ended unanswered.', data: CALL_DATA },
  'call.completed': { when: 'An answered call ended normally.', data: CALL_DATA },
  'call.failed': { when: 'The call failed or ended without being answered.', data: `${CALL_DATA}: reason` },
  'conference.participant.joined': { when: 'A participant joined a conference.', data: `${CALL_DATA}: legId` },
  'conference.participant.left': { when: 'A participant left a conference.', data: `${CALL_DATA}: legId` },
  'recording.started': { when: 'Recording started.', data: `${CALL_DATA}: recordingId` },
  'recording.completed': { when: 'Recording finished.', data: `${CALL_DATA}: recordingId, durationSeconds` },
  'transcript.ready': { when: 'An AI generated transcript is ready.', data: `${CALL_DATA}: transcriptId, source, aiGenerated, segmentCount` },
  'summary.ready': { when: 'An AI generated summary is ready.', data: `${CALL_DATA}: summaryId, transcriptId, aiGenerated` },
  'ai.started': { when: 'An AI agent took the call (legacy name, still emitted).', data: CALL_DATA },
  'ai.completed': { when: 'The AI agent finished (legacy name, still emitted).', data: CALL_DATA },
  'translation.started': { when: 'Real-time translation started.', data: `${CALL_DATA}: translationSessionId, languages` },
  'translation.completed': { when: 'Real-time translation ended.', data: `${CALL_DATA}: translationSessionId, endReason` },
  'channel.limit.reached': { when: 'A concurrency, capacity or per-second limit refused a call.', data: 'limit (and the call view when a call was refused)' },
  'trunk.status.changed': { when: 'Declared, NOT emitted: operator trunk identity and state are not exposed to applications (use the DID health fields and `did.degraded`/`did.restored`). Do not wait for it.', data: 'status (never sent)' },
  'call.claimed': { when: 'A device claimed an incoming call.', data: `${CALL_DATA}: claim` },
  'call.ring_cancelled': { when: 'The incoming call offer was cancelled (answered elsewhere, caller hung up, timeout).', data: `${CALL_DATA}: reason` },
  'call.reconnecting': { when: 'The answering device lost its connection and has a reconnect window.', data: `${CALL_DATA}: reconnect.deadline` },
  'call.reconnected': { when: 'The device reconnected.', data: `${CALL_DATA}: claim` },
  'voicemail.ready': { when: 'A voicemail was recorded.', data: 'voicemail (recordingId, durationSeconds, flowId)' },
  'callback.requested': { when: 'A caller asked for a callback from an IVR flow.', data: 'callback (id, flowId, node, number, dueAt)' },
  'whatsapp.call_permission.updated': { when: 'A WhatsApp user changed call permission.', data: 'connection and user permission state' },
  'whatsapp.connection.updated': { when: 'A WhatsApp calling connection changed state.', data: 'connection state' },
  'webhook.test': { when: 'You pressed "send test" or called the test route.', data: 'a small test object' },
  'integration.connected': { when: 'The integration HEALTH changed to connected (healthy), for example after an outage. It is not an activation event.', data: 'state, previous, reasons[], changedAt' },
  'integration.disconnected': { when: 'The integration HEALTH changed to disconnected (down, for example a runtime outage). The integration stays active; do not disable sync permanently on it.', data: 'state, previous, reasons[], changedAt' },
  'integration.degraded': { when: 'The integration HEALTH changed to degraded (webhook delivery, sync lag or runtime health).', data: 'state, previous, reasons[], changedAt' },
  'integration.resync.requested': { when: 'A resync was requested (by you or the owner). Re-read a snapshot.', data: 'requestedBy, operationId' },
  'workstation.provisioned': { when: 'A workstation was provisioned.', data: 'the workstation view' },
  'workstation.updated': { when: 'A workstation changed.', data: 'the workstation view' },
  'workstation.suspended': { when: 'A workstation was suspended.', data: 'the workstation view' },
  'workstation.reactivated': { when: 'A workstation was reactivated.', data: 'the workstation view' },
  'workstation.archived': { when: 'A workstation was archived.', data: 'the workstation view' },
  'workstation.decommissioned': { when: 'A workstation was decommissioned.', data: 'the workstation view' },
  'did.available': { when: 'A DID became available to the application.', data: 'DID view' },
  'did.reserved': { when: 'A DID was reserved.', data: 'reservationId, expiresAt' },
  'did.assigned': { when: 'A DID was assigned to a workstation.', data: 'workstationId, agencyId, tenantId' },
  'did.updated': { when: 'DID fields changed.', data: 'didId, number, changed' },
  'did.invalid': { when: 'A DID is invalid (provider status or hard configuration mismatch).', data: 'didId, failureClass, failureReason' },
  'did.degraded': { when: 'A DID is degraded.', data: 'didId, failureClass, failureReason' },
  'did.restored': { when: 'A DID recovered.', data: 'didId' },
  'did.replacement.completed': { when: 'A replace operation finished.', data: 'old and new DID ids, operationId' },
  'did.release.requested': { when: 'A release started.', data: 'didId, jobId' },
  'did.release.completed': { when: 'A release finished (or a DID was transferred away).', data: 'didId, number, reason, quarantineUntil' },
  'did.release.failed': { when: 'A release could not finish (for example live calls for too long).', data: 'didId, reason' },
  'did.quarantined': { when: 'A released DID entered quarantine.', data: 'didId, quarantineUntil' },
  'channel.allocated': { when: 'Channel allocation of a workstation changed.', data: 'channel allocation view' },
  'channel.released': { when: 'Channel allocation was released.', data: 'workstationId, channels' },
  'channel.usage.updated': { when: 'Channel use crossed a reporting threshold.', data: 'in-use counters' },
  'sip.endpoint.created': { when: 'A SIP endpoint was created.', data: 'endpoint view (never the password)' },
  'sip.endpoint.registered': { when: 'An endpoint of the application went from unregistered to registered, as seen in Asterisk (polled every 30 seconds, transitions only; the first observation after a controller restart is not announced).', data: 'endpointId, workstationId, extension, registered' },
  'sip.endpoint.unregistered': { when: 'An endpoint went from registered to unregistered (see `sip.endpoint.registered`).', data: 'endpointId, workstationId, extension, registered' },
  'sip.endpoint.revoked': { when: 'An endpoint was revoked.', data: 'endpointId, workstationId, reason' },
  'whatsapp.sip.provisioned': { when: 'WhatsApp calling was requested for a workstation.', data: 'accountId, workstationId, phoneNumberId, state' },
  'whatsapp.sip.activated': { when: 'The owner activated the WhatsApp calling connection in the panel (after a tested call); the account state becomes active.', data: 'accountId, workstationId' },
  'whatsapp.sip.failed': { when: 'WhatsApp calling verification failed.', data: 'accountId, workstationId, state, blockers' },
  'whatsapp.sip.disconnected': { when: 'WhatsApp calling was disconnected from routing.', data: 'accountId, workstationId' },
  'call.rejected': { when: 'A call was rejected (declined or refused by policy).', data: `${CALL_DATA}: reason` },
  'ivr.execution.started': { when: 'An IVR flow started on a call.', data: `${CALL_DATA}: ivr (flowId, version, entryDid)` },
  'ivr.execution.completed': { when: 'An IVR flow ended.', data: `${CALL_DATA}: ivr (flowId, version, outcome, durationMs)` },
  'ai.session.started': { when: 'An AI session started on a call.', data: CALL_DATA },
  'ai.session.completed': { when: 'An AI session ended.', data: CALL_DATA },
  'ai.session.failed': { when: 'An AI session failed.', data: CALL_DATA },
  'usage.updated': { when: 'Usage totals for a period changed.', data: 'period, from, to, usage' },
  'billing.adjusted': { when: 'The owner added a billing adjustment (credit or debit) on the PRICE side of this application. Adjustments of the cost side are internal and never sent. Re-rating of usage is reported by `usage.updated`.', data: 'entryId, period, currency, amountMicros (negative = credit)' },
  'billing.reconciled': { when: 'The daily billing reconciliation ran.', data: 'day, period, status, counts' },
};

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
export const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body.replace(/\n+$/, '')}\n\`\`\``;

export function table(head: string[], rows: string[][]): string {
  if (!rows.length) return '';
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n');
}

interface Row {
  name: string;
  type: string;
  required: boolean;
  description: string;
}

/** Generates documentation text from the live route registry and the OpenAPI document. */
export class Gen {
  private readonly byId = new Map<string, RouteSpec>();
  /** Every request body shown in a sample (a test parses each with the route's schema). */
  readonly sampleBodies: { id: string; body: unknown }[] = [];
  private readonly oaOps = new Map<string, { path: string; method: string; op: Json }>();

  constructor(
    readonly openapi: Json,
    readonly mode: DocMode,
    readonly version: { api: string; integration: string; supported: readonly string[] },
    readonly routes: readonly RouteSpec[] = ROUTES,
    /** Public API origin shown in samples and files (the controller's real host when known). */
    readonly baseUrl: string = DOC_BASE_URL,
  ) {
    for (const r of routes) this.byId.set(r.operationId, r);
    for (const [path, item] of Object.entries((openapi.paths as Record<string, Record<string, Json>>) ?? {})) {
      for (const [method, op] of Object.entries(item)) if (op && typeof op.operationId === 'string') this.oaOps.set(op.operationId, { path, method, op });
    }
  }

  route(id: string): RouteSpec {
    const r = this.byId.get(id);
    if (!r) throw new Error(`docs: unknown operationId ${id}`);
    return r;
  }
  /** `operationId` in backticks, checked against the registry. */
  op(id: string): string {
    this.route(id);
    return `\`${id}\``;
  }
  /** `METHOD /v1/path` in backticks, checked against the registry. */
  ep(id: string): string {
    const r = this.route(id);
    return `\`${r.method.toUpperCase()} /v1/${r.path.replace(/:([A-Za-z]+)/g, '{$1}')}\``;
  }
  fullPath(id: string): string {
    return `/v1/${this.route(id).path.replace(/:([A-Za-z]+)/g, '{$1}')}`;
  }
  /** Link to another page: a portal URL, or the package file that holds it. */
  link(page: string, text: string): string {
    if (this.mode === 'portal') return `[${text}](/docs/bizenly/${page === 'index' ? '' : page})`;
    const file = PAGE_FILE[page];
    if (!file) throw new Error(`docs: unknown page ${page}`);
    return `[${text}](${file})`;
  }

  // ---------------------------------------------------------------- tables
  routesTable(ids: string[]): string {
    return table(
      ['Operation', 'Request', 'Scope', 'Idempotent', 'What it does'],
      ids.map((id) => {
        const r = this.route(id);
        return [`\`${id}\``, this.ep(id), r.scope ? `\`${r.scope}\`` : 'none', r.idempotent ? 'yes' : 'no', r.summary];
      }),
    );
  }

  idsByTag(tag: string): string[] {
    return this.routes.filter((r) => r.tag === tag).map((r) => r.operationId);
  }

  scopesTable(names: string[]): string {
    return table(['Scope', 'Allows'], names.map((n) => [`\`${n}\``, (SCOPES as Record<string, string>)[n] ?? (() => { throw new Error(`docs: unknown scope ${n}`); })()]));
  }

  errorsTable(codes: readonly ErrorCode[]): string {
    return table(['Code', 'HTTP', 'Meaning'], codes.map((c) => [`\`${c}\``, String(ERROR_STATUS[c]), ERROR_MEANING[c]]));
  }
  allErrors(): string {
    return this.errorsTable(ERROR_CODES);
  }

  eventsTable(names: string[]): string {
    return table(
      ['Event', 'When', 'Data'],
      names.map((n) => {
        const info = EVENT_INFO[n as keyof typeof EVENT_INFO];
        if (!info) throw new Error(`docs: unknown event ${n}`);
        return [`\`${n}\``, info.when, info.data];
      }),
    );
  }

  // ---------------------------------------------------------------- schemas
  private deref(s: unknown, seen: string[] = []): Json {
    let cur = s as Json | undefined;
    for (let i = 0; i < 6 && cur && typeof cur.$ref === 'string'; i++) {
      const ref = cur.$ref as string;
      if (seen.includes(ref)) return {};
      seen.push(ref);
      let n: unknown = this.openapi;
      for (const part of ref.slice(2).split('/')) n = (n as Json | undefined)?.[part];
      cur = n as Json | undefined;
    }
    return cur ?? {};
  }

  private typeOf(s: Json): string {
    const options = (s.anyOf ?? s.oneOf) as Json[] | undefined;
    if (options) {
      const nonNull = options.filter((o) => o.type !== 'null').map((o) => this.typeOf(this.deref(o)));
      const nullable = options.some((o) => o.type === 'null');
      return `${nonNull.join(' or ') || 'null'}${nullable ? ' or null' : ''}`;
    }
    if (Array.isArray(s.enum)) return (s.enum as unknown[]).map((v) => JSON.stringify(v)).join(' | ');
    if ('const' in s) return JSON.stringify(s.const);
    let t = s.type;
    if (Array.isArray(t)) t = (t as string[]).filter((x) => x !== 'null').join(' or ') + ((t as string[]).includes('null') ? ' or null' : '');
    if (t === 'array') return `array of ${this.typeOf(this.deref(s.items))}`;
    const fmt = typeof s.format === 'string' ? ` (${s.format})` : '';
    const lim = [typeof s.minimum === 'number' ? `min ${s.minimum}` : '', typeof s.maximum === 'number' ? `max ${s.maximum}` : '', typeof s.maxLength === 'number' ? `max length ${s.maxLength}` : ''].filter(Boolean).join(', ');
    return `${String(t ?? 'object')}${fmt}${lim ? `, ${lim}` : ''}`;
  }

  private rows(schema: unknown, prefix: string, depth: number, out: Row[], seen: string[]): void {
    let s = this.deref(schema, [...seen]);
    const unionOpts = (s.anyOf ?? s.oneOf) as Json[] | undefined;
    if (unionOpts) {
      const nonNull = unionOpts.filter((o) => o.type !== 'null');
      if (nonNull.length === 1) s = this.deref(nonNull[0], [...seen]);
    }
    if (Array.isArray(s.allOf)) {
      for (const part of s.allOf) this.rows(part, prefix, depth, out, seen);
      return;
    }
    const props = s.properties as Record<string, Json> | undefined;
    if (!props) return;
    const required = new Set((s.required as string[] | undefined) ?? []);
    for (const [name, raw] of Object.entries(props)) {
      if (out.length >= 80) return;
      const ps = this.deref(raw, [...seen]);
      const path = `${prefix}${name}`;
      const desc = typeof raw.description === 'string' ? raw.description : typeof ps.description === 'string' ? ps.description : '';
      out.push({ name: path, type: this.typeOf(ps), required: required.has(name), description: desc });
      if (depth < 3) {
        const nested = ps.type === 'array' ? this.deref(ps.items, [...seen]) : ps;
        if (nested.properties || nested.allOf) this.rows(nested, `${path}${ps.type === 'array' ? '[]' : ''}.`, depth + 1, out, seen);
      }
    }
  }

  schemaTable(schema: unknown): string {
    const out: Row[] = [];
    this.rows(schema, '', 0, out, []);
    return table(['Field', 'Type', 'Required', 'Description'], out.map((r) => [`\`${r.name}\``, r.type, r.required ? 'yes' : 'no', r.description]));
  }

  private oa(id: string) {
    this.route(id);
    const o = this.oaOps.get(id);
    if (!o) throw new Error(`docs: ${id} missing from the OpenAPI document`);
    return o;
  }

  responseSchema(id: string): unknown {
    const r = this.route(id);
    const o = this.oa(id);
    return ((((o.op.responses as Json)[String(r.response.status)] as Json | undefined)?.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema;
  }

  bodyExample(id: string): unknown {
    const o = this.oa(id);
    const schema = ((((o.op.requestBody as Json | undefined)?.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema) ?? null;
    return schema ? exampleFromSchema(this.openapi, schema) : null;
  }

  // ---------------------------------------------------------------- endpoint reference
  reference(ids: string[], level = 3): string {
    const h = '#'.repeat(level);
    return ids.map((id) => this.referenceOne(id, h)).join('\n\n');
  }

  private referenceOne(id: string, h: string): string {
    const r = this.route(id);
    const o = this.oa(id);
    const parts: string[] = [];
    parts.push(`${h} \`${id}\``);
    parts.push(`${this.ep(id)}. Scope: ${r.scope ? `\`${r.scope}\`` : 'none (no token needed)'}. Idempotency: ${r.idempotent ? 'send an `Idempotency-Key` header (replayed for 24 hours)' : 'not used'}. Success: HTTP ${r.response.status}.`);
    parts.push(r.summary + (r.description ? `\n\n${r.description}` : ''));
    const params = ((o.op.parameters as Json[] | undefined) ?? []).filter((p) => p.name !== 'Idempotency-Key');
    for (const where of ['path', 'query'] as const) {
      const list = params.filter((p) => p.in === where);
      if (list.length) {
        parts.push(`**${where === 'path' ? 'Path' : 'Query'} parameters**`);
        parts.push(table(['Name', 'Type', 'Required', 'Description'], list.map((p) => [`\`${String(p.name)}\``, this.typeOf(this.deref(p.schema)), p.required ? 'yes' : 'no', typeof p.description === 'string' ? p.description : this.deref(p.schema).description?.toString() ?? ''])));
      }
    }
    const reqSchema = (((o.op.requestBody as Json | undefined)?.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema;
    if (reqSchema) {
      parts.push('**Request body**');
      parts.push(this.schemaTable(reqSchema) || '_No fields._');
      parts.push(fence('json', JSON.stringify(this.bodyExample(id), null, 2)));
    }
    const resSchema = ((((o.op.responses as Json)[String(r.response.status)] as Json | undefined)?.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema;
    if (resSchema) {
      parts.push(`**Response ${r.response.status}**`);
      parts.push(this.schemaTable(resSchema) || '_No fields._');
    }
    const codes = [...new Set<ErrorCode>([...r.errors, ...(r.body ? (['validation_failed'] as ErrorCode[]) : [])])];
    if (codes.length) {
      parts.push('**Errors**');
      parts.push(this.errorsTable(codes));
    }
    return parts.join('\n\n');
  }

  // ---------------------------------------------------------------- samples
  private urlFor(id: string, pathValues: Record<string, string> = {}): string {
    return this.route(id).path.replace(/:([A-Za-z]+)/g, (_m, n: string) => pathValues[n] ?? `<${n}>`);
  }

  curl(id: string, o: { body?: unknown; path?: Record<string, string>; query?: string } = {}): string {
    const r = this.route(id);
    const body = o.body !== undefined ? o.body : r.body ? this.bodyExample(id) : undefined;
    const lines = [`curl -sS -X ${r.method.toUpperCase()} "$BASE_URL/v1/${this.urlFor(id, o.path)}${o.query ? `?${o.query}` : ''}" \\`, '  -H "Authorization: Bearer $ACCESS_TOKEN" \\', `  -H "X-Bizenly-Integration-Version: ${this.version.integration}"${body !== undefined || r.idempotent ? ' \\' : ''}`];
    if (r.idempotent) lines[lines.length - 1] = `${lines[lines.length - 1]!.replace(/ \\$/, '')} \\`, lines.push(`  -H "Idempotency-Key: $(uuidgen)"${body !== undefined ? ' \\' : ''}`);
    if (body !== undefined) lines.push('  -H "Content-Type: application/json" \\', `  -d '${JSON.stringify(body)}'`);
    return fence('bash', lines.join('\n'));
  }

  ts(id: string, o: { body?: unknown; path?: Record<string, string>; query?: Record<string, unknown>; label?: string } = {}): string {
    const r = this.route(id);
    const body = o.body !== undefined ? o.body : r.body ? this.bodyExample(id) : undefined;
    const opts: string[] = [];
    if (o.query) opts.push(`query: ${JSON.stringify(o.query)}`);
    if (body !== undefined) opts.push(`body: ${JSON.stringify(body, null, 2).replace(/\n/g, '\n  ')}`);
    if (r.idempotent) opts.push('idempotencyKey: crypto.randomUUID()');
    const call = `await client.request('${r.method.toUpperCase()}', \`${this.urlFor(id, o.path).replace(/<([A-Za-z]+)>/g, '${$1}')}\`${opts.length ? `, {\n  ${opts.join(',\n  ')},\n}` : ''})`;
    return fence('ts', `// ${id}\nconst ${o.label ?? 'result'} = ${call};`);
  }

  dart(id: string, o: { body?: unknown; path?: Record<string, string>; query?: Record<string, unknown> } = {}): string {
    const r = this.route(id);
    const body = o.body !== undefined ? o.body : r.body ? this.bodyExample(id) : undefined;
    const opts: string[] = [];
    if (o.query) opts.push(`query: ${JSON.stringify(o.query)}`);
    if (body !== undefined) opts.push(`body: ${JSON.stringify(body)}`);
    if (r.idempotent) opts.push('idempotencyKey: uniqueKey');
    const call = `await client.request('${r.method.toUpperCase()}', '${this.urlFor(id, o.path).replace(/<([A-Za-z]+)>/g, '$${$1}')}'${opts.length ? `, ${opts.join(', ')}` : ''}`;
    return fence('dart', `// ${id}\nfinal result = ${call});`);
  }

  /** curl + TypeScript + Dart for one operation. */
  samples(id: string, o: { body?: unknown; path?: Record<string, string>; query?: Record<string, unknown> } = {}): string {
    if (this.route(id).body) {
      if (o.body === undefined) throw new Error(`docs: sample for ${id} needs an explicit body`);
      this.sampleBodies.push({ id, body: o.body });
    }
    const q = o.query ? Object.entries(o.query).map(([k, v]) => `${k}=${String(v)}`).join('&') : undefined;
    return [`**Example: ${id}**`, 'curl', this.curl(id, { ...o, query: q }), 'TypeScript (`sdk/typescript`, `BetaZenClient.request`)', this.ts(id, o), 'Dart / Flutter (`sdk/dart`, `BetaZenClient.request`)', this.dart(id, o)].join('\n\n');
  }
}
