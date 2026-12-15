import { z } from 'zod';

/** Kinds of application that consume the voice platform (blueprint §16, §17). */
export const APP_KINDS = ['bizenly', 'waapi', 'meta_whatsapp', 'custom'] as const;
export type AppKind = (typeof APP_KINDS)[number];

/** Every scope an application can be granted. Each /v1 endpoint requires one of these. */
export const SCOPES = {
  'calls:read': 'Read call state and call history',
  'calls:write': 'Originate calls',
  'calls:control': 'Answer, reject and control live calls',
  'numbers:read': 'List the DIDs assigned to the application',
  'recordings:read': 'Download recordings of the application\'s calls',
  'sip:endpoints': 'Create and rotate dedicated SIP/WebRTC endpoints',
  'meta:provision': 'Request WhatsApp Business Calling SIP configuration',
  'webhooks:manage': 'Manage the application\'s own webhook endpoints',
  'usage:read': 'Read channel usage and quotas',
  'tenants:read': 'List the application\'s tenants',
  'events:read': 'Receive events over the WebSocket stream',
  'webrtc:session': 'Get short-lived WebRTC signalling details and TURN credentials for a voice account',
  'devices:write': 'Register, list, rotate and revoke the application\'s call devices',
  // Phase 10
  'ivr:manage': 'Manage the application\'s IVR flows',
  'ai:manage': 'Manage the application\'s AI agents and translators',
  'ai:control': 'Start and stop AI and translation on the application\'s calls',
  'transcripts:read': 'Read transcripts and AI summaries of the application\'s calls',
  'numbers:route': 'Route the application\'s DIDs to its IVR flows or AI agents',
  'billing:read': 'Read the application\'s own usage charges and usage statements',
  'compliance:write': 'Add numbers to the application\'s own do-not-call list and look numbers up',
  // Phase 11
  'whatsapp:permissions': 'Request and read WhatsApp call permissions of the application\'s users',
  'tenants:provision': 'Create tenants for workstations the owner has mapped (Bizenly)',
  // 0.9.0 Bizenly deep integration
  'integration:read': 'Read integration capabilities, health, resources, entitlements, operations and the sync feed (Bizenly)',
  'workstations:manage': 'Create, update, suspend, reactivate, archive and decommission workstations (Bizenly)',
  'numbers:manage': 'Reserve, assign, transfer, release, verify and replace DIDs within the owner\'s entitlements (Bizenly)',
  'channels:manage': 'Allocate and release channel capacity of workstations within the owner\'s entitlements (Bizenly)',
} as const;
export type Scope = keyof typeof SCOPES;
export const SCOPE_NAMES = Object.keys(SCOPES) as [Scope, ...Scope[]];

export const DEFAULT_SCOPES: Record<AppKind, Scope[]> = {
  bizenly: ['calls:read', 'calls:write', 'calls:control', 'numbers:read', 'recordings:read', 'sip:endpoints', 'usage:read', 'tenants:read', 'events:read', 'webrtc:session', 'devices:write', 'tenants:provision', 'integration:read', 'workstations:manage', 'numbers:manage', 'channels:manage'], // Phase 11: + tenants:provision; 0.9.0: + integration:read, workstations:manage, numbers:manage, channels:manage
  waapi: ['calls:read', 'calls:write', 'calls:control', 'numbers:read', 'sip:endpoints', 'meta:provision', 'usage:read', 'tenants:read', 'events:read', 'webrtc:session', 'devices:write', 'whatsapp:permissions'], // Phase 11: + whatsapp:permissions
  meta_whatsapp: ['calls:read', 'calls:control', 'meta:provision', 'whatsapp:permissions', 'numbers:route'], // Phase 11: + whatsapp:permissions, numbers:route
  custom: ['calls:read'],
};

/** Webhook events (blueprint §20). `webhook.test` is sent by the "Send test" button. */
export const WEBHOOK_EVENTS = [
  'call.incoming',
  'call.created',
  'call.ringing',
  'call.answered',
  'call.held',
  'call.resumed',
  'call.transferred',
  'call.merged',
  // CALL-03: attended transfer and park
  'call.consult_started',
  'call.transfer_failed',
  'call.parked',
  'call.park_retrieved',
  'call.park_timeout',
  'call.missed',
  'call.completed',
  'call.failed',
  'conference.participant.joined',
  'conference.participant.left',
  'recording.started',
  'recording.completed',
  'transcript.ready',
  'summary.ready',
  'ai.started',
  'ai.completed',
  'translation.started',
  'translation.completed',
  'channel.limit.reached',
  'trunk.status.changed',
  'call.claimed',
  'call.ring_cancelled',
  'call.reconnecting',
  'call.reconnected',
  // Phase 11
  'voicemail.ready',
  'callback.requested',
  'whatsapp.call_permission.updated',
  'whatsapp.connection.updated',
  'webhook.test',
  // 0.9.0 Bizenly deep integration (design D11). Older names stay emitted (`ai.started` AND `ai.session.started`).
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
  'billing.adjusted',
] as const;

