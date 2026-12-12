# Recording

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Record calls according to a policy and play them back with access control.

## Prerequisites

- A consent and retention decision (legal input from you).

## Where it runs

Panel page: Calls, tabs Settings and Recordings.

## Steps

1. Set the recording policy in Settings (save asks to confirm it is you).
2. Recordings appear on the Recordings tab; playback uses short-lived grants.

## Expected result

A test call produces a recording you can play.

## Validation button

The Recordings tab lists the file with size and duration.

## Common errors

| Error | What to do |
|---|---|
| No recording | Check that the policy applies to the call direction and that consent prompts are configured. |

## Rollback

Change the policy back. Recordings already made follow the retention rules.

## Evidence to export

The recording list and audit entries.
