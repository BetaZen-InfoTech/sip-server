import { PH, table, type Gen } from './gen';

export const IVR_OPS = ['listIvrFlows', 'createIvrFlow', 'getIvrFlow', 'updateIvrFlowDraft', 'publishIvrFlow', 'rollbackIvrFlow', 'listDidRoutes', 'setDidRoute'];
export const AI_OPS = ['listAiAgents', 'createAiAgent', 'listAiDisclosureTemplates', 'getAiAgent', 'updateAiAgentDraft', 'publishAiAgent', 'startCallAi', 'stopCallAi', 'getCallTranscript', 'getCallSummary'];
export const TRANSLATION_OPS = ['createAiAgent', 'publishAiAgent', 'startCallTranslation', 'stopCallTranslation', 'getCallTranscript'];
export const INCOMING_OPS = ['answerCall', 'rejectCall', 'rejoinCall', 'getCallRing', 'getCall', 'activeCalls'];
export const MOBILE_OPS = ['registerDevice', 'listDevices', 'getDevice', 'updateDeviceToken', 'revokeDevice', 'createWebrtcSession', 'createWebrtcWsTicket'];
export const CALL_CONTROL_OPS = [
  'createCall', 'hangupCall', 'holdCall', 'resumeCall', 'muteCall', 'unmuteCall', 'sendCallDtmf', 'playCallAudio', 'transferCall', 'startAttendedTransfer', 'completeAttendedTransfer', 'cancelAttendedTransfer', 'forwardCall', 'parkCall', 'retrieveCall', 'mergeCalls', 'createCallConference', 'addCallParticipant', 'removeCallParticipant', 'listCallParticipants', 'getCallEvents', 'getCallCdr', 'getCallQuality', 'getCallSummary', 'startCallRecording', 'pauseCallRecording', 'resumeCallRecording', 'stopCallRecording', 'listRecordings', 'getRecording', 'createRecordingAccess', 'getRecordingAudio', 'listCalls', 'getCall',
];

const FLOW = { name: 'Main menu', languages: ['en', 'hi'], defaultLanguage: 'en' };

export function pageIvr(g: Gen): string {
  return `# IVR integration

IVR flows are common \`/v1\` routes (they are the same for every application kind). Bizenly builds and publishes flows for a workstation's tenant and routes the workstation's numbers to them.

${g.routesTable(IVR_OPS)}

## Procedure

1. Create a flow draft with ${g.ep('createIvrFlow')} (name, languages, default language, optional prompts; pass \`tenantId\` of the workstation so the flow belongs to it).
2. Save the graph and text prompts with ${g.ep('updateIvrFlowDraft')}. Send the \`draftRev\` you last read; a stale revision answers \`draft_conflict\`. An invalid graph answers \`graph_invalid\` with the problems listed.
3. Publish with ${g.ep('publishIvrFlow')}. Every publish is a new immutable version; roll back with ${g.ep('rollbackIvrFlow')}.
4. Route a number to the flow with ${g.ep('setDidRoute')} (scope \`numbers:route\`). The number must be assigned to your application (and, with a bound token, to the bound workstation). Check the result with ${g.ep('listDidRoutes')}.
5. Follow executions through the events \`ivr.execution.started\` and \`ivr.execution.completed\`; voicemail and callback outcomes arrive as \`voicemail.ready\` and \`callback.requested\`.

Rules: audio prompts are managed by the owner; applications send text prompts that the controller speaks with the configured provider. An unpublished flow cannot be routed (\`flow_not_published\`). Routing a number of another workstation or application answers \`not_found\` or \`binding_mismatch\`.

${g.samples('createIvrFlow', { body: FLOW })}

${g.samples('setDidRoute', { body: { did: PH.e164, target: { kind: 'ivr', flowId: PH.uuid } } })}

## Reference

${g.reference(IVR_OPS)}
`;
}

export function pageAiCalling(g: Gen): string {
  return `# AI calling integration

AI agents are common \`/v1\` routes. An agent is configured as a draft, published as an immutable version and then started on a live call, or used as the target of a number.

${g.routesTable(AI_OPS)}

## Procedure

1. ${g.ep('listAiDisclosureTemplates')}: AI disclosure text must come from an owner-approved template (\`disclosure_not_approved\` otherwise).
2. ${g.ep('createAiAgent')} with kind \`voice_agent\`; configure it with ${g.ep('updateAiAgentDraft')}; publish with ${g.ep('publishAiAgent')}.
3. Start it on a call with ${g.ep('startCallAi')} (\`agentLeg\` decides whether the human agent leaves or stays) or route a number to it with ${g.ep('setDidRoute')} using target kind \`ai_agent\`. An outbound call can start with the AI by using ${g.ep('createCall')} with mode \`ai_agent\`.
4. Stop it, optionally handing over to a human, with ${g.ep('stopCallAi')}.
5. Read ${g.ep('getCallTranscript')} and ${g.ep('getCallSummary')} afterwards. Transcripts and summaries are AI generated and marked so (\`aiGenerated\`).

Limits and refusals: the owner controls the AI provider keys, allowed providers, budgets and per-workstation AI session limits. Expect \`ai_disabled\`, \`provider_key_missing\`, \`provider_not_allowed\`, \`ai_budget_exceeded\`, \`ai_capacity\`, \`mode_conflict\` and \`compliance_ack_required\`. Events: \`ai.session.started\`, \`ai.session.completed\`, \`ai.session.failed\` (the older \`ai.started\` and \`ai.completed\` are still sent).

${g.samples('createAiAgent', { body: { kind: 'voice_agent', name: 'Front desk assistant' } })}

${g.samples('startCallAi', { path: { id: '<callId>' }, body: { agentId: PH.uuid, agentLeg: 'leave', language: 'en' } })}

## Reference

${g.reference(AI_OPS)}
`;
}

