# Backup, restore and disaster recovery

Release 0.7.x (Phase 12, hardened in Phase 13). Status: **IMPLEMENTED**; targeted specs passed (see "Reported targeted runs" in [TESTING.md](TESTING.md)); the full-suite run and the live checks decide TESTED and VERIFIED. Nothing here is marked VERIFIED.

Everything below is done from the admin panel (**Backups**, **Recovery Center**). The server console is needed only for the root-only steps that the panel deliberately cannot do (pinning a release key, rebuilding a server).

## 1. What a backup contains

| Included | Why |
|---|---|
| The MongoDB database (all collections) | settings, accounts, SIP configuration, call history, billing ledger, audit chain |
| `/etc/betazen-sip/master.key`, `api.env`, `runtime.env`, `domain.env` | the key that decrypts the vault, and the controller's own configuration |
| The generated Asterisk configuration and its kept revisions | to put a known-good SIP configuration back |
| Recordings (only when you tick "Include call recordings") | large; off by default |

**Not included (ADR-48):** database root and admin credentials, TLS private keys, SSH keys, WireGuard keys. These are root-only secrets. Because they are not in the backup, the API (which runs unprivileged) can read the encrypted archive for off-site upload without gaining any privilege. The installer creates new ones on a replacement server.

`api.env`, `runtime.env` and `domain.env` are stored but never restored automatically: they describe one specific server.

## 2. Encryption and keys

Every backup is encrypted with `age` (X25519) to **two recipients**; either one can open it.

1. **Server key**: derived from the oldest master key (`HKDF`, label `backup-age-identity-v1`). Nothing new has to be kept secret on disk. It stops working if the master key is lost with the server.
2. **Owner key**: derived from your **owner passphrase** with scrypt (N=2^17, r=8, p=1, random salt), or an `age1...` public key you generate yourself offline. The passphrase is never stored; only the public recipient, the salt and the parameters are.

Set the owner key under **Backups > Encryption keys** (changing it needs a fresh verification). Passphrase rules: 16 to 256 characters; below 24 characters it needs three of lower case, upper case, digits and symbols.

**Download the recovery kit** (same tab, needs a fresh verification). It is a JSON file with the key parameters (salt, scrypt settings, recipient fingerprints, the off-site location). It contains **no secret**. Store it, with the passphrase, away from this server (password manager, printed copy in a safe).

Without the owner key, backups made on a lost server cannot be opened. The panel warns about this and the Recovery Center marks it as failed. Scheduling with the server key only is possible but must be accepted explicitly.

### Opening a backup by hand

On any machine with `age` and Node.js 20 or later:

```bash
# 1. rebuild your key from the recovery kit (asks for the passphrase, no echo)
node scripts/recovery/derive-backup-identity.mjs recovery-kit.json > key.txt
# 2. list or extract
age -d -i key.txt bk-YYYYMMDDTHHMMSSZ-xxxxxx.tar.age | tar -tv
age -d -i key.txt bk-YYYYMMDDTHHMMSSZ-xxxxxx.tar.age | tar -x
shred -u key.txt
```

The archive holds `manifest.json`, `mongo.archive.gz` and the files listed above. Restore the database with `mongorestore --archive=mongo.archive.gz --gzip --drop`.

## 3. Schedule and retention

**Backups > Schedule and retention** (needs a fresh verification):

- daily time in UTC (or off);
- include recordings in scheduled backups;
- keep the newest N backups (1 to 90) and every backup newer than D days (1 to 365).

Always kept in addition: the newest **verified** backup, the last 3 pre-upgrade and the last 3 pre-restore backups, any backup in use by a running restore, and at least one backup. The schedule is a systemd timer (`betazen-backup.timer`, `Persistent=true`, up to 5 minutes random delay). The page shows whether the setting has been applied on the server.

A backup first checks the free space (estimated size x 1.2 plus 2 GiB, and at least 10 % free afterwards) and refuses with `insufficient_space` otherwise.

## 4. Off-site copies (BLOCKED until you provide storage)

A backup that exists only on the same VPS does not survive losing the VPS. Off-site upload needs **your** S3-compatible storage: endpoint (https), region, bucket, prefix and an access key. Until you enter them, the Backups page and the Recovery Center show **BLOCKED**; the software does not pretend otherwise.

- Only the encrypted archive and its public sidecar leave the server.
- Credentials are stored encrypted in the vault and are write-only in the panel.
- Private-network endpoints are refused unless you tick the explicit option (for storage you run yourself, for example MinIO over the VPN).
- A single upload is limited to 5 GiB (no multipart upload yet; a larger archive is refused with `too_large`).
- Off-site retention (7 to 3650 days) never deletes the newest uploaded backup.
- **Remote backups** lists backups found in the bucket that this server does not have; **Fetch** brings one back (needs a fresh verification). This is the first step on a replacement server.

## 5. Verify (restore drill)

