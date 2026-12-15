import { z } from 'zod';
import type { Scope } from '../apps/catalog';
import { LEG_ID_RE } from '../telephony/call-model';
import type { RouteSpec } from './contract';

/**
 * Common /v1 call control, recordings and call data (0.9.0, design D1). These routes are for every application kind:
 * the handlers (v1-call-control.controller.ts) go through CallControlService, which loads the call by
 * {_id, app_id}, applies the token binding and only then calls the call runtime. `import type` only from
 * contract.ts, so there is no import cycle; contract.ts spreads CALL_CONTROL_ROUTES into ROUTES.
 */
const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });
const legId = z.string().regex(LEG_ID_RE).describe('Leg id as returned by `listCallParticipants`.');
const Id = z.object({ id: uuid });
const LegParams = z.object({ id: uuid, legId: z.string().regex(LEG_ID_RE) });

/** A party of the call, named by its leg id or by the voice account that is on it (exactly one). */
const legShape = {
  legId: legId.optional(),
  voiceAccountId: uuid.optional().describe('The voice account whose leg is meant (a leg of another application, workstation or voice account is refused).'),
};
const oneLeg = (o: Record<string, unknown>) => (o.legId === undefined) !== (o.voiceAccountId === undefined);
const LEG_MESSAGE = 'send exactly one of legId and voiceAccountId';
const withLeg = <T extends z.ZodRawShape>(extra: T) => z.object({ ...legShape, ...extra }).strict().refine(oneLeg, { message: LEG_MESSAGE });

const LegBody = withLeg({});
const DtmfBody = withLeg({ digits: z.string().regex(/^[0-9*#A-D]{1,32}$/, 'digits 0-9 * # A-D, at most 32') });
const TransferBody = withLeg({ targetVoiceAccountId: uuid.describe('An internal voice account of the same application (the same workstation unless the owner allows calls between workstations).') });
const ParkBody = withLeg({ timeoutSeconds: z.number().int().min(1).max(3600).optional() });
const PlayBody = z.object({ url: z.string().url().max(2000).optional(), text: z.string().max(1000).optional(), ...legShape }).strict();
const ForwardBody = z.object({ targetVoiceAccountId: uuid }).strict();
const RetrieveBody = z.object({ targetVoiceAccountId: uuid }).strict();
const MergeBody = z.object({ otherCallId: uuid.describe('A second established call of the same application and workstation; its parties join this call and it ends.') }).strict();
const AddParticipantBody = z.object({ targetVoiceAccountId: uuid }).strict();
const ConferenceBody = z.object({ targetVoiceAccountIds: z.array(uuid).min(1).max(4) }).strict();
const Empty = z.object({}).strict();

const limit = z.coerce.number().int().min(1).max(200).default(50);
const RecordingsQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit,
  callId: uuid.optional(),
  tenantId: uuid.optional(),
  voiceAccountId: uuid.optional(),
  from: stamp.optional(),
  to: stamp.optional(),
  state: z.enum(['recording', 'paused', 'completed', 'failed', 'deleted']).optional(),
});
const EventsQuery = z.object({ cursor: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) });
const AudioQuery = z.object({ t: z.string().min(10).max(100), download: z.enum(['1', '0']).optional() });

export const CallControlOkModel = z.object({ ok: z.literal(true) }).meta({ id: 'CallControlOk' });

export const CallParticipantModel = z
  .object({
    legId: z.string(),
    role: z.enum(['caller', 'callee', 'participant', 'transfer_target']),
    kind: z.enum(['voice_account', 'external']).describe('`voice_account`: an internal phone of the application. `external`: a party reached through the operator (or WhatsApp).'),
    state: z.enum(['dialing', 'ringing', 'up', 'held', 'gone']),
    held: z.boolean(),
    muted: z.boolean(),
    voiceAccountId: uuid.nullable(),
    number: z.string().nullable(),
    joinedAt: stamp.nullable(),
    leftAt: stamp.nullable(),
  })
  .meta({ id: 'CallParticipant', description: 'One party (leg) of a call. Conference calls have more than two.' });
export const CallParticipantsModel = z
  .object({ callId: uuid, state: z.string(), conference: z.boolean(), items: z.array(CallParticipantModel) })
  .meta({ id: 'CallParticipants' });
export const CallConferenceModel = z
  .object({
    ok: z.literal(true),
    callId: uuid,
    added: z.array(z.object({ voiceAccountId: uuid, legId: z.string().nullable() })),
    failed: z.array(z.object({ voiceAccountId: uuid, code: z.string(), message: z.string() })),
  })
  .meta({ id: 'CallConference', description: 'Participants are added one after the other; the first one that fails stops the rest. A participant that was added is ringing, not yet connected.' });
export const AddedParticipantModel = z.object({ ok: z.literal(true), legId: z.string().nullable() }).meta({ id: 'AddedParticipant' });

export const CallEventModel = z
  .object({ seq: z.number().int(), at: stamp, type: z.string(), legId: z.string().nullable(), data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) })
  .meta({ id: 'CallEvent', description: 'One entry of the call timeline. Only fields that are safe for applications are shown.' });
