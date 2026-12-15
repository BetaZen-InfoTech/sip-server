# AI, IVR and translation (Phase 10)

Status vocabulary follows [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). Nothing here is marked VERIFIED: that needs the live checks in section 10 on a server with real provider keys.

This page describes what the owner can do from the panel, how it works, what is blocked until the owner supplies something, and how it is limited. Design decisions are ADR-35 to ADR-42 in [ARCHITECTURE.md](ARCHITECTURE.md); security rules are in [SECURITY.md](SECURITY.md) section 8e; collections are in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) (migration `0008_ai_ivr`).

## 1. What exists

| Feature | Needs an AI provider key | Panel page |
|---|---|---|
| **IVR**: menus, key input, languages, opening hours, transfers, versioned and routed to a number | No (uploaded audio) | IVR |
| IVR prompts generated from text | Yes (text to speech) | IVR, Prompts tab |
| **AI voice agent**: answers calls, speaks the caller's language, hands over to a person | Yes | AI agents |
| **Live translation** between the two parties of a call | Yes | Translation |
| **Outbound AI calls** (an application asks the API to start a call handled by an agent) | Yes, and owner permission | Applications, AI tab |
| **Transcripts and summaries** of AI calls and of recordings | Yes | AI sessions & usage |
| Provider registry, key storage, tests, budgets and usage | n/a | AI providers, AI sessions & usage |

The AI media engine runs inside the `betazen-api` process (ADR-35). There is no GPU, no separate AI server and no new public port.

## 2. Owner setup, step by step

1. **IVR only**: open IVR, create a flow, upload WAV prompts, publish, route a number. No key and no acknowledgment are needed.
2. **AI**: open AI providers.
   1. Add a provider. The form shows what each kind can do, the key help text and the provider console address.
   2. Press Set key. The key is write-only, needs a fresh verification and is never shown again.
   3. Press Test (free: it lists models) and, if you want proof that speech and the language model work, Deep test (may be billed).
   4. Read and acknowledge the data-processing statement (needs a fresh verification). Until then no call audio is sent to a provider.
   5. Run the audio engine self-test (needs Asterisk connected). It checks the loopback audio path, detects the byte order and records the delay.
   6. Switch AI on.
3. Create an AI agent or translator, publish it, then route a number to it (IVR page, Numbers tab, or an AI agent node in a flow), or start it from a live call.

## 3. IVR

- A flow is a graph of nodes: play, menu, collect digits, language choice, set language, condition, opening hours, transfer, AI agent, hang up. The panel edits it with forms and shows a read-only diagram.
- The server validates the graph (dangling references, loops without a wait, unreachable nodes, missing prompts, unknown targets). Publishing is refused while there are errors.
- A published version is immutable. A call keeps the version it started with. Rollback publishes an older version again.
- Digits typed by the caller are kept only in memory for the call. They are never stored, logged, sent in events or given to an AI.
- A caller can never choose a number to dial. A transfer target is fixed at publish time. An external number is allowed only for owner-created flows, only with the allowed prefixes (IVR limits), only with a caller ID that belongs to the trunk, and publishing needs a fresh verification.
- Prompts are WAV uploads (PCM, at most 120 s and 6 MB) converted on the server to 16 kHz, or generated speech. Files are stored content-addressed in `/var/lib/betazen-prompts` (ADR-37).
- A number that already rings an extension is intercepted without any SIP apply. A number without an extension needs one apply in controlled mode so Asterisk sends it to the call runtime. The Numbers tab shows the state: `endpoint`, `managed` (active), `apply_required`, `inactive_direct_mode`, `unrouted`.
- Further node types (AI-01, ADR-109 to ADR-112): translation, conference, queue / ring group, API tool, voicemail and call-back; see [the runbook](runbooks/ai-ivr.md). Voicemail follows the recording policy (it is refused while the policy is `off`) and plays the recording notice when the policy announces. `speech_input`, `whatsapp` and `sms` are still not built (they need a speech-input provider decision and a Meta or SMS provider contract); the validator rejects them with `node_type_not_supported` and the builder disables them with the reason.

## 4. AI voice agents

