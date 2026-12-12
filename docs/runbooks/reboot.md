# Scheduled reboot

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Restart the server with a delay and a cancel button.

## Prerequisites

- No important calls running (a reboot cuts them).

## Where it runs

Panel page: Server, tab Reboot.

## Steps

1. Choose a delay (60 to 600 seconds).
2. Press **Schedule reboot**, type REBOOT followed by the hostname, confirm it is you. If calls are connected tick the extra box.
3. Use **Cancel the reboot** any time before the countdown ends.

## Expected result

The page shows the scheduled time. After the reboot the panel returns after a few minutes.

## Validation button

Setup Center > Check all after the server is back.

## Common errors

| Error | What to do |
|---|---|
| The panel does not come back | Where: provider panel: open the web console and check the services. See [recovery console](recovery-console.md). |

## Rollback

Cancel before the countdown ends.

## Evidence to export

Audit entries server.reboot.*.
