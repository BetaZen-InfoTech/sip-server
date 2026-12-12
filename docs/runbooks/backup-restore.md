# Backup and restore

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Create encrypted backups and restore them.

## Prerequisites

- An owner passphrase for the owner key.

## Where it runs

Panel pages: Backups and Recovery Center.

## Steps

1. Set the owner key, download the recovery kit, press Back up now.
2. Restore with the scope you need; the panel takes a snapshot first.

## Expected result

A backup file exists and verifies.

## Validation button

The Backups page verification. Full guide: [BACKUP_RESTORE.md](../BACKUP_RESTORE.md).

## Common errors

| Error | What to do |
|---|---|
| Off-site is BLOCKED | Off-site copies need S3-compatible storage that you provide. |

## Rollback

A restore keeps a pre-restore snapshot.

## Evidence to export

The backup list and the recovery kit.
