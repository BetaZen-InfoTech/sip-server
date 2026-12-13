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
2. Validate checks the configuration without changing it and shows **which services a change would touch and how many calls are in progress right now**. For the generated Asterisk set it also starts a server-side check of the exact files that Apply would install (same content rules as Apply; nothing is installed, reloaded or restarted) and shows its log. For other sets it only judges the state of the last drift scan and says so. Apply and Roll back ask you to confirm it is you; rollback needs a typed phrase.
3. Drift tab: **Scan now** compares every managed file with its baseline (the applied revision, the installer state, or a file you accepted). The server also scans hourly.
4. **Download** (Files table of a set) saves one file as text. Secret-looking lines are removed; files that hold secrets (WireGuard interfaces, ARI, manager, coturn, the generated PJSIP file) export only their hash and metadata. Every download is audited and is never cached.
5. **Accept** records the current file as the new baseline (typed phrase ACCEPT plus the file id, with a note). **Reconcile** puts the baseline back with validation, or shows the console command when the panel cannot do it.

## Network, VPN and firewall files

The sets *WireGuard VPN* and *Firewall and admin access* list the files written by the VPN and Firewall pages (WireGuard interface files, the Asterisk WireGuard drop-in, the nginx admin-access allow list, the ufw rule files). They are changed only by those pages. Reconcile therefore never restores a copy: it points you to the page. If you changed one by hand over SSH and want to keep it, **Accept** it.

## Secrets and keys tab

Where it runs: automatic, done by the server through the privileged helper. Every action needs a fresh second factor and a typed phrase.

| Action | What happens | What you may notice |
|---|---|---|
| Rotate ARI | A new password is generated on the server, written to the ARI file and the runtime settings, ARI is reloaded and the new password is tested. On any failure the old password is put back. | Nothing for calls in progress. The call runtime signs in again with the new password. The ARI file shows as accepted in drift. |
| Rotate TURN | A new shared secret is generated, written to the runtime settings and the coturn configuration, coturn is restarted and checked. | WebRTC credentials issued before now stop working at their next refresh; a call being set up at that moment may retry. |
| Add a new key version | A new master key is appended to the key file (old keys stay), made current, and every stored credential is re-encrypted under it. | Nothing. Make a new backup afterwards: a backup holds the key file as it was at backup time. |
| Re-encrypt now | Repeats the re-encryption (also after an interruption), and re-wraps the keys of encrypted recordings; a large number continues in the background. Safe to run at any time. | The counts of secrets and recordings still under an older key go to zero. |

If adding a key is interrupted (API restart, power loss) nothing becomes unreadable: all key versions stay in the key file. Never remove a version from that file by hand: the page lists the versions that are still needed, and older backups need theirs as well. Press **Re-encrypt now** to finish. Secret values are never shown, in the panel, job logs or the audit log.

## Expected result

Counts on the Drift tab show "in sync" for the files you expect.

## Validation button

Edit a harmless managed file on the server and press Scan now: it shows "drifted".

## Common errors

| Error | What to do |
|---|---|
| "unknown baseline" | No baseline exists yet. Accept the current state if you trust it. |
| Secret files | Files with secrets show hashes only, never content. |
| "ARI did not accept the new password" | The old password was restored. Check `journalctl -u asterisk` (Where: VPS SSH) and that the HTTP server listens on 127.0.0.1:8088. |
| "coturn is not listening after the restart" | The old secret was restored. Open WebRTC & Devices and run the TURN probe. |
| "the master key file has an unexpected format" | Nothing was changed. The file must be the one written by the installer; restore it from a backup if damaged. |
| Re-encryption reports secrets remaining | A value could not be decrypted (damaged copy). All other values stay readable; restore the damaged one from a backup, then Re-encrypt now. |

## Rollback

Reconcile restores the baseline file; if its validation fails the drifted content is put back.

## Evidence to export

The History section of each set and the audit log.
