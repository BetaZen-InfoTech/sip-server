# Deployment, releases and updates

Release 0.7.x (Phase 12). Status: **IMPLEMENTED**, tests written; live checks pending (see [TESTING.md](TESTING.md)). The release signing key and the release hosting URL are **owner inputs**: until you provide them the Update Center stays BLOCKED.

## 1. Build a release

```bash
bash scripts/build-release.sh          # builds the API, the panel and the release tree
```

Outputs in `dist-release/`:

- `betazen-sip-<version>.tar.gz`: `install.sh` and the `release/` tree;
- `release-manifest.json`: **unsigned** manifest (schema 1).

The manifest names the version, channel, publish time, the oldest version it may upgrade from, supported OS and architecture (Ubuntu 24.04, x86_64), the artifact file with its size and sha256, the sha256 of `install.sh`, the migration ids it contains, which of them are irreversible, whether the upgrade is disruptive or restarts Asterisk, the changelog and rollback notes.

## 2. Sign it

You hold an Ed25519 key pair. The private key never goes on the server.

```bash
openssl genpkey -algorithm ED25519 -out release-signing.key       # once; keep it offline
openssl pkey -in release-signing.key -pubout -out release-signing.pub
bash scripts/sign-release.sh dist-release/release-manifest.json release-signing.key
# writes dist-release/release-manifest.json.sig  (base64 of the raw 64-byte signature)
```

`sign-release.sh` never prints the key.

## 3. Host it

Any static HTTPS host. Layout under your base address:

```
<base>/<channel>/release-manifest.json        <base>/<channel>/release-manifest.json.sig     (what "check" reads)
<base>/<version>/release-manifest.json        <base>/<version>/release-manifest.json.sig
<base>/<version>/betazen-sip-<version>.tar.gz
```

`<channel>` is `stable` or `beta`. Without a hosting URL you can still use the **server inbox**: copy `release-manifest.json`, its `.sig` and the tarball to `/var/lib/betazen-sip/updates/inbox/` and choose "Check server inbox" in the panel.

## 4. Pin the key on the server (console only)

```bash
sudo bash install.sh --release-key=/path/to/release-signing.pub
```

The file must be an Ed25519 public key. The installer stores it as `/etc/betazen-sip/release-signing.pub` (0644) and prints its SHA-256 fingerprint. **The panel can never set or change this key**, so a stolen panel session cannot make the server trust other releases. Without it the Update Center shows BLOCKED.

## 5. The Update Center flow

**Update Center** shows the installed version, kept releases, the pinned key fingerprint, the update source (https address and channel; saving needs a fresh verification) and the checked release.

1. **Check**: reads the manifest and signature, verifies them in the controller, stores the verified manifest. Refuses an older or equal version (`not_newer`), an installed version below `minUpgradeFrom` (`upgrade_path_unsupported`), an unsupported OS or architecture (`os_unsupported`), a missing key (`signing_key_missing`). The changelog is shown as plain text, never as HTML.
2. **Upgrade** (typed `UPGRADE <version>`, fresh verification, drain wait 0 to 3600 s, optional "continue anyway"):
   1. stage: the privileged helper downloads the release again, verifies the signature a second time, the artifact size and sha256, the sha256 of `install.sh`, checks the tar listing (no absolute paths, no `..`, no links) and extracts it;
   2. a **pre-upgrade backup** (the upgrade stops if it fails);
   3. **drain**: outbound calls blocked, wait until active calls reach zero or the timeout. It runs when the release is marked `disruptive` or `restartsAsterisk`, or when you tick "drain anyway". On timeout the run waits in `drain_timeout` until you continue or cancel;
   4. **apply**: `install.sh --upgrade` in a detached systemd unit, so the API restarting does not stop it;
   5. **health check**; on failure the helper switches back to the previous release and restarts the services (`rolled_back`).
3. The page keeps polling during the API restart (gap of up to 3 minutes tolerated) and the run is resumed by the new API process.

`disruptive` means service is interrupted; `restartsAsterisk` means calls in progress end. Inbound calls are not refused during the drain and survive an API restart, but not an Asterisk restart.

## 6. Rolling back

| Method | When | Effect |
|---|---|---|
| **Code** | the newer release applied no migration the previous code does not know | switches `current` to the kept release directory, restarts the API and agent; data is kept |
| **Code and restore** | the upgrade applied migrations (`rollback_needs_restore` otherwise) | restores the pre-upgrade backup, then switches the code. **Data created after the upgrade is lost** (it stays in the pre-restore snapshot) |

Both need a typed `ROLLBACK` and a fresh verification. Console equivalent for the code switch: `sudo bash install.sh --rollback` (refused when the database has migrations the target release does not know).

## 7. Installer flags added in Phase 12

| Flag | Meaning |
|---|---|
| `--release-key=FILE` | pin the Ed25519 release public key (see section 4) |
| `--upgrade` | only on an existing installation; runs the idempotent path and prints `BZ-INSTALL-RESULT ok version=<v>` or `BZ-INSTALL-RESULT failed stage=<s>` |
| `--rollback` | switch `current` to the previous release, restart, health check |

`--repair` and `--uninstall` are still not available. The new stage `s150_ops` installs `age` and the MongoDB database tools and creates the ops directories and the backup units; a failed tool install is a warning (backups then report `tools_missing`), not a failed install.

## 8. Limits

- One server. No staged or canary rollout.
- Upgrades are signed-release only. There is no "update from git".
- Release hosting and the signing key are yours; this repository ships the tooling only (INS-11 partial).

## 9. Phase 13: what changes for a deployment

- **Stages.** `s152_sip_guard` and `s155_hardening` run on every install and upgrade (see [INSTALLATION.md](INSTALLATION.md) section 10). Neither needs a flag.
- **Port 3002** (WebSocket ticket check) is loopback only and has no firewall rule. Nginx must have `ngx_http_auth_request_module` (Ubuntu's `nginx`, `nginx-core` and `nginx-full` packages have it). The installer refuses to continue without it, because without the check `/rtc/ws` would be unauthenticated.
- **Environment.** `BETAZEN_WS_AUTH_HOST` (loopback address only, default `127.0.0.1`) and `BETAZEN_WS_AUTH_PORT` (default `3002`, `0` switches the listener off for tests). They are not secrets and need no change.
- **Client change.** WebRTC clients must send a ticket (`?bzt=...`) obtained from `POST /v1/webrtc/session` or `/v1/webrtc/ws-ticket`. For a rollout, switch the ticket mode to `monitor` (up to 7 days) in SIP security > WebSocket access, update the clients, watch the "without ticket" counter fall to zero, then return to `enforce`.
- **Rolling back.** The code rollback of the Update Center works when migration `0011_hardening` was not applied; after it was applied use a restore of the pre-upgrade backup (the Update Center says which). The nginx and systemd changes are managed files that the previous release's installer rewrites.
- **Checks after a deployment** are listed in [TESTING.md](TESTING.md) (Phase 13 live checks 1 to 13). Until they have run, none of the Phase 13 controls is VERIFIED.
