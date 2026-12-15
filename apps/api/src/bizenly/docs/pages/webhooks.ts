import { ATTEMPT_HEADER, PREVIOUS_SIGNATURE_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../../../apps/webhook.service';
import { EVENT_SCHEMA_VERSION } from '../../../apps/contracts';
import { WEBHOOK_EVENTS } from '../../../apps/catalog';
import { DEFAULT_BACKOFF } from '../../../events/backoff';
import { WEBSOCKET_SPEC } from '../../../public-api/contract';
import { fence, table, type Gen } from './gen';

export const WEBHOOK_OPS = ['bzCreateWebhook', 'bzListWebhooks', 'bzTestWebhook', 'bzListWebhookDeliveries', 'bzRedeliverWebhook', 'bzDisableWebhook', 'listWebhooks'];

const GROUPS: { title: string; match: (e: string) => boolean }[] = [
  { title: 'Calls', match: (e) => e.startsWith('call.') || e.startsWith('conference.') || e === 'voicemail.ready' || e === 'callback.requested' },
  { title: 'Recording, transcripts and AI', match: (e) => e.startsWith('recording.') || e.startsWith('transcript.') || e.startsWith('summary.') || e.startsWith('ai.') || e.startsWith('translation.') || e.startsWith('ivr.') },
  { title: 'Integration and workstations', match: (e) => e.startsWith('integration.') || e.startsWith('workstation.') },
  { title: 'Numbers (DIDs)', match: (e) => e.startsWith('did.') },
  { title: 'Channels, SIP endpoints and WhatsApp', match: (e) => e.startsWith('channel.') || e.startsWith('sip.') || e.startsWith('whatsapp.') || e === 'trunk.status.changed' },
  { title: 'Usage and testing', match: (e) => e === 'usage.updated' || e === 'billing.reconciled' || e === 'webhook.test' },
];

export function pageWebhooks(g: Gen): string {
  const names = [...WEBHOOK_EVENTS] as string[];
  const grouped = new Set<string>();
  const sections = GROUPS.map((grp) => {
    const list = names.filter((e) => grp.match(e) && !grouped.has(e));
    list.forEach((e) => grouped.add(e));
    return `### ${grp.title}\n\n${g.eventsTable(list)}`;
  });
  const rest = names.filter((e) => !grouped.has(e));
  if (rest.length) sections.push(`### Other\n\n${g.eventsTable(rest)}`);
  return `# Webhooks

${g.routesTable(WEBHOOK_OPS)}

The controller sends a signed HTTPS POST to each registered endpoint for every event the endpoint subscribed to. The owner can register endpoints in the panel; when the owner enabled self-service, Bizenly registers its own with ${g.ep('bzCreateWebhook')} (the host must be on the owner's allowed host list, \`webhook_host_not_allowed\` otherwise, and must resolve to a public address).

## Envelope

${table(
  ['Field', 'Type', 'Description'],
  [
    ['eventId', 'string', 'Unique id of the event. The same id on every retry: deduplicate on it.'],
    ['event', 'string', 'The event name (table below).'],
    ['timestamp', 'string', 'When the event happened (ISO time).'],
    ['schemaVersion', 'number', `Always ${EVENT_SCHEMA_VERSION}. New fields are only ever added.`],
    ['sequence', 'number', 'Per-application increasing sequence, for ordering.'],
    ['applicationId', 'string', 'Your application.'],
    ['tenantId', 'string or null', 'The tenant (workstation) the event concerns.'],
    ['data', 'object', 'Event specific payload (see the table of events).'],
    ['workstationId', 'string, optional', 'Your workstation id, when the event concerns one workstation. Absent otherwise.'],
    ['agencyId', 'string, optional', 'Your agency id, when known. Absent otherwise.'],
    ['resource', 'object, optional', '`{ type, id, version }` of the changed resource. Ignore a delivery whose version is older than what you hold.'],
    ['correlationId', 'string, optional', 'Copied from the call metadata of the request that started the call.'],
  ],
)}

Optional fields are absent (never null) when not set. Unknown fields must be ignored.

${fence('json', JSON.stringify({ eventId: 'evt_00000000-0000-4000-8000-000000000001', event: 'did.assigned', timestamp: '2026-12-01T10:00:00.000Z', schemaVersion: 1, sequence: 42, applicationId: '<applicationId>', tenantId: '<tenantId>', data: { workstationId: 'ws-1001', agencyId: 'agency-01', tenantId: '<tenantId>' }, workstationId: 'ws-1001', agencyId: 'agency-01', resource: { type: 'did', id: '<didId>', version: 3 } }, null, 2))}

## Request headers

${table(
  ['Header', 'Meaning'],
  [
    [`\`${SIGNATURE_HEADER}\``, 'v1= followed by the hex HMAC-SHA256 of `<timestamp>.<raw body>` with the endpoint secret.'],
    [`\`${PREVIOUS_SIGNATURE_HEADER}\``, 'Same, with the previous secret; present for a while after the owner rotated the secret, so both secrets verify during rotation.'],
    [`\`${TIMESTAMP_HEADER}\``, 'Unix time in seconds when this attempt was signed.'],
    [`\`${ATTEMPT_HEADER}\``, 'Attempt number, starting at 1.'],
    ['`X-BetaZen-Event`', 'The event name.'],
    ['`X-BetaZen-Delivery`', 'The event id (same as `eventId`).'],
  ],
)}