- Two pipelines: a **realtime speech model** (lowest delay) or a **cascade** of speech to text, language model and text to speech, each stage with an optional fallback provider.
- The agent is configured by the owner: instructions, knowledge text, greeting, languages, disclosure and message texts per language, turn taking, limits and handover target.
- A fixed safety preamble that the owner cannot edit is added before the instructions. The agent can do only two things: hand over to a person and end the call. Business actions (tools that call Bizenly or WAapi) are Phase 11.
- Every AI call starts with a spoken **AI disclosure**. It is generated at publish time from the disclosure text and cannot be turned off.
- Handover: the agent (tool call), the owner, a budget limit, a time limit or a provider failure can hand the call to the configured target. If nobody answers, the agent plays its "unavailable" message and the call ends, or continues in the IVR at the failure node.
- Limits per agent: longest call, number of turns, concurrent calls, daily caps for calls, audio minutes, tokens and speech characters. Global limits are in the AI settings.
- Versions are immutable like IVR versions. Publishing generates the disclosure and message speech with the agent's text-to-speech provider, so publishing needs a working key.

## 5. Translation

- A translator has three stages (speech to text, translation, text to speech), the agent language, the other party's language (fixed, or detected from a list with a confidence threshold, then locked), a glossary for language-model translators and the volume of the original voice.
- The two directions are separated by bridge topology (ADR-38): each party is in its own bridge, so synthesized speech can never reach the other party's recognizer. The other party's original voice is mixed in quietly (default -15 dB, lowered while the translation speaks).
- Needs exactly two connected legs, none on hold, no conference. It is started from a live call (Calls page), from the API, or by an IVR transfer node with a translator.
- The mixed recording is paused while translation runs; the bilingual transcript is the record. When the call's own recording exists, four separate consent-gated track recordings (original and translated, each side) are made as well (AI-06, ADR-114); they are unverified on a live Asterisk.

## 6. Providers

Fixed hosts, HTTPS only (ADR-39). The wire format of each provider lives in one adapter file.

| Kind | Functions | Used for |
|---|---|---|
| `openai` | realtime, speech to text, text to speech, language model, translation (language model) | agents, translation, prompts, transcription, summaries |
| `deepgram` | speech to text (live and recorded), text to speech | agents, translation, transcription |
| `elevenlabs` | text to speech | voices for agents, translation, prompts |
| `google_gemini` | language model, translation (language model) | agents, translation, summaries |
| `google_translate` | translation, language detection | translation |

Not built: Gemini Live, Azure OpenAI, Google Cloud speech to text and text to speech.

