# Real-time translation between two people

Status: IMPLEMENTED (documentation written from the code). The pipeline is covered by specs against local fakes and the ARI stub. A live translated call needs real AI provider keys and a deployed server: BLOCKED until you provide them. Delay and quality are measured live, never promised. See [AI_INTEGRATION.md](../AI_INTEGRATION.md), section 5 and the WP5b section.

## Purpose

Let two people who speak different languages talk on one call, each hearing the other in their own language.

## Prerequisites

- AI provider keys for the three stages: speech to text, translation, text to speech (for example OpenAI, Deepgram, ElevenLabs, Google Translate, Azure OpenAI or Google Cloud Speech). These are your accounts; the panel never ships a key.
- The AI data-processing acknowledgment given by you (step-up). Until then no call audio leaves the server.
- The AI disclosure is generated when the translator is published (AI agents, Disclosure templates, can supply an approved text); the translator speaks it first.
- A call with exactly two connected legs, neither on hold, and no conference.

## Where it runs

Panel pages: AI providers, Translation (Translators and Live and recent translation sessions), Calls.

## Steps

1. **AI providers.** Add each provider, Set key (write-only, step-up), Test (free), optionally Deep test (may be billed). Set budgets. Run the audio engine self-test. Switch AI on.
2. **Create a translator** (Translation, Translators): the agent's language, the other party's language (fixed, or detected from a list with a confidence threshold, then locked), the three stage providers and optional fallbacks, a glossary for language-model translation, and the volume of the other party's original voice (default quiet; it is lowered while the translation speaks). Publish it (publishing generates the disclosure speech, so it needs a working key).
3. **Start it** from a live call (Calls page, live call), from the API, or by an IVR transfer node with a translator. Each party is moved into its own private bridge so translated speech can never feed the other party's recogniser (ADR-38).
4. **Watch** the session in Translation or AI sessions & usage: the bilingual transcript, the delay bars and the usage counters.
5. **Recordings.** While translation runs the call's mixed recording is paused. If the call has its own recording, four separate recordings are made (original and translated, per side) with labels; playing one needs step-up. These tracks are unverified on a live Asterisk.
6. **End it** from the same page, or by hanging up; the mixed recording resumes unless you paused it.

## Expected result

Each party hears the other's speech in their own language after a short delay, the transcript shows both languages and carries the "AI generated" label, and usage appears in the provider counters.

## Validation

AI sessions & usage (session, stages, delay percentiles), the provider Test buttons. Live acceptance (two phones, p50 and p95 delay) is in [TESTING.md](../TESTING.md) and has not been run.

## Common errors

| Error | What to do |
|---|---|
| Provider BLOCKED | A key is missing. Enter it in AI providers. |
| `mode_conflict` (409) | The call is in IVR, AI or translation mode; hold, transfer and merge are refused until it ends. |
| Translation refuses to start | The call does not have exactly two connected legs, or one is on hold, or the acknowledgment is missing. |
| Budget reached | The provider budget or the translator's daily cap is exhausted; the session ends with the configured fallback. Raise it deliberately. |
| Bad or slow translation | Languages and accuracy are provider dependent; use the Deep test, add a glossary, choose another provider. The product does not promise every language pair. |
| Transcript line shows unavailable | A stored line failed its integrity check (encrypted at rest); the rest of the transcript is unaffected. |

## Rollback

Unpublish the translator, switch AI off, or revoke a provider key. Existing recordings and transcripts follow their retention policy.

## Evidence to export

The session record (stages, delays, usage), the bilingual transcript (step-up to read) and the audit entries of the acknowledgment.