export const CallEventsModel = z.object({ callId: uuid, items: z.array(CallEventModel), nextCursor: z.string().nullable() }).meta({ id: 'CallEvents' });
export const CallCdrModel = z
  .object({
    callId: uuid,
    state: z.string(),
    direction: z.enum(['inbound', 'outbound', 'internal']),
    from: z.string(),
    to: z.string(),
    did: z.string().nullable(),
    startedAt: stamp,
    answeredAt: stamp.nullable(),
    endedAt: stamp.nullable(),
    talkSeconds: z.number().int().nullable(),
    endReason: z.string().nullable(),
    hangupCause: z.number().int().nullable(),
    records: z.array(z.object({ start: stamp, answer: stamp.nullable(), end: stamp, durationSeconds: z.number().int(), billSeconds: z.number().int(), disposition: z.string(), source: z.string(), destination: z.string(), callerId: z.string() })),
  })
  .meta({ id: 'CallCdr', description: 'The call detail record of a call: the session figures and the telephony records ingested for it (empty until the call is over and the records arrived).' });
export const CallQualityModel = z
  .object({
    callId: uuid,
    timings: z.object({ setupSeconds: z.number().nullable(), ringSeconds: z.number().nullable(), talkSeconds: z.number().int().nullable() }),
    mediaQuality: z.enum(['measured', 'not_measured']),
    legs: z.array(
      z.object({
        legId: z.string(),
        samples: z.number().int(),
        poor: z.boolean(),
        last: z.object({ at: stamp, jitterMs: z.number().nullable(), lossPercent: z.number().nullable(), rttMs: z.number().nullable() }).nullable(),
        worst: z.object({ jitterMs: z.number().nullable(), lossPercent: z.number().nullable(), rttMs: z.number().nullable() }).nullable(),
      }),
    ),
  })
  .meta({ id: 'CallQuality', description: 'Timings of the call and the RTCP media quality samples the runtime collected per leg. `not_measured` when no samples exist (for example a call that never carried media).' });
export const CallSummaryModel = z
  .object({ callId: uuid, transcriptId: uuid, aiGenerated: z.literal(true), label: z.string(), language: z.string(), text: z.string(), createdAt: stamp })
  .meta({ id: 'CallSummary', description: 'The AI summary of a call. It is machine generated and may contain errors.' });