## Verify a signature

1. Read the **raw** request body bytes. Do not parse and re-serialise.
2. Reject the request when \`${TIMESTAMP_HEADER}\` differs from your clock by more than 5 minutes (replay protection).
3. Compute \`v1=\` + hex(HMAC-SHA256(secret, timestamp + "." + rawBody)) for the current secret (and the previous secret while you hold two).
4. Compare with \`${SIGNATURE_HEADER}\` (and \`${PREVIOUS_SIGNATURE_HEADER}\` when present) in constant time. Any match is valid.
5. Only then parse the JSON, deduplicate on \`eventId\`, store, and answer with a 2xx within a few seconds. Do the real work after answering.

TypeScript (\`sdk/typescript\`, \`verifyWebhook\` throws \`WebhookVerificationError\` when invalid):

${fence('ts', `import { verifyWebhook } from './sdk/typescript/src/index.ts';

app.post('/hooks/sip', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = verifyWebhook({
      rawBody: req.body, // Buffer, the exact bytes
      headers: req.headers,
      secrets: [process.env.SIP_WEBHOOK_SECRET!, process.env.SIP_WEBHOOK_SECRET_PREVIOUS].filter(Boolean) as string[],
    });
  } catch {
    return res.sendStatus(400);
  }
  queue.enqueue(event.eventId, event); // idempotent by eventId
  res.sendStatus(204);
});`)}

Dart (\`sdk/dart\`, \`verifyWebhook\` throws \`WebhookVerificationException\`):

${fence('dart', `import 'package:betazen_sip/betazen_sip.dart';

final envelope = verifyWebhook(
  rawBody: rawBodyString, // the exact received text
  headers: requestHeaders, // Map<String, String>
  secrets: [currentSecret],
);`)}

## Delivery and retries

A delivery succeeds on any 2xx answer. Anything else (or no answer within 30 seconds) is retried with exponential backoff and jitter: the first retry after about ${DEFAULT_BACKOFF.baseMs / 1000} seconds, doubling up to ${DEFAULT_BACKOFF.capMs / 60_000} minutes, for at most 15 attempts. A \`410 Gone\` answer, a blocked address or an exhausted delivery makes the delivery dead. Dead deliveries can be sent again with ${g.ep('bzRedeliverWebhook')} (one \`eventId\`, or everything dead since a time); the redelivered event keeps its \`eventId\`. Inspect attempts with ${g.ep('bzListWebhookDeliveries')}. ${g.ep('bzTestWebhook')} sends a signed \`webhook.test\` event.

Order is not guaranteed across retries: use \`sequence\` and \`resource.version\`. The WebSocket stream below delivers the same envelopes in order.

## WebSocket event stream

The same envelopes are available over a WebSocket at \`${WEBSOCKET_SPEC.path}\` (scope \`${WEBSOCKET_SPEC.scope}\`). Authentication: \`${WEBSOCKET_SPEC.auth}\`. Query: ${Object.entries(WEBSOCKET_SPEC.query).map(([k, v]) => `\`${k}\` (${v})`).join('; ')}. Frames: ${Object.keys(WEBSOCKET_SPEC.frames).map((f) => `\`${f}\``).join(', ')}. Close codes: ${Object.entries(WEBSOCKET_SPEC.closeCodes).map(([c, m]) => `${c} ${m}`).join('; ')}.

## Events

Old event names stay available next to the new ones (for example \`ai.started\` and \`ai.session.started\`); subscribe to what you handle.

${sections.join('\n\n')}

## Reference

${g.reference(['bzCreateWebhook', 'bzListWebhooks', 'bzTestWebhook', 'bzListWebhookDeliveries', 'bzRedeliverWebhook', 'bzDisableWebhook'])}
`;
}