const id = (label: string) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(128)
    .regex(/^[A-Za-z0-9_.:-]+$/, `${label}: letters, digits and _ . : - only`);
const digits = (label: string) => z.string({ error: `${label} is required` }).trim().regex(/^\d{5,32}$/, `${label} must be the numeric ID from Meta`);
const fqdnLower = z
  .string({ error: 'Host is required' })
  .trim()
  .toLowerCase()
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Host must be a fully qualified hostname such as shop.agency.example');
const httpsUrl = z.string().trim().max(2048).url().refine((u) => u.startsWith('https://'), 'must start with https://');

/** Phase 11 cross-field rules of the Bizenly mapping: every workstation, agency and storefront appears once. */
function bizenlyMappingRules(
  m: { agencyId?: string; workstationIds: string[]; agencies: { agencyId: string; workstationIds: string[] }[]; storefronts: { host: string; workstationId: string }[] },
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  const add = (ws: string, path: (string | number)[]) => {
    if (seen.has(ws)) ctx.addIssue({ code: 'custom', path, message: `workstation ${ws} is listed more than once (a workstation belongs to exactly one agency)` });
    seen.add(ws);
  };
  m.workstationIds.forEach((w, i) => add(w, ['workstationIds', i]));
  const agencyIds = new Set<string>();
  if (m.agencyId) agencyIds.add(m.agencyId);
  m.agencies.forEach((a, i) => {
    if (agencyIds.has(a.agencyId)) ctx.addIssue({ code: 'custom', path: ['agencies', i, 'agencyId'], message: `agency ${a.agencyId} is listed more than once` });
    agencyIds.add(a.agencyId);
    a.workstationIds.forEach((w, j) => add(w, ['agencies', i, 'workstationIds', j]));
  });
  if (seen.size > 5000) ctx.addIssue({ code: 'custom', path: ['workstationIds'], message: 'at most 5000 workstations in total' });
  const hosts = new Set<string>();
  m.storefronts.forEach((s, i) => {
    if (!seen.has(s.workstationId)) ctx.addIssue({ code: 'custom', path: ['storefronts', i, 'workstationId'], message: `storefront ${s.host} points at workstation ${s.workstationId}, which is not mapped` });
    if (hosts.has(s.host)) ctx.addIssue({ code: 'custom', path: ['storefronts', i, 'host'], message: `storefront host ${s.host} is listed more than once` });
    hosts.add(s.host);
  });
}

/**
 * How an application's own identifiers map to this platform. Tenant identity is always taken
 * from this mapping (authenticated by the application's credential), never from a request body.
 */
export const MAPPING_SCHEMAS = {
  bizenly: z
    .object({
      bizenlyApplicationId: id('Bizenly application ID'),
      agencyId: id('Agency ID').optional(), // legacy: the agency of `workstationIds`
      workstationIds: z.array(id('Workstation ID')).max(500).default([]),
      // Phase 11: several agencies, and the storefront hostnames that belong to a workstation.
      agencies: z.array(z.object({ agencyId: id('Agency ID'), workstationIds: z.array(id('Workstation ID')).max(500) }).strict()).max(1000).default([]), // 0.9.0: 100 -> 1000 agencies (total workstations stays <= 5000)
      storefronts: z.array(z.object({ host: fqdnLower, workstationId: id('Workstation ID') }).strict()).max(2000).default([]),
      backendUrl: httpsUrl.optional(),
    })
    .strict()
    .superRefine(bizenlyMappingRules),
  waapi: z
    .object({
      waapiAccountId: id('WAapi account ID'),
      connectionType: z.enum(['qr_session', 'official_cloud_api']),
      wabaId: digits('WABA ID').optional(),
      phoneNumberId: digits('Phone number ID').optional(),
      backendUrl: httpsUrl.optional(),
    })
    .strict()
    .refine((m) => m.connectionType === 'qr_session' || (m.wabaId && m.phoneNumberId), {
      message: 'official Cloud API connections need the WABA ID and the phone number ID',
      path: ['phoneNumberId'],
    }),
  meta_whatsapp: z
    .object({
      wabaId: digits('WABA ID'),
      phoneNumberId: digits('Phone number ID'),
      businessNumber: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'business number in E.164 form, e.g. +9198XXXXXXXX'),
      callingDirection: z.enum(['inbound', 'outbound', 'both']),
    })
    .strict(),
  custom: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), z.string().max(500)).refine((r) => Object.keys(r).length <= 20, 'at most 20 fields'),
} as const;

export function parseMapping(kind: AppKind, raw: unknown): Record<string, unknown> {
  return MAPPING_SCHEMAS[kind].parse(raw ?? {}) as Record<string, unknown>;
}
