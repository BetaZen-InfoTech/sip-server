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
3. A finished recording is encrypted by itself within seconds (column Stored: "encrypted").
4. Recordings made before release 0.8.1 stay unencrypted until you press **Encrypt older recordings** on the same tab (asks to confirm it is you). It runs in the background, slower while calls are live, can be paused, and continues after a restart.

## Expected result

A test call produces a recording you can play.

## Validation button

The Recordings tab lists the file with size and duration.

## Common errors

| Error | What to do |
|---|---|
| No recording | Check that the policy applies to the call direction and that consent prompts are configured. |
| "Recordings are not being encrypted" | The folder `/var/lib/betazen-recordings` is missing or not writable. Run `sudo bash install.sh --repair`. Recording and playback go on meanwhile. |
| "switched off in the service configuration" | `BETAZEN_RECORDING_ENCRYPTION=off` is set for the API service. New recordings stay plain; recordings that are encrypted already can still be played. Remove the line and restart the service to switch it on. |
| Not enough free disk space for the encrypted copy | Free some space. Waiting recordings are tried again by themselves; a paused conversion is started again by you. |
| The plain file does not match its checksum | The file changed after the recording finished. It was left as it is: listen to it and decide whether to keep or delete it. |
| "File missing" | No file was found, for example after a restore without the recordings. Restore them from a backup; they are looked for again at every start of the service. |
| Encrypted with a master key version this server does not have | The file comes from another server. Restore that server's backup with the master key scope ([BACKUP_RESTORE.md](../BACKUP_RESTORE.md)). |

## Rollback

Change the policy back. Recordings already made follow the retention rules. Encrypted recordings are not converted back; download the ones you need as plain audio.

## Evidence to export

The recording list and audit entries.