export const RecordingModel = z
  .object({
    id: uuid,
    callId: uuid,
    state: z.enum(['recording', 'paused', 'completed', 'failed', 'deleted']),
    format: z.literal('wav'),
    startedAt: stamp,
    endedAt: stamp.nullable(),
    durationSeconds: z.number().int().nullable(),
    sizeBytes: z.number().int().nullable(),
    sha256: z.string().nullable(),
    consent: z.object({ required: z.boolean(), announced: z.boolean() }),
    retentionUntil: stamp.nullable(),
    startedBy: z.enum(['policy', 'api']),
    track: z.object({ role: z.enum(['original', 'translated']), party: z.enum(['party', 'agent']), lang: z.string().nullable() }).nullable(),
  })
  .meta({ id: 'Recording', description: 'A recording of one of the application\'s calls.' });
export const RecordingAccessModel = z
  .object({ url: z.string(), expiresAt: stamp, expiresInSeconds: z.number().int(), method: z.literal('GET') })
  .meta({ id: 'RecordingAccess', description: 'A short-lived URL for one recording of one call. Open it with a plain GET (no Authorization header); it stops working at `expiresAt`. Never store or log it.' });
export const RecordingControlModel = z
  .object({ ok: z.literal(true), recording: z.object({ id: uuid, state: z.enum(['recording', 'paused', 'completed', 'failed', 'deleted']) }).nullable() })
  .meta({ id: 'RecordingControl' });

const COMMON = ['invalid_token', 'insufficient_scope', 'rate_limited'];
const e = (...extra: string[]) => [...COMMON, ...extra] as unknown as RouteSpec['errors'];
const scope = (s: string) => s as Scope;
const CMD = ['not_found', 'call_state_changed', 'conflict', 'validation_failed', 'runtime_unavailable', 'mode_conflict', 'capability_not_supported', 'idempotency_key_reused', 'idempotency_in_progress'];
const TARGET = ['voice_account_not_ready', 'endpoint_offline', 'destination_not_allowed'];
const REC = ['recording_disabled', 'insufficient_storage', 'consent_prompt_missing', 'media_unavailable'];

const cmd = (operationId: string, path: string, summary: string, description: string, body: z.ZodType, extra: string[] = [], response: z.ZodType = CallControlOkModel): RouteSpec => ({
  operationId,
  method: 'post',
  path,
  scope: scope('calls:control'),
  summary,
  description,
  tag: 'Calls',
  params: Id,
  body,
  response: { status: 200, schema: response },
  errors: e(...CMD, ...extra),
  idempotent: true,
});

