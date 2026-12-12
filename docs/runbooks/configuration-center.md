# Configuration Center and drift

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

See generated and installed configuration, compare revisions and find files changed outside the controller.

## Prerequisites

- The agent is running for scans and restores.

## Where it runs

Panel page: Configuration Center.

## Steps

1. Sets tab: open a set to see its files, revisions and history. Diff compares two revisions.
2. Validate checks the configuration without changing it. Apply and Roll back ask you to confirm it is you; rollback needs a typed phrase.
3. Drift tab: **Scan now** compares every managed file with its baseline (the applied revision, the installer state, or a file you accepted). The server also scans hourly.
4. **Accept** records the current file as the new baseline (typed phrase ACCEPT plus the file id, with a note). **Reconcile** puts the baseline back with validation, or shows the console command when the panel cannot do it.

## Expected result

Counts on the Drift tab show "in sync" for the files you expect.

## Validation button

Edit a harmless managed file on the server and press Scan now: it shows "drifted".

## Common errors

| Error | What to do |
|---|---|
| "unknown baseline" | No baseline exists yet. Accept the current state if you trust it. |
| Secret files | Files with secrets show hashes only, never content. |

## Rollback

Reconcile restores the baseline file; if its validation fails the drifted content is put back.

## Evidence to export

The History section of each set and the audit log.