export function pageTranslation(g: Gen): string {
  return `# Real-time translation

Translation connects two parties who speak different languages. It is configured as an AI agent of kind \`translator\` and started on a call between the agent and the other party.

${g.routesTable(TRANSLATION_OPS)}

1. Create a translator with ${g.ep('createAiAgent')} (kind \`translator\`), configure the draft and publish it (${g.ep('publishAiAgent')}).
2. List the legs of the call with ${g.ep('listCallParticipants')} to find the agent leg id (and the party leg id).
3. Start with ${g.ep('startCallTranslation')}; stop with ${g.ep('stopCallTranslation')}.
4. Events: \`translation.started\`, \`translation.completed\`. The transcript is available through ${g.ep('getCallTranscript')}.

The owner's AI limits apply (translation sessions per workstation, budgets, allowed providers). A call can run in one voice mode at a time (\`mode_conflict\`).

${g.samples('startCallTranslation', { path: { id: '<callId>' }, body: { translatorId: PH.uuid, agentLegId: 'leg-agent' } })}

## Reference

${g.reference(['startCallTranslation', 'stopCallTranslation'])}
`;
}

export function pageIncoming(g: Gen): string {
  return `# Incoming calls

One call keeps one id (\`callId\`) from the first ring to the CDR.

\`\`\`
 Caller -> operator or Meta -> SIP Controller
     number identified -> workstation resolved -> routing decided
          |
          +--> webhook call.incoming  (signed, retried)  --> Bizenly backend
                                                              |
                         push (FCM / APNs) to the agent's device <--+
                                                              |
     device opens the call screen -> answerCall (first answer wins)
          |
     MediaSession (join token, TURN) -> device joins over WebRTC / SIP WSS
          |
     audio bridged -> call.answered -> ... -> call.completed
          |
     CDR, recording, transcript events and usage
\`\`\`

${g.routesTable(INCOMING_OPS)}

## Handling \`call.incoming\`

1. Verify the signature, then deduplicate by \`eventId\` (the same event can be delivered more than once; a retry keeps the same \`eventId\`).
2. Read \`workstationId\`, \`tenantId\` and the call fields in \`data\`; look up the target agent(s) in Bizenly; check that the workstation belongs to the agency in Bizenly's own records.
3. Send the push notification (Bizenly's job; see ${g.link('mobile-calling', 'Mobile calling')}). Include only \`callId\` and display data, never secrets.
4. If nobody can be notified, let the call continue with the fallback the owner configured; read the ring state with ${g.ep('getCallRing')}.

## Answering

${g.ep('answerCall')} is called with the voice account that answers (and optionally the device). Exactly one claim wins: every other attempt answers \`already_answered\`; a call that is no longer ringing answers \`ring_not_active\`. The winner gets a **single-use join token** and TURN credentials; it is not stored by idempotency and must not be logged. If the device loses its connection, ${g.ep('rejoinCall')} returns a new token inside the reconnect window (events \`call.reconnecting\`, \`call.reconnected\`).

Decline with ${g.ep('rejectCall')}. When the offer ends for another reason the event \`call.ring_cancelled\` tells you to cancel the notification (answered elsewhere, caller hung up, timeout).

## Failure handling

- Missed calls arrive as \`call.missed\`; failures as \`call.failed\` with \`reason\`.
- Duplicate webhooks: ignore a repeated \`eventId\`; compare \`sequence\` for ordering.
- Simultaneous acceptance: treat \`already_answered\` as a normal outcome and dismiss the screen.
- Unauthorised answering is impossible: the voice account must belong to your application and the token binding.

${g.samples('answerCall', { path: { id: '<callId>' }, body: { voiceAccountId: PH.uuid } })}

## Reference

${g.reference(['answerCall', 'rejectCall', 'rejoinCall', 'getCallRing'])}
`;
}

