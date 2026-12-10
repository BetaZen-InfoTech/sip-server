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
} as const;
export type Scope = keyof typeof SCOPES;
export const SCOPE_NAMES = Object.keys(SCOPES) as [Scope, ...Scope[]];

export const DEFAULT_SCOPES: Record<AppKind, Scope[]> = {
  bizenly: ['calls:read', 'calls:write', 'calls:control', 'numbers:read', 'recordings:read', 'sip:endpoints', 'usage:read', 'tenants:read', 'events:read', 'webrtc:session', 'devices:write'],
  waapi: ['calls:read', 'calls:write', 'calls:control', 'numbers:read', 'sip:endpoints', 'meta:provision', 'usage:read', 'tenants:read', 'events:read', 'webrtc:session', 'devices:write'],
  meta_whatsapp: ['calls:read', 'calls:control', 'meta:provision'],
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
  'trunk.status.changed',
  'channel.limit.reached',
  'call.claimed',
  'call.ring_cancelled',
  'call.reconnecting',
  'call.reconnected',
  'webhook.test',
] as const;

const id = (label: string) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(128)
    .regex(/^[A-Za-z0-9_.:-]+$/, `${label}: letters, digits and _ . : - only`);
const digits = (label: string) => z.string({ error: `${label} is required` }).trim().regex(/^\d{5,32}$/, `${label} must be the numeric ID from Meta`);
const httpsUrl = z.string().trim().max(2048).url().refine((u) => u.startsWith('https://'), 'must start with https://');

/**
 * How an application's own identifiers map to this platform. Tenant identity is always taken
 * from this mapping (authenticated by the application's credential), never from a request body.
 */
export const MAPPING_SCHEMAS = {
  bizenly: z
    .object({
      bizenlyApplicationId: id('Bizenly application ID'),
      agencyId: id('Agency ID').optional(),
      workstationIds: z.array(id('Workstation ID')).max(500).default([]),
      backendUrl: httpsUrl.optional(),
    })
    .strict(),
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