export const CALL_CONTROL_ROUTES: readonly RouteSpec[] = [
  cmd('holdCall', 'calls/:id/hold', 'Put one party of a call on hold', 'The named party hears music on hold; the others keep talking. The call must be established. Not available while an attended transfer or park is open.', LegBody),
  cmd('resumeCall', 'calls/:id/resume', 'Take a party off hold', 'The reverse of `holdCall`. Taking a party off hold that is not on hold is not an error.', LegBody),
  cmd('muteCall', 'calls/:id/mute', 'Mute one party of a call', 'The audio coming from the named party is not heard by the others.', LegBody),
  cmd('unmuteCall', 'calls/:id/unmute', 'Unmute one party of a call', 'The reverse of `muteCall`.', LegBody),
  cmd('sendCallDtmf', 'calls/:id/dtmf', 'Send DTMF digits to a party', 'Digits 0-9, `*`, `#`, A-D (at most 32). Not available on WhatsApp calls.', DtmfBody),
  cmd('playCallAudio', 'calls/:id/play', 'Play audio into a call', 'The call runtime has no safe playback command for human calls: this route authenticates and checks the call, then answers 422 `capability_not_supported`. Prompts are played by IVR flows and AI agents (see the IVR and AI routes).', PlayBody),
  cmd('transferCall', 'calls/:id/transfer', 'Blind transfer a party to an internal voice account', 'The named leg is replaced by the target, which is rung at once; the other party stays on the same call (one call session throughout). Only internal voice accounts of the application can be targets (never an external number). Not available on WhatsApp calls.', TransferBody, TARGET),
  cmd('startAttendedTransfer', 'calls/:id/transfer/attended', 'Start an attended transfer', 'The other party is put on hold and the named leg talks to the target first. Finish with `completeAttendedTransfer` or `cancelAttendedTransfer`. The call must be established with exactly two connected parties.', TransferBody, TARGET),
  cmd('completeAttendedTransfer', 'calls/:id/transfer/complete', 'Complete an attended transfer', 'Connects the held party to the target and drops the transferring leg. The target must have answered.', Empty),
  cmd('cancelAttendedTransfer', 'calls/:id/transfer/cancel', 'Cancel an attended transfer', 'Drops the target and returns the transferring leg to the held party.', Empty),
  cmd('forwardCall', 'calls/:id/forward', 'Forward an inbound call to an internal voice account', 'A blind transfer of the answering party of an inbound call that is already established. Forwarding while the call is still ringing is not supported by the call runtime and answers 422 `capability_not_supported`; route the DID instead. Not available on WhatsApp calls.', ForwardBody, TARGET),
  cmd('parkCall', 'calls/:id/park', 'Park a call', 'The other party waits on hold music and the named leg leaves; retrieve it with `retrieveCall`. When the time is up the parking phone is rung back once, then the call ends.', ParkBody),
  cmd('retrieveCall', 'calls/:id/retrieve', 'Retrieve a parked call', 'Rings an internal voice account to take the parked call.', RetrieveBody, TARGET),
  cmd('mergeCalls', 'calls/:id/merge', 'Merge two calls into one conference', 'The parties of `otherCallId` join this call and the other call ends. Both calls must be established, belong to the application and the same workstation, and be human calls.', MergeBody),
  cmd('createCallConference', 'calls/:id/conference', 'Turn a call into a conference', 'A conference is a call with more than two parties: the listed internal voice accounts are rung and join one after the other (the response lists which were added and which failed). At most 4 per request, at most the runtime leg limit per call.', ConferenceBody, TARGET, CallConferenceModel),
  cmd('addCallParticipant', 'calls/:id/participants', 'Add a participant to a call', 'Rings an internal voice account that joins the call (a conference with three or more parties). Not available on WhatsApp calls.', AddParticipantBody, TARGET, AddedParticipantModel),
  {
    operationId: 'removeCallParticipant',
    method: 'post',
    path: 'calls/:id/participants/:legId/remove',
    scope: scope('calls:control'),
    summary: 'Remove a participant from a call',
    description: 'Only parties that were added as participants (not the original caller or callee) can be removed this way; to end the call use `hangupCall`.',
    tag: 'Calls',
    params: LegParams,
    body: Empty,
    response: { status: 200, schema: CallControlOkModel },
    errors: e(...CMD),
    idempotent: true,
  },
  {
    operationId: 'listCallParticipants',
    method: 'get',
    path: 'calls/:id/participants',
    scope: scope('calls:read'),
    summary: 'The parties of a call',
    description: 'Every leg of the call with its state; also the list of a conference. Leg ids are what the control routes take.',
    tag: 'Calls',
    params: Id,
    response: { status: 200, schema: CallParticipantsModel },
    errors: e('not_found'),
    idempotent: false,
  },
  {
    operationId: 'getCallEvents',
    method: 'get',
    path: 'calls/:id/events',
    scope: scope('calls:read'),
    summary: 'The timeline of a call',
    tag: 'Calls',
    params: Id,
    query: EventsQuery,
    response: { status: 200, schema: CallEventsModel },
    errors: e('not_found', 'validation_failed'),
    idempotent: false,
  },
  {
    operationId: 'getCallCdr',
    method: 'get',
    path: 'calls/:id/cdr',
    scope: scope('calls:read'),
    summary: 'The call detail record of a call',
    tag: 'Calls',
    params: Id,
    response: { status: 200, schema: CallCdrModel },
    errors: e('not_found'),
    idempotent: false,
  },
  {
    operationId: 'getCallQuality',
    method: 'get',
    path: 'calls/:id/quality',
    scope: scope('calls:read'),
    summary: 'Timings and media quality samples of a call',
    tag: 'Calls',
    params: Id,
    response: { status: 200, schema: CallQualityModel },
    errors: e('not_found'),
    idempotent: false,
  },
  {
    operationId: 'getCallSummary',
    method: 'get',
    path: 'calls/:id/summary',
    scope: scope('transcripts:read'),
    summary: 'The AI summary of a call',
    description: 'Only when the owner enabled transcript access for the application and a summary exists (`transcript_not_available` otherwise). The summary is AI generated.',
    tag: 'Calls',
    params: Id,
    response: { status: 200, schema: CallSummaryModel },
    errors: e('not_found', 'transcript_not_available'),
    idempotent: false,
  },
  // ---- recordings of a live call
  ...(['start', 'pause', 'resume', 'stop'] as const).map(
    (a): RouteSpec => ({
      operationId: `${a}CallRecording`,
      method: 'post',
      path: `calls/:id/recording/${a}`,
      scope: scope('calls:control'),
      summary: `${a[0]!.toUpperCase()}${a.slice(1)} the recording of a call`,
      description:
        a === 'start'
          ? 'Starts recording the call. Honours the owner\'s recording policy (refused when recording is off), the recording notice (consent announcement) and the free disk space.'
          : a === 'stop'
            ? 'Stops the recording; the file becomes available as a completed recording shortly after.'
            : a === 'pause'
              ? 'Pauses the running recording.'
              : 'Resumes a paused recording.',
      tag: 'Recordings',
      params: Id,
      body: Empty,
      response: { status: 200, schema: RecordingControlModel },
      errors: e(...CMD, ...(a === 'start' ? REC : [])),
      idempotent: true,
    }),
  ),
  // ---- stored recordings
  {
    operationId: 'listRecordings',
    method: 'get',
    path: 'recordings',
    scope: scope('recordings:read'),
    summary: 'List the recordings of the application\'s calls',
    description: 'Only recordings of calls that belong to the application (and, for a bound token, to its workstation or voice account).',
    tag: 'Recordings',
    query: RecordingsQuery,
    response: { status: 200, schema: z.object({ items: z.array(RecordingModel), nextCursor: z.string().nullable() }) },
    errors: e('validation_failed'),
    idempotent: false,
  },
  {
    operationId: 'getRecording',
    method: 'get',
    path: 'recordings/:id',
    scope: scope('recordings:read'),
    summary: 'Get one recording',
    tag: 'Recordings',
    params: Id,
    response: { status: 200, schema: RecordingModel },
    errors: e('not_found'),
    idempotent: false,
  },
  {
    operationId: 'createRecordingAccess',
    method: 'post',
    path: 'recordings/:id/access',
    scope: scope('recordings:read'),
    summary: 'Get a short-lived URL to play or download a recording',
    description: 'The URL is valid for a few minutes, only for this recording, and is bound to the application and workstation of the call. It supports range requests. Every issue and every download is audited. The response contains a secret URL: it is never stored for idempotent replays.',
    tag: 'Recordings',
    params: Id,
    body: Empty,
    response: { status: 200, schema: RecordingAccessModel },
    errors: e('not_found', 'conflict', 'recording_unreadable'),
    idempotent: false,
  },
  {
    operationId: 'getRecordingAudio',
    method: 'get',
    path: 'recordings/:id/audio',
    scope: null,
    summary: 'Recording audio (the URL of createRecordingAccess)',
    description: 'No Authorization header: the signed token `t` of the access URL is the credential. Answers `audio/wav` (200, or 206 for a range) instead of JSON. Query `download=1` sends it as an attachment.',
    tag: 'Recordings',
    params: Id,
    query: AudioQuery,
    response: { status: 200, schema: z.string().describe('audio/wav bytes') },
    errors: ['not_found', 'conflict', 'recording_unreadable', 'rate_limited'] as unknown as RouteSpec['errors'],
    idempotent: false,
  },
];