export function pageMobile(g: Gen): string {
  return `# Mobile and WebRTC calling

The Flutter app is built by Bizenly. The SIP Controller provides the API, webhooks and the Dart SDK (\`sdk/dart\`, package \`betazen_sip\`); the app never holds the client secret. Bizenly's backend calls the API and hands the app only what it needs.

${g.routesTable(MOBILE_OPS)}

## Architecture

\`\`\`
 Flutter app  <-- push (FCM / APNs VoIP) --  Bizenly backend  <-- signed webhook --  SIP Controller
     |                                           |
     |  1. register device (via backend) ------->|--- registerDevice ---------------->|
     |  2. answer (via backend) ---------------->|--- answerCall -------------------->|
     |<-- MediaSession (join token, ICE) -------|<-----------------------------------|
     |  3. WebRTC / SIP over WSS (wsTicket) ----------------------------------------->|
\`\`\`

## Device registration

Register each installation once with ${g.ep('registerDevice')}: platform \`android\` uses a Firebase (FCM) token, \`ios\` uses an APNs VoIP token with the environment and \`.voip\` topic, \`web\` uses no push. Update the token with ${g.ep('updateDeviceToken')}; log out with ${g.ep('revokeDevice')}. Only the last characters of a token are ever shown back. A revoked device can no longer answer (\`device_revoked\`).

${g.samples('registerDevice', { body: { voiceAccountId: PH.uuid, installationId: 'install-0001-abcd', platform: 'android', push: { kind: 'fcm', token: 'FCM_TOKEN_FROM_FIREBASE_SDK' }, label: 'Pixel', appVersion: '1.0.0' } })}

## Platform requirements

- **Android**: high-priority FCM data message to wake the app, a foreground service and a full-screen incoming call notification (the platform's call style).
- **iOS**: PushKit VoIP push must report the call to CallKit immediately, otherwise iOS stops delivering VoIP pushes. Use the \`apns_voip\` registration.
- Cancel the notification when you receive \`call.ring_cancelled\` or \`call.claimed\` by another device.

## Media

After ${g.ep('answerCall')} the device connects with the returned \`MediaSession\`: open the WebSocket given in \`wsTicket.url\` (a ticket works once and lasts about a minute), register as the SIP user in \`sip\`, send the INVITE to \`sip.extension\` with the header \`X-BZ-Join\` carrying the join token, and use \`iceServers\` and \`iceTransportPolicy\` for WebRTC. A plain softphone session (outside incoming calls) uses ${g.ep('createWebrtcSession')} and ${g.ep('createWebrtcWsTicket')}.

${g.samples('createWebrtcSession', { body: { voiceAccountId: PH.uuid } })}

Dart outline:

\`\`\`dart
final session = await client.request('POST', 'webrtc/session', body: {'voiceAccountId': voiceAccountId});
// Hand session['iceServers'] to your WebRTC stack and connect to session['wsTicket'] (or ask for a ticket).
// Never persist or log the credentials in the answer.
\`\`\`

## Reference

${g.reference(['registerDevice', 'updateDeviceToken', 'revokeDevice', 'createWebrtcSession', 'createWebrtcWsTicket'])}
`;
}

export function pageCallControl(g: Gen): string {
  return `# Call control, recordings and call data

Call control is common \`/v1\`. A request names a call and, where it concerns one party, a leg (by \`legId\` or by \`voiceAccountId\`, exactly one). The controller loads the call by your application, applies the token binding, and only then acts.

${g.routesTable(CALL_CONTROL_OPS)}

## Notes

- Hold, mute, DTMF, play, transfer (blind and attended), forward, park and retrieve, merge, conference, add and remove participant are all idempotent routes: send \`Idempotency-Key\`.
- Transfer and forward targets are internal voice accounts of the same application (the same workstation unless the owner allows calls between workstations).
- Merge needs a second established call of the same application and workstation.
- ${g.ep('listCallParticipants')} lists the legs and their ids.
- ${g.ep('getCallEvents')} is the timeline; ${g.ep('getCallCdr')} the call detail record; ${g.ep('getCallQuality')} timings and media quality; ${g.ep('getCallSummary')} the AI summary (scope \`transcripts:read\`).
- Recording control (${g.ep('startCallRecording')}, pause, resume, stop) respects the owner's recording and consent policy (\`recording_disabled\`, \`consent_prompt_missing\`). Recordings are read with ${g.ep('listRecordings')} and ${g.ep('getRecording')}; audio is fetched through the short-lived URL from ${g.ep('createRecordingAccess')}, never by a permanent link.
- Events: \`call.held\`, \`call.resumed\`, \`call.transferred\`, \`call.consult_started\`, \`call.transfer_failed\`, \`call.parked\`, \`call.park_retrieved\`, \`call.park_timeout\`, \`call.merged\`, \`conference.participant.joined\`, \`conference.participant.left\`, \`recording.started\`, \`recording.completed\`.

${g.samples('holdCall', { path: { id: '<callId>' }, body: { voiceAccountId: PH.uuid } })}

${g.samples('transferCall', { path: { id: '<callId>' }, body: { voiceAccountId: PH.uuid, targetVoiceAccountId: PH.uuid2 } })}

${g.samples('startCallRecording', { path: { id: '<callId>' }, body: {} })}

## Reference

${g.reference(CALL_CONTROL_OPS)}

${table(['Related'], [[g.link('incoming-calls', 'Incoming calls')], [g.link('webhooks', 'Webhooks')]])}
`;
}
