# Deployment, releases and updates

Release tooling and update flow (Phase 12, INS-11 pipeline of the gap round; one-command install from GitHub Releases, INS-14, release 0.9.1). Status: **IMPLEMENTED**; the signing and publishing scripts, the bootstrap, the online install and the installer signature chain are **TESTED** with a throwaway key over `file://` (`release-pipeline.spec.ts`, `online-install.spec.ts`). The first GitHub release, `v0.9.1`, was published by the workflow on 2026-12-16 (unsigned); its download, verification and unpack steps were checked from the development PC, and no real server has run the one-command install. The release signing secret is an **owner input**: until it is set in GitHub, releases are unsigned (section 13). See [TESTING.md](TESTING.md) for the live checks.

## 1. Build a release

```bash
bash scripts/build-release.sh          # builds the API, the panel and the release tree
```

Outputs in `dist-release/`:

- `betazen-sip-<version>.tar.gz`: `install.sh` and the `release/` tree;
- `betazen-sip-<version>/release-manifest.json`: **unsigned** manifest (schema 1), one per version (a copy with the same bytes is written to `dist-release/release-manifest.json`).

The manifest names the version, channel, publish time, the oldest version it may upgrade from, supported OS and architecture (Ubuntu 24.04, x86_64), the artifact file with its size and sha256, the sha256 of `install.sh`, the sha256 of `release/MANIFEST` (`bundleManifestSha256`, INS-11), the migration ids it contains, which of them are irreversible, whether the upgrade is disruptive or restarts Asterisk, the changelog and rollback notes.

## 2. Sign it

You hold an Ed25519 key pair. The private key never goes on the server.

```bash
openssl genpkey -algorithm ED25519 -out release-signing.key       # once; keep it offline
openssl pkey -in release-signing.key -pubout -out release-signing.pub
bash scripts/sign-release.sh dist-release/betazen-sip-<version>/release-manifest.json release-signing.key
# writes dist-release/betazen-sip-<version>/release-manifest.json.sig  (base64 of the raw 64-byte signature)
```

`sign-release.sh` never prints the key.

## 3. Host it

`bash scripts/publish-release.sh --dist dist-release --version <v> --pubkey release-signing.pub --out site/` checks everything first (signature against your public key, tarball size and SHA-256, `installerSha256`, `bundleManifestSha256`, version, channel) and then writes the tree below plus `release-signing.pub`, `bootstrap.sh` and `SHA256SUMS`. A published `<version>/` is immutable. Upload `site/` unchanged; the HTTPS host and the key are yours (nothing is generated into the repository). The first install from this tree is described in [INSTALLATION.md](INSTALLATION.md) section 2a.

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

`--repair`, `--config=FILE`, `--allow-call-drop` and `--uninstall` were added later (see [INSTALLATION.md](INSTALLATION.md) sections 11 and 13). The stage `s150_ops` installs `age` and the MongoDB database tools and creates the ops directories and the backup units; a failed tool install is a warning (backups then report `tools_missing`), not a failed install.

## 8. Limits

- One server. No staged or canary rollout.
- Upgrades are signed-release only. There is no "update from git".
- Release hosting is GitHub Releases (section 13); the private signing key is yours and is not in the repository (only the public key, `release-signing.pub`, is). The Update Center does not read GitHub Releases yet (section 13).

## 9. Phase 13: what changes for a deployment