**Wire-format verification date.** Each adapter's request and event shapes are checked against the provider's current documentation on the day it is built, and the date is stored as `verifiedAt` in the provider catalog (`apps/api/src/ai/providers/catalog.ts`, shown in the panel's Add provider form). Record those dates here at integration: _pending, to be copied from the catalog by the integrator._ A provider change after that date touches only that provider's adapter file.

**Keys.** SecretVault entry `ai-provider:<id>`, write-only through the API with step-up, never returned, never logged, only sent in headers to the fixed provider host. The audio engine worker gets a key in memory when a session starts.

**Circuit breaker.** Three failures in 60 s open the breaker for 60 s; the stage then uses its fallback provider (or the realtime agent its cascade fallback), carrying the conversation as text.

## 7. Budgets and cost

- Counters are what providers report: audio milliseconds, tokens, speech characters, transcription milliseconds and translated characters (ADR-42), per day and per application, agent and provider.
- Concurrency limits (global, per agent, per application) are held in memory for the single API process. Daily session caps are conditional database updates.
- Money is shown only as an estimate from rates the owner enters on the provider. No provider prices are built in.
- A Bizenly workstation can also carry a monthly AI budget (`aiBudgetMinor` in its channel allocation). It is enforced: see the 0.9.0 section below.

## 8. Transcripts and summaries

- Every transcript and summary is marked AI-generated. Summaries carry the label "AI-generated summary. It may contain errors."
- Reading or deleting a transcript needs a fresh verification and is audited. Retention is set in the AI settings and never exceeds the recording retention.
- Post-call transcription of a recording runs only when the owner enabled it (automatic or on demand), only for recordings whose consent requirement was met, and only after the acknowledgment.
- Webhooks carry no transcript text. An application reads transcripts with the `transcripts:read` scope and only if its AI policy allows it.

## 9. BLOCKED and not built

**BLOCKED** (the adapter exists; the owner supplies the input in the panel):

| Needed | For |
|---|---|
| API keys for OpenAI, Deepgram, ElevenLabs, Google (Gemini, Cloud Translation) | agents, translation, generated prompts, transcription, summaries. IVR with uploaded audio works without any key |
| The owner's acknowledgment and legal review (cross-border processing, telemarketing and outbound AI consent, recording and transcript retention) | any call audio leaving the server |
| Bizenly and WAapi API contracts | business tools for agents (Phase 11) |
| A voice account in push-ring (claim) mode on a real phone | handover and IVR transfer create a ring offer through the ring service (AI-07, ADR-112); the live push is BLOCKED on the owner's push credentials |

**Not built**: Gemini Live, Azure speech and realtime, Google streaming speech recognition, the speech input, WhatsApp and SMS IVR nodes, a key version for the transcript key (rotating the master key does not re-key transcripts yet), the business tools for Bizenly and WAapi. Built since this section was written: the other IVR nodes (AI-01), Azure OpenAI and Google Cloud speech adapters (AI-04), track recordings (AI-06) and transcript encryption (AI-08), see the WP5b section below.

## 10. Live checks (not run yet)

These need a deployed server. See [TESTING.md](TESTING.md) for the full list. In short:

1. `s118_voice_media` output, the prompts symlink, and the `prompts_dir_writable` self-test.
2. The audio engine self-test: byte order, delay, ports bound to 127.0.0.1 only.
3. A 5 MB WAV upload through nginx and the preview.
4. IVR on a number with an endpoint and on one without (apply, then `Stasis did`): greeting, DTMF from the trunk and from a SIP phone, retries, language menu, hours, transfer with ringback, failure path, caller hangup.
5. IVR test call from the panel; API restart during an IVR call.
6. With real keys: provider tests, an AI test call with 10 turns (record p50 and p95 delay), barge-in, handover, budget limit, fallback after revoking a key, translation between two phones, post-call transcription, webhooks.
7. Capacity: parallel sessions, CPU and event-loop delay. **Record the measured limits here and set `ai.limits` from them:** _not measured yet._

## 11. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Provider shows BLOCKED: no key | Set the key on AI providers, then press Test. |
| `compliance_ack_required` | Acknowledge the statement on AI providers. |
| `ai_disabled` | Switch AI on after the acknowledgment. |
| `media_unavailable` (503) | Run the audio engine self-test. The worker may have restarted too often (degraded); check the API log. |
| `ai_capacity` / `ai_budget_exceeded` (429) | Raise the concurrency or daily limit, or wait. Each session uses CPU on the single server: raise limits step by step. |
| `mode_conflict` (409) | The call is in IVR, AI or translation mode; hold, transfer and merge are refused until it ends. Stop the mode first. |
| Publish says `prompt_missing` | Add audio for the listed key and language on the Prompts tab. |
| A route to a flow does nothing | The flow must be published; a number without an extension needs a SIP apply in controlled mode (see the state on the Numbers tab). |
| Keys pressed on the phone are ignored | The trunk or phone must send RFC 4733 DTMF. |
| Audio is silent or choppy | Run the self-test; compare the delay per turn in AI sessions to find a slow provider. |

## Phase 13 hardening

### Circuit breaker on every provider stage

Every stage (live and batch speech to text, language model, text to speech, translation, realtime) is guarded. Failures that count: `timeout`, `unavailable`, `unreachable`, `bad_response`, `auth_failed`, `rate_limited`. Not counted: `validation_failed`, `quota_exceeded` and other errors that are the caller's or the owner's configuration. In the main process three counted failures within 60 seconds open the circuit for 60 seconds, then one trial request decides (a failed trial re-opens it at once). Inside a running call the audio engine opens a stage after two consecutive failures within 30 seconds and goes straight to the fallback provider; it reports every outcome so both views agree. With the circuit open and no fallback, a new session is refused (`circuit_open`) instead of ringing into silence. The AI providers page shows "circuit open until hh:mm:ss"; `GET /admin/v1/ai/circuits` lists open circuits.

### Live transcripts follow the transcription setting

With transcription `off`, nothing is written to the `transcripts` collection, no `transcript_ready` event is sent and the session row records `transcript_policy`. Previously the live text was kept regardless.

### Owner-approved disclosure templates

The spoken AI disclosure can come from an owner-approved, versioned template (AI agents page, "Disclosure templates"). Approving freezes a version; changes are made by creating a new version. Agents created through the application API can publish only with an approved template while the setting "require an approved template" is on (default on on a fresh install; **an upgrade that already has application agents starts with it off**, so their calls keep running until the owner turns it on); otherwise publish fails with `disclosure_not_approved` (409). While the rule is on, an application agent or translator version published before it had a template also fails at call start with `disclosure_not_approved`: republish it with a template first. `GET /v1/ai/disclosure-templates` (scope `ai:manage`) lists approved templates so an application can reference one by `disclosureTemplateId`. Audit entries record languages and text lengths, never the text.

### iOS push topic

APNs VoIP pushes use the topic `<bundleId>.voip`. A device registered with another topic is refused with 422 `validation_failed` (`push.topic`), a push to a stored mismatching topic sends nothing, and the push status shows how many devices are affected after a bundle id change.

## WP5b: more providers, recordings of translated calls, transcripts encrypted (ADR-113 to ADR-115; ADR-116 is not used)

### Transcripts encrypted at rest (AI-08, ADR-113, migration 0015_transcript_crypto)

Segment text, the segment translation and the summary text are stored as AES-256-GCM ciphertext (`enc`: version, nonce, ciphertext, tag; the plain `text` field is an empty string). The data key is derived (HKDF, purpose `ai-transcripts`) from the master keyring; the additional authenticated data is `<transcript id>|<sequence>` for a segment and `<transcript id>|summary` for the summary, so a row moved to another transcript or position fails authentication and is refused (`transcript_not_available`). Timing, speaker, language, confidence and flags stay readable fields; the text never does. Reads (panel, `/v1`, the summary job) decrypt transparently.

Existing rows are converted by the service itself at start (the migration only widens the validators: the key exists only in the running service). Each row is replaced by one atomic update guarded on "not yet encrypted", so a row is readable, as plaintext or as ciphertext, at every moment; an interrupted run loses nothing and the next start continues. A restore of an older backup into a newer install is converted again at the next start. Losing the master key makes encrypted transcripts unreadable, exactly like provider keys.

### Original and translated audio as separate recordings (AI-06, ADR-114)

While two parties talk through the translator, the call's own (mixed) recording is paused, because the two private bridges would mix both languages. When the translation becomes active, four separate recordings start, one per channel, through the ARI channel record call: original audio of the other party, original audio of the agent, translated audio the other party hears, translated audio the agent hears. Each is its own recording row (own SHA-256, retention, deletion, playback grant with step-up) and carries a `track` label (role, side, language); the Calls page shows the label and plays each track on its own. Consent gate: the tracks start only while the call's own recording exists (policy "always" or started by the owner, so the announcement has been played where the policy requires it) and the policy is not "off"; otherwise nothing is recorded and no error is raised. They stop when the translation ends. Not yet exercised against a live Asterisk: the specs use the local ARI stub (see "Live checks").

### New provider kinds (AI-04, ADR-115)

| Kind | Functions | Notes |
|---|---|---|
| Azure OpenAI | chat (also used for translation), speech-to-text | v1 API: `https://<resource>.openai.azure.com/openai/v1/...`, key in the `api-key` header, no api-version. The model fields hold DEPLOYMENT names (there is no default model). The host is entered by the owner and must match `name.openai.azure.com` or `name.services.ai.azure.com` (checked on save and on every call; the key is never sent anywhere else). The connection test is one 1-token chat call on the chat deployment. |
| Google Cloud Speech | speech-to-text (batch), text-to-speech | API key restricted to the Speech-to-Text and Text-to-Speech APIs, header `x-goog-api-key`. Recognition: `POST speech.googleapis.com/v1/speech:recognize` (audio sent in 55 s pieces, regional language codes such as `hi-IN`). Synthesis: `POST texttospeech.googleapis.com/v1/text:synthesize`, LINEAR16 (the WAV header is removed). The credential check lists voices. |

Sources checked on 2026-12-12: learn.microsoft.com (Azure OpenAI v1 API and audio reference) and docs.cloud.google.com (text:synthesize, speech:recognize, RecognitionConfig).

BLOCKED, with the real reason:

- Azure OpenAI text-to-speech and realtime: the v1 audio reference describes `audio/speech` as multipart form data and lists no PCM sample rate; the realtime protocol was not checked. No adapter is shipped for them.
- Gemini Live: the Live API reference gives the WebSocket path and the setup fields but not how a standard API key is passed, nor the audio encodings or sample rates. No adapter is shipped; the Gemini kind stays text generation and translation.
- Google Cloud live (streaming) speech recognition needs gRPC; service-account (OAuth) authentication is not supported.
- Business tools for the scoped Bizenly and WAapi APIs: those APIs have no contract in the repository to build against. The handover and end-call tools remain the only agent tools.

Live checks still open: a real Azure resource and a real Google Cloud key (neither is available here; the adapters are covered by specs against local fake servers only), and a call through a live Asterisk for the track recordings.

## Release 0.9.0: AI, IVR and translation for Bizenly

Bizenly's IVR and AI Calling applications use the **common** `/v1` routes of this document (they are not duplicated under the Bizenly namespace). What 0.9.0 adds around them:

- **Session limits per workstation.** A workstation's channel allocation can limit AI sessions and translation sessions (and an AI budget). The AI start path asks the capacity gate (`admitAi`) before a session reserves its resources; a refusal is an `ai_capacity` error (`details.limit`: `ai_sessions` or `translation_sessions`) and `channel.limit.reached` is emitted with the limit. Inbound calls routed to an AI agent and outbound AI calls take the slot before they are answered or dialled. Each admission carries a token, so stopping a mode and starting it again on the same call never frees the new session's slot. If the gate itself fails (database error) the session is admitted and logged, the same policy as the call channel gate; the reconciler repairs the counters. **AI budget** (`aiBudgetMinor`): a monthly cap (UTC calendar month) in minor units of the currency of the owner's provider rates. The spend is the workstation tenant's AI usage this month (agents and translations, every provider) priced with each provider's owner-entered rates, the same estimate as the AI usage report (usage of a provider without rates is not priced). When the spend reaches the budget, new sessions and outbound AI dialling are refused with `ai_budget_exceeded` (`details.limit: ai_budget`) and running sessions are ended by the budget watch; a budget of 0 allows no AI session. The application-wide totals are the entitlements `aiSessionsTotal`, `translationSessionsTotal` and `conferenceLegsTotal`. Conference legs (`conferenceLegs` of the allocation) are enforced live too, in the call-control routes that add a participant or merge calls (`429 concurrency_limit`, quota `conference_legs`; see [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) section 11). In a channel allocation request, `aiSessions`, `translationSessions` and `conferenceLegs` that are left out keep the current value (a workstation without an allocation inherits what is left of the application's totals); an explicit `0` means none.
- **New events** next to the old ones: `ai.session.started`, `ai.session.completed`, `ai.session.failed` (the old `ai.started` and `ai.completed` are still sent; `failed` replaces `completed` for `provider_error`, `media_lost`, `disclosure_failed`, `disclosure_timeout`), `ivr.execution.started` and `ivr.execution.completed` (flow id, version, entry DID, outcome, duration). Call events carry `workstationId`, `agencyId` and `correlationId`. See [WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md).
- **Call metadata** for business entities (`module`, `entityType`, `entityId`, `initiatedBy`, `correlationId`) is data only and never influences routing, ownership or AI behaviour.
- **What Bizenly never gets:** the owner's AI provider keys or any vault secret. Bizenly configures business behaviour (flows, prompts, agents, languages, handover) through the application routes; the controller executes the media and the provider calls with the owner's keys, budgets and circuit breakers.
- **Workflow versions.** Each active call uses the published flow version it started with; publishing a new version does not change a running call (existing behaviour of `publishIvrFlow` and `rollbackIvrFlow`).

