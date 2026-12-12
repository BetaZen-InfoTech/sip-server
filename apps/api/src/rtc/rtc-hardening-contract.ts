import { z } from 'zod';
import type { ErrorCode, RouteSpec } from '../public-api/contract';
import { WebrtcSessionInput } from './rtc-contract';

/**
 * Phase 13 (ADR-59): the WebSocket ticket. A ticket is single-use, valid for about a minute and checked by nginx before the
 * WebSocket upgrade reaches Asterisk. Connect with `?bzt=<ticket>` (the `url` already carries it).
 */
export const WsTicketModel = z
  .object({
    ticket: z.string().describe('Single-use secret. Never log it or store it.'),
    url: z.string().describe('The wss:// URL with the ticket already appended; connect to this URL.'),
    expiresAt: z.string().datetime({ offset: true }),
    ttlSeconds: z.number().int(),
  })
  .meta({ id: 'WsTicket', description: 'A single-use WebSocket ticket for the SIP WebRTC signalling connection. Request a new one before every (re)connect.' });

const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];

export const RTC_HARDENING_ROUTES: RouteSpec[] = [
  {
    operationId: 'createWebrtcWsTicket',
    method: 'post',
    path: 'webrtc/ws-ticket',
    scope: 'webrtc:session',
    summary: 'Get a single-use WebSocket ticket for a voice account',
    description:
      'Needed to open the SIP signalling WebSocket. The ticket works once, for about a minute (owner setting), and only while the voice account, its endpoint, the tenant and the application stay enabled. Request a fresh ticket for every connection attempt. The response is never stored by idempotency and must not be logged.',
    tag: 'WebRTC',
    body: WebrtcSessionInput,
    response: { status: 200, schema: WsTicketModel },
    errors: [...COMMON, 'validation_failed', 'not_found', 'tenant_disabled', 'tenant_not_mapped', 'voice_account_disabled', 'voice_account_not_ready', 'webrtc_unavailable' as ErrorCode],
    idempotent: false,
  },
];
