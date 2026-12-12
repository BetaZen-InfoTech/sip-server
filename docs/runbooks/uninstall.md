# Uninstall

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Remove the controller from a server. Data is kept by default. This is only possible from the server console.

## Prerequisites

- A recent backup (less than 24 hours) if you intend to delete data.
- The hostname of the server.

## Where it runs

Where: VPS SSH (root). The panel page Server > Uninstall shows the plan and these commands.

## Steps

1. Preview: `sudo bash install.sh --uninstall --dry-run`. Read what is removed and kept.
2. Uninstall and keep data: `sudo bash install.sh --uninstall`, then type `UNINSTALL <hostname>`.
3. Only to also delete data: `sudo bash install.sh --uninstall --purge-data`; this needs a second typed phrase and a backup less than 24 hours old.

## Expected result

Services and nginx sites are removed. MongoDB data, /etc/betazen-sip, recordings, backups and the SSH hardening file stay unless you purged.

## Validation button

Running the command again finishes an interrupted uninstall.

## Common errors

| Error | What to do |
|---|---|
| There is no terminal for a prompt | Pass `--confirm-uninstall=<hostname>`. |
| Refused for lack of a backup | Create a backup first, or knowingly pass the flag the installer names. |

## Rollback

Reinstall with the installer; kept data is picked up again.

## Evidence to export

The log /var/log/betazen-uninstall.log. Never run this on a server you do not intend to remove.
