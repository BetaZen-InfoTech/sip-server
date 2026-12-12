# Call supervision (listen, whisper, barge)

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Let a supervisor listen to, coach, or join a live call on this server.

## Prerequisites

- Two registered owner SIP phones (supervisor and agent).
- Local law on monitoring calls checked and the people involved informed.
- A notice prompt (audio) uploaded as an IVR prompt.

## Where it runs

Panel page: Calls (tab Settings, then the live call).

## Steps

1. Calls > Settings: tick "Allow call supervision", read and confirm the acknowledgement, choose modes, your supervisor phone(s) and the notice prompt. Save (confirm it is you).
2. Open a live human call. Choose your phone and press Listen, Whisper or Barge. Your phone rings; answer it.
3. Switch mode or press Stop at any time. Stopping needs no confirmation.

## Expected result

Listen: you hear, nobody hears you. Whisper: only the agent leg hears you. Barge: everyone hears you and the recording includes you.

## Validation button

The call page shows the session state and "notice played".

## Common errors

| Error | What to do |
|---|---|
| Refused: notice prompt missing | Supervision fails closed. Choose a prompt with audio, or knowingly set the notice to none. |
| Refused: application call | Calls of applications are excluded unless you allow them in the settings. |
| Refused: IVR or AI call | Supervision works on human calls only. |

## Rollback

Press Stop, or turn supervision off in the settings.

## Evidence to export

Audit entries supervision.* (never sent to applications). Live use needs two registered phones: it stays BLOCKED until you have them.
