# Updates and rollback

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Check, apply and roll back signed releases.

## Prerequisites

- A pinned release key and a release location (console-only setup).

## Where it runs

Panel page: Update Center.

## Steps

1. Check for a release and read the notes.
2. Apply with drain; the health check decides success.
3. Roll back if needed.

## Expected result

The new version runs and health is green.

## Validation button

Update Center status and Diagnostics. See [DEPLOYMENT.md](../DEPLOYMENT.md).

## Common errors

| Error | What to do |
|---|---|
| BLOCKED: no release key | Pin the release key from the console (Where: VPS SSH (root)). |

## Rollback

Update Center rollback, or `sudo bash install.sh --rollback` (Where: VPS SSH (root)).

## Evidence to export

The update history.