- **Stages.** `s152_sip_guard` and `s155_hardening` run on every install and upgrade (see [INSTALLATION.md](INSTALLATION.md) section 10). Neither needs a flag.
- **Port 3002** (WebSocket ticket check) is loopback only and has no firewall rule. Nginx must have `ngx_http_auth_request_module` (Ubuntu's `nginx`, `nginx-core` and `nginx-full` packages have it). The installer refuses to continue without it, because without the check `/rtc/ws` would be unauthenticated.
- **Environment.** `BETAZEN_WS_AUTH_HOST` (loopback address only, default `127.0.0.1`) and `BETAZEN_WS_AUTH_PORT` (default `3002`, `0` switches the listener off for tests). They are not secrets and need no change.
- **Client change.** WebRTC clients must send a ticket (`?bzt=...`) obtained from `POST /v1/webrtc/session` or `/v1/webrtc/ws-ticket`. For a rollout, switch the ticket mode to `monitor` (up to 7 days) in SIP security > WebSocket access, update the clients, watch the "without ticket" counter fall to zero, then return to `enforce`. While the mode is `monitor`, the Setup Center shows the `security.ws_tickets` item as a warning; it turns done in `enforce`.
- **Rolling back.** The code rollback of the Update Center works when migration `0011_hardening` was not applied; after it was applied use a restore of the pre-upgrade backup (the Update Center says which). The nginx and systemd changes are managed files that the previous release's installer rewrites.
- **Checks after a deployment** are listed in [TESTING.md](TESTING.md) (Phase 13 live checks 1 to 13). Until they have run, none of the Phase 13 controls is VERIFIED.

## 10. Release pipeline checks (INS-11, INS-13)

- `apps/api/test/ops/release-pipeline.spec.ts` runs sign, publish, bootstrap and the installer chain check with a throwaway key and a tiny fake release, and shows that a tampered manifest, tarball or signature, a swapped key and a wrong fingerprint are refused. It does not replace a real release.
- `scripts/live/ins13-drill.sh` is the **live drill** for a disposable clean Ubuntu 24.04 server: two clean installs, SIGKILL mid-stage and resume, repair, a signed upgrade from the inbox, a forced failed upgrade with rollback, a port scan, and an evidence JSON. It refuses to run when it finds a production marker (`/etc/betazen-sip/PRODUCTION`), an installation it did not create, active calls, or when the hostname is not given. It has **not been run**: INS-13 stays BLOCKED until it is, on a server you can wipe.

## 11. Upgrading from 0.7.0 to 0.8.0

The real upgrade, stage by stage, with what each one changes and what you must do afterwards, is [INSTALLATION.md](INSTALLATION.md) section 15. In short:

- Back up, then upgrade through the Update Center (signed release) or `install.sh --upgrade` on the console. Migrations **0010 to 0016** run in order (release 0.8.1 adds **0017**, recording encryption); none drops or rewrites owner data.
- Always-stages that are new since 0.7.0: `s147_meta_tls`, `s152_sip_guard`, `s155_network`, `s155_setup_ops`, `s155_hardening` (and `s150_ops` gains a backup hold directory). No new public port.
- Behaviour that starts **off or in monitor mode** so nothing existing breaks: WebSocket ticket (monitor, 7 days), the fail2ban SIP jail (disabled), loose endpoint limits, AI disclosure templates not required for existing application agents.
- **Rollback.** After migration 0011 (and later) a code-only rollback is refused; use "code and restore" (data created after the upgrade is lost, it stays in the pre-restore snapshot).
- **You do afterwards:** approve an AI disclosure template if you use application agents, review SIP security and enable the SIP jail, move WebRTC clients to tickets and then enforce, run the Diagnostics and the Configuration Center drift scan, and open the setup wizard to see which steps still need your input.
- **Owner input still needed for the release pipeline itself:** your Ed25519 signing key, an HTTPS host, and (for the drill in section 10) a disposable clean Ubuntu 24.04 server.

### Details of the pipeline that are easy to miss

- **Channel pointer.** `publish-release.sh` never moves `<channel>/release-manifest.json` back to an older version: it prints "left unchanged" and still publishes `<version>/`. Pass `--allow-downgrade` to move the pointer back on purpose.
- **Optional `bundleManifestSha256`.** Manifests signed for 0.7.0 do not have it and stay valid in the helper and the Update Center. When the signed manifest has it, the helper (`update-stage`) checks it against the staged `release/MANIFEST`, and `install.sh` (when `release-manifest.json` and its `.sig` sit next to it, as `bootstrap.sh` places them) checks signature, `installerSha256`, `bundleManifestSha256` and the per-file manifest, and fails closed when a manifest is present but no key is pinned.
- **Bootstrap hand-over.** `bootstrap.sh` runs `install.sh` as a child and exits with its status (it does not `exec`), so its temporary directory is removed. It does not detach from your SSH session: run it inside `tmux`/`screen`, or, if the session drops, run `install.sh` from `/root/betazen-sip-<v>/` again (it resumes).
- **The drill** (`scripts/live/ins13-drill.sh`) needs `--bootstrap-sha256` (the downloaded `bootstrap.sh` is checked before it runs as root) and a `--from` release that already ships `--repair`; `--from` and `--to` must be adjacent releases. It places an empty placeholder backup file so the uninstaller's "fresh backup" guard lets the wipe through: acceptable only on a disposable server.

## 12. Upgrading from 0.8.5 to 0.9.0 (Bizenly deep integration)

Release 0.9.0 is a single-server upgrade of the same product. It adds one migration, **`0018_bizenly_integration`**, a scheduler, a documentation portal and an nginx location. Read [BIZENLY_UPGRADE_PLAN.md](BIZENLY_UPGRADE_PLAN.md) for the plan and the compatibility assessment. This is how it behaves in a real upgrade:

- **Take a backup first.** The Update Center takes a pre-upgrade backup by itself (`pre_upgrade_backup` step, kept so that "code and restore" can use it); take your own fresh backup as well before the first 0.9.0 upgrade of a production server (Backups, **Create backup**, and copy it off the server, [BACKUP_RESTORE.md](BACKUP_RESTORE.md)).
- **The migration is additive.** It creates 17 new collections (all listed in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md)), adds optional members to the `did_numbers` validator and backfills only fields that are missing. It never drops, renames or rewrites existing data, never touches an `_id`, never tightens a validator against existing documents and is idempotent. A second run changes nothing. It also adds three indexes on `did_numbers` and one on `call_sessions`; on a very large `call_sessions` collection the index build can take a moment while the API runs.
- **It is irreversible.** The database has no down-migration. The release is built with `IRREVERSIBLE_MIGRATIONS=0018_bizenly_integration`, the signed manifest lists it, and the Update Center and `install.sh --rollback` follow the existing rule: a release older than 0.9.0 refuses a database that has migration 0018, and a code-only rollback is refused (`rollback_needs_restore`). The way back is **code and restore** (section 6): the pre-upgrade backup is restored and the code is switched. Data created after the upgrade, including anything Bizenly provisioned, is lost on that path (it stays in the pre-restore snapshot). Do not roll back casually after Bizenly has started using the integration.
- **What changes for existing data after the migration.** Every existing DID gets the lifecycle fields: enabled DIDs become provider status `active` (recorded as source `migration`; you had put them in service), disabled DIDs `unknown`; allocation status `assigned` or `available`; an open history row per allocation. Existing Bizenly applications get an entitlements row that keeps today's behaviour; they do **not** get the four new scopes automatically. Existing tenants of Bizenly applications get workstation and agency rows.
- **What you do after the upgrade.** For each Bizenly application: open Integrations, Bizenly integration, Permissions, grant the new scopes if the application should use the new namespace; Overview, **Integration settings**, set the entitlements (everything defaults to denied); check the Setup Wizard.
- **What starts running.** The API process starts one scheduler (`bzScheduler`) after the orphan sweeper: reservation expiry, DID release and quarantine, the capacity gate tick, workstation resume, integration health, DID health, usage events and hourly reconciliation. It stops first at shutdown and waits for running jobs. No new process, port or dependency.
- **The nginx location.** `install.sh` writes `betazen-public-api.conf` on every install and upgrade; it now has `location ^~ /docs/bizenly`, proxied to the API on loopback with the same limits, including only the HSTS snippet (not `betazen-headers.conf`: the application sends its own CSP with a per-response nonce, and a second CSP would block the portal's script). After the upgrade check `curl -sI https://<api-host>/docs/bizenly`. `bz-helper` needs no change because it only includes the snippet. Use the real host in the check; the documented `sip-api.betazeninfotech.com` is only the default name.
- **Docs and the panel.** The Documentation Center bundles `docs/**/*.md`, so the new and changed documents appear in the panel with the release; no code change was needed.
- **No change to the supported topology.** Still one server, no Kamailio or RTPengine, no new public port.

Checks after the upgrade: the Update Center health checks pass; `GET /v1/openapi.json` lists the 56 `bz*` operations; the old `/v1/bizenly/*` routes and an old application token still work; a test call still completes; Integrations, Bizenly integration, Overview shows the application; the live checks of [TESTING.md](TESTING.md). Nothing about this upgrade has been run on a real server in this repository's records: do the drill on the dev server first.

## 13. Publishing a release on GitHub (INS-14, ADR-141)

The release process as it is now:

1. **Bump the version** in `package.json` (and keep `INSTALLER_VERSION` in `install.sh`, the SDK versions and the documents in step by hand; the release workflow takes the version from `package.json` only), add the changelog entry, and set the release metadata in `scripts/release.env` if it differs from the last release (`CHANNEL`, `MIN_UPGRADE_FROM`, `IRREVERSIBLE_MIGRATIONS`, `DISRUPTIVE`, `RESTARTS_ASTERISK`, `ROLLBACK_NOTES`). `build-release.sh` reads this file; a variable already set in the environment wins. Keep an `IRREVERSIBLE_MIGRATIONS` entry for as long as `MIN_UPGRADE_FROM` is older than the release that introduced the migration. `CHANNEL=beta` makes the release a GitHub pre-release, which the one-command install does not pick.
2. **Push to `main`.** The `ci` workflow runs.
3. **The `release` workflow** (`.github/workflows/release.yml`) starts when `ci` finished green for a push to `main` (it can also be started by hand with `workflow_dispatch`, from `main` only). It reads the version from `package.json`; if a release `v<version>` exists already it does nothing, so only the first green commit of a version is released (the workflow never replaces a release; whether a person with write access can replace its files by hand depends on the repository's "immutable releases" setting, which is worth turning on). It has two jobs, so that the signing key never meets code that came from npm. The job `build` runs `npm ci` and `scripts/build-release.sh` with a read-only token and no secrets, and hands over the archive and the unsigned manifest as an artifact. The job `publish` starts from a fresh checkout and runs no npm: it signs the manifest when the secret exists, collects and checks the files with `scripts/release-assets.sh` (signature against `release-signing.pub` of that commit, every hash), runs the installer of that commit in its verify-only mode against exactly those files (no install is run), and creates the GitHub release with the notes (install line, fingerprint or "not signed" notice, `SHA256SUMS`, changelog).
4. **Release files:** `release-manifest.json`, `betazen-sip-<version>.tar.gz`, `install.sh`, `SHA256SUMS`, and for a signed release `release-manifest.json.sig` and `release-signing.pub`.

**Signing.** The private key (Ed25519, PEM) was generated on the owner's workstation and is kept outside the repository; it must never be committed. The public key is `release-signing.pub` in the repository root; its fingerprint (SHA-256 of the DER public key) is `572c63a5982eccdab1fd3c8c1d4fe33071c9958c484841dc2cf88f1640ab522a` and is built into `install.sh` as `RELEASE_KEY_SHA256`. To turn signing on, add the secret once. The job `publish` runs in the GitHub environment `release` (created by the first run of the workflow, or by hand): GitHub, Settings, Environments, `release`, Add environment secret, name `RELEASE_SIGNING_KEY`, value the whole PEM text of the private key. In the same place set "Deployment branches and tags" to `main` only, so that a workflow on another branch cannot read the key; a required reviewer can be added there too. (A repository secret of the same name under Settings, Secrets and variables, Actions also works, but every workflow on every branch can read it.) Until it exists, the workflow publishes the release **unsigned**, prints a warning and says so in the job summary and in the release notes. A release that is already published is not changed afterwards; the next version is the first signed one.

**Rotating the key.**

1. Generate a new Ed25519 pair on a workstation (`openssl genpkey -algorithm ED25519 -out new.pem`; `openssl pkey -in new.pem -pubout -out release-signing.pub`).
2. Replace `release-signing.pub` in the repository and `RELEASE_KEY_SHA256` in `install.sh` with the new fingerprint (`openssl pkey -pubin -in release-signing.pub -outform DER | sha256sum`), and replace the secret `RELEASE_SIGNING_KEY`. Release a new version.
3. A server that **pinned the old key** accepts only releases signed by the old key (and refuses an unsigned one). On such a server pin the new key on the console first: `sudo bash install.sh --release-key=FILE` with the new public key, then run the one-command line. The panel can never change the pinned key.
4. A new server pins whatever key signed the release it installs from, after checking its fingerprint against `RELEASE_KEY_SHA256` in the downloaded `install.sh` (or `--key-sha256`).

**Lowest accepted newest release.** `ONLINE_MIN_RELEASE` in `install.sh` is the oldest version the one-command line accepts as "the newest release" (somebody who can replace release files could otherwise hand out an old, validly signed release to new servers). Raise it in the same commit as a release that fixes a security problem. `--release=X.Y.Z` still installs an older version on purpose.

**Self-hosted mirror.** To serve releases from your own HTTPS host instead of GitHub (and for the Update Center feed), keep using `scripts/sign-release.sh`, `scripts/publish-release.sh` and `scripts/bootstrap.sh` as in sections 2 to 3 and [INSTALLATION.md](INSTALLATION.md) section 2a.

**Known gap.** The Update Center reads `<base>/<channel>/release-manifest.json` and does not follow redirects, so it cannot read GitHub Releases yet. Servers on GitHub releases upgrade by running the one-command line again; the Update Center works with a mirror made by `publish-release.sh`.

## 14. Upgrading an existing installation to 0.9.1

- **How.** Run the one-command line ([INSTALLATION.md](INSTALLATION.md) section 0) on the server, or copy the 0.9.1 tarball and run `install.sh` from it (section 3), or use the Update Center with a mirror. The one-command line refuses to go to an older release than the one installed.
- **What changes.** The installer and the release tooling. There is **no new database migration** (the newest is `0018_bizenly_integration`), so the rollback rules of section 12 do not change. The installer runs the same path as every upgrade: one-time stages skipped by their markers, then the always-stages, among them `s110_app_release` (new immutable release, atomic switch, services restart as in any upgrade). Data, secrets, certificates and the pinned release key stay. Nothing was added to the public ports or the firewall.
- **If 0.9.1 is unsigned and the server pins a key,** the one-command line refuses it (section 13); a server that pins no key accepts it with a warning.
- **Not run yet.** This upgrade has not been run on a real server; try it on the development server first and keep a fresh backup ([BACKUP_RESTORE.md](BACKUP_RESTORE.md)).
