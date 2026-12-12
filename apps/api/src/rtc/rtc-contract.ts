import { z } from 'zod';
import type { ErrorCode, RouteSpec } from '../public-api/contract';

/**
 * The /v1 route of the WebRTC media layer. Builder B spreads WEBRTC_ROUTES into the route registry
 * (contract.ts imports this file; this file imports only types from contract.ts).
 */
const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });

export const WebrtcSessionInput = z.object({ voiceAccountId: uuid }).strict();

export const IceServerModel = z
  .object({ urls: z.array(z.string()), username: z.string().optional(), credential: z.string().optional() })
  .meta({ id: 'IceServer', description: 'One RTCIceServer entry. `username`/`credential` are short-lived TURN credentials; never log or store them.' });

export const WebrtcSessionModel = z
  .object({
    voiceAccountId: uuid,
    sip: z.object({
      wssUrl: z.string(),
      domain: z.string(),
      username: z.string(),
      extension: z.string(),
      certificateTrusted: z.boolean().describe('false while the server still uses its self-signed IP certificate: mobile clients should refuse to connect.'),
    }),
    iceServers: z.array(IceServerModel),
    iceTransportPolicy: z.enum(['all', 'relay']),
    expiresAt: stamp,
    ttlSeconds: z.number().int(),
    wsTicket: z
      .object({ ticket: z.string(), url: z.string(), expiresAt: stamp, ttlSeconds: z.number().int() })
      .describe('Single-use WebSocket ticket (about a minute): connect to `wsTicket.url`. Use POST /webrtc/ws-ticket for a fresh one on every reconnect.'),
  })
  .meta({ id: 'WebrtcSession', description: 'Signalling and ICE details for a WebRTC client. The SIP password is never returned: the device holds the voice-account credential the application delivered to it.' });

const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];

export const WEBRTC_ROUTES: RouteSpec[] = [
  {
    operationId: 'createWebrtcSession',
    method: 'post',
    path: 'webrtc/session',
    scope: 'webrtc:session',
    summary: 'Get short-lived WebRTC signalling details and TURN credentials for a voice account',
    description:
      'The voice account must be active, enabled, owned by the application, WebRTC-enabled and in a usable tenant. Credentials expire after `ttlSeconds` (owner setting); request a new session before they do. The response contains TURN credentials: it is never stored by idempotency and must not be logged.',
    tag: 'WebRTC',
    body: WebrtcSessionInput,
    response: { status: 200, schema: WebrtcSessionModel },
    errors: [...COMMON, 'validation_failed', 'not_found', 'tenant_disabled', 'tenant_not_mapped', 'voice_account_disabled', 'voice_account_not_ready', 'webrtc_unavailable' as ErrorCode],
    idempotent: false,
  },
];