Press **Verify** on a backup. The server decrypts it, restores the database into a scratch database (`bzdrill_xxxxxx`), compares every collection count with the manifest, checks that the owner account and the migration list exist, and **always** drops the scratch database. Live data is not touched. With a remote MongoDB the drill is a weaker "dry run" and is labelled so.

If the backup was not made for this server's key, the drill asks for your passphrase.

The newest verified backup is protected from retention. A backup that has never been verified is only a hope; the Recovery Center warns after 30 days without a drill.

## 6. Restore

**Backups > Restore** (needs a fresh verification and a typed `RESTORE <backup id>`).

Scopes: **database**, **asterisk** (generated files and kept revisions), **recordings** (only files that are not newer), **master key** (only for a backup from another server, with an extra confirmation).

Sequence:

1. Maintenance mode on, outbound calls blocked (the previous kill-switch state is remembered).
2. Wait for active calls to end (0 to 3600 s). On timeout the run stops in `drain_timeout` and keeps outbound blocked until you **force** or **cancel**. Inbound calls are not refused during the wait.
3. A **pre-restore snapshot** is taken. If it fails, nothing is changed.
4. The API stops, data is replaced, migrations run if the backup is older, the API starts and its health is checked.
5. On any failure from step 4 on, the snapshot is put back automatically (`rolled_back`). If even that fails (`rollback_failed`), use the console runbooks in the Recovery Center.
6. Maintenance mode ends and the kill switch returns to its earlier value.

The progress view keeps polling while the API restarts and tolerates a gap of up to 3 minutes. A backup from a **newer** schema than this release is refused (`newer_schema`).

## 7. Disaster recovery on a fresh server

1. Order a fresh Ubuntu 24.04 VPS. Run the installer ([INSTALLATION.md](INSTALLATION.md)); it creates new root-only secrets.
2. If you use the Update Center, pin your release key: `sudo bash install.sh --release-key=/path/to/release-signing.pub`.
3. Get the backup onto the server:
   - from off-site storage: open the new panel, enter the off-site settings and use **Fetch**; or
   - by hand: copy `bk-....tar.age` and `bk-....meta.json` to `/var/lib/betazen-backups/` (owner `root`, group `betazen-api`, mode 0640), then press **Backups** to refresh.
4. **Restore** with scopes database and asterisk, and **master key** (the backup is foreign to this server). Enter your owner passphrase.
5. Re-issue TLS certificates (Domains & SSL), re-enter secrets that were encrypted with a key you did not restore (SMTP password, off-site keys, if the master key scope was skipped), update DNS to the new IP.
6. Re-apply the SIP configuration from the SIP page, then run the test calls from the setup guide.

## 8. RPO and RTO

**Not claimed.** The recovery point equals the age of your newest backup (daily schedule = up to 24 hours of data). The recovery time depends on archive size, disk speed and network. Measure both by running a drill on your real data and write the numbers down; this software only provides the timings of each run.

**WireGuard keys are not in backups (Phase 5).** The server's WireGuard private keys live in root-only files that the backup does not contain (ADR-48 and ADR-70). After a restore onto a new server, open VPN Manager, apply the VPN again (new server keys are created) and re-issue the peer files; the office router needs the new server public key.

## 9. Single-server limits

This is a single-server design. There is no replication or failover. The off-site copy and a rehearsed disaster-recovery run are the protection against losing the server. Multipart off-site upload, network and VPN rollback (needs the Phase 5 Network Planner) and encryption of recordings at rest are not implemented.

## 10. Phase 13 hardening

- **IVR prompt recordings are in every backup.** The content-addressed files in `/var/lib/betazen-prompts` are a `prompts` component of the archive. Restoring the database also restores the prompts it references (existing files are never overwritten; every file's SHA-256 must equal its name). "IVR prompt recordings" can also be chosen as a restore scope on its own. An older backup without the component restores as before and shows a warning.
- **Not-yet-uploaded backups are held.** When off-site storage is configured, a new backup is held on this server until its upload is verified. Pruning never removes a held backup, and deleting one needs the typed phrase `DELETE NOT UPLOADED` plus a fresh verification. Removing the off-site configuration releases every hold.
- **Archive integrity code.** Every backup has an HMAC-SHA-256 over its sidecar (id, size, SHA-256, components, recipients), keyed from the master key. Backups made on this server show `integrity: local`. A backup fetched from off-site is `verified` when the code matches. A fetched archive with a missing or wrong code is refused with `archive_unauthenticated`; the owner may import it anyway by typing `IMPORT UNAUTHENTICATED` (needs a fresh verification). It then shows `unverified`, and restoring it needs an explicit acceptance. After a master-key replacement during disaster recovery, backups made under the old key show `unverified` until you accept them once.
- The integrity code proves the sidecar was made by a holder of this server's master key. It does not replace the archive's own encryption and SHA-256 check, and it cannot protect against someone who has the master key.