What maps to which route: flows `GET/POST /v1/ivr/flows`, `GET /v1/ivr/flows/:id`, `PATCH .../draft`, `POST .../publish`, `POST .../rollback`, `POST .../archive`, `POST .../unarchive`, `POST .../validate`, `GET .../versions`, `GET .../prompts`; prompt audio `POST /v1/ivr/prompts/:id/audio` (a raw WAV body; POST because the route registry has no PUT), `POST .../synthesize`, `GET .../audio`; executions `GET /v1/ivr/runs`, `GET /v1/ivr/runs/:sessionId`; callbacks `GET /v1/ivr/callbacks` (the last eleven are new in 0.9.0, scope `ivr:manage`, limited to the application's own flows and prompts, foreign ids answer 404, bound tokens are refused on the run, callback and prompt routes); DID to IVR or AI `GET/POST /v1/did-routes`; agents and translators `/v1/ai/agents`; mid-call AI or translation activation and deactivation and human handover under `/v1/ai/*` with scopes `ai:control` and `ai:manage`; transcripts and summaries with `transcripts:read` and `GET /v1/calls/:id/summary`; AI and translation usage in the usage report of `GET /v1/integrations/bizenly/usage`.

Not covered by an application route today (see the BLOCKED list in section 9 of this document): WhatsApp number to IVR mapping beyond the Meta connection route, and any provider whose key the owner has not entered. Nothing was run against a live AI provider or a real call; status of the 0.9.0 additions: IMPLEMENTED, TESTED against stubs (`test/bizenly/capacity.spec.ts`, `test/ai/modes-capacity.spec.ts`, `test/bizenly/events-parity.spec.ts`, `test/http/public-v1-ivr.spec.ts`), not VERIFIED.
