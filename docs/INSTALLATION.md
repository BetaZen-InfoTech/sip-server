# Installation

> **Installer** (`INSTALLER_VERSION` 0.9.0 in the file; release 0.9.1 adds the one-command install, INS-14, and the reliability changes, INS-15).
> It installs the infrastructure layer plus the controller application: Node.js runtime, MongoDB (local) or a connection to your
> MongoDB (remote), owner admin API, public `/v1` API, the privileged agent and the admin panel, served over HTTPS on the server IP
> (and on `sip-admin.<your-domain>` once you activate a certificate, see [DNS_SSL_SETUP.md](DNS_SSL_SETUP.md)).

## 0. One-command install and upgrade (release 0.9.1, INS-14, ADR-141)

On a fresh Ubuntu 24.04 server, as root (or with `sudo`):

```bash
curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash
```

Options go after `bash -s --`, for example `... | sudo bash -s -- --domain=example.com --detach`. The same online mode starts when you run `install.sh` as a file and there is no `release/` directory next to it (a normal install, `--check`, `--dry-run`, also with `--repair`). Run as a file, `--upgrade`, `--rollback`, `--uninstall`, `--release-key` and `--help` never download anything; piped from `curl`, every option except `--help` and `--version` first fetches the newest release and runs its installer.

What it does, in order:

1. Takes the newest **stable** release of `BetaZen-InfoTech/sip-server` from GitHub Releases (or `--release=X.Y.Z`; a beta release is a GitHub pre-release and is not taken).
2. Checks it before anything from it runs: the Ed25519 signature of `release-manifest.json` against the release key (if the release is signed), then size and SHA-256 of the archive, of `install.sh` and of `release/MANIFEST` against the manifest. The archive is refused if it has paths outside `betazen-sip-<version>/`, `..`, links or special files.
3. Unpacks it to `/root/betazen-sip-<version>` and runs the installer from that bundle with the options you gave (the options of the online mode itself are not passed on).
4. The bundle is unpacked and checked in a directory of its own and moved into place only when everything matched: a failed check leaves nothing behind. One such run at a time (a second one stops with `another one-command install is running`, or follows the log of a running `--detach` installation).
5. Running the same command again later **upgrades** the installation; data is kept. A release older than the installed one is refused (`this server runs N, which is newer ...`); use `--rollback` to go back.

The command needs `curl`, `openssl`, `tar`, `gzip`, `sha256sum`, `base64` and `sed`; if one is missing and `apt-get` exists, they are installed first.

| Online option | Meaning |
|---|---|
| `--release=X.Y.Z` | install that published version instead of the newest one |
| `--key-sha256=HEX` | accept only a release signed by the key with this fingerprint (SHA-256 of the DER public key, printed on the release page); implies `--require-signature` |
| `--require-signature` | refuse a release that has no signature |
| `--detach` | run the installation as the systemd unit `betazen-install` and follow its log; a dropped SSH session does not stop it. Run the same command again to attach to a run that is still going |

**What you are trusting.** A signed release is verified against the release key whose fingerprint is `572c63a5982eccdab1fd3c8c1d4fe33071c9958c484841dc2cf88f1640ab522a` (built into `install.sh`; public key in `release-signing.pub` in the repository root). The key is pinned on a first install, and from then on that server accepts only releases signed by it. **Until the repository secret `RELEASE_SIGNING_KEY` is set, releases are published unsigned**: an unsigned release is accepted on a server that pins no key, after a warning, and is checked by SHA-256 only, which means the install trusts GitHub over HTTPS. Use `--require-signature` to refuse that; a `--config` file with `RELEASE_KEY=` counts like `--key-sha256` with that key's fingerprint. The newest release is refused when it is older than the version this `install.sh` expects (`ONLINE_MIN_RELEASE`). Also, piping a script from the network into a root shell trusts the transport and whoever controls that address. To read the script first:

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh
less install.sh
sudo bash install.sh
```

The full trust model is in [SECURITY.md](SECURITY.md) section 18; how releases are published is in [DEPLOYMENT.md](DEPLOYMENT.md) section 13.

**What happens during the run**

- The installer shows a stage counter and the time of each stage. A first installation takes about 20 to 45 minutes, most of it the Asterisk build.
- On a first **interactive** installation without `--domain` it asks once for the base domain (Enter skips it; the panel or a later `--domain=` run can set it). It never asks in unattended runs, `--check`, `--dry-run`, `--upgrade`, `--repair` or `--detach`.
- Every `apt-get` call waits up to 10 minutes for the package lock (a new server runs `unattended-upgrades` at first); `apt-get update` is retried for about three minutes. A package configuration that an earlier run left unfinished (`dpkg --audit`) is finished at the start of the package stage.
- Downloads of Asterisk, Node.js and the MongoDB key are retried.
- With **less than 6 GB RAM and no swap**, a 2 GB `/swapfile` is created before the Asterisk build (needs 16 GB free disk; an existing swap or `/swapfile` is never replaced; uninstall does not remove it). The number of build jobs is limited by memory (one per 1.5 GB of RAM plus swap, at most one per CPU).
- The build prints a "still compiling" line every minute. If it fails, the last 40 lines of `/var/log/betazen-sip/asterisk-build.log` are shown. You can watch it from a second terminal: `tail -f /var/log/betazen-sip/asterisk-build.log`.
- If the hostname does not resolve, `127.0.1.1 <hostname>` is added to `/etc/hosts`.
- The preflight also checks that `nodejs.org` is reachable (not needed when the pinned Node.js is already installed).
- The summary reminds you to open the ports in your provider's own firewall (security groups at AWS, GCP, Oracle, Azure) if it has one.

**Not done yet.** No real server has run the one-command install; the tests use a fake release over `file://` and, in CI, a Linux job with a real pipe, root and systemd. The first GitHub release, `v0.9.1`, was published on 2026-12-16 and is **unsigned** (the signing secret is not set); against it only the download, verification and unpack steps have run, from the development PC, not an installation. The swap, dpkg-recovery, hostname and `--detach` paths have not run on a real Ubuntu server. The Update Center in the panel does not read GitHub Releases yet (section 2a).

## 1. Requirements

| Item | Minimum (refused below) | Blueprint production target |
|---|---|---|
| OS | Ubuntu 24.04 LTS, x86_64, **fresh and dedicated** | same |
| CPU | 2 vCPU | 16 vCPU |
| RAM | 3.5 GB | 64 GB |
| Free disk on `/` | 20 GB | 500 GB NVMe |
| Access | root over SSH + provider console | same |

The installer **refuses** to run on a server that already hosts something: other listening services,
running Docker containers, cPanel, or an Asterisk/MongoDB/PostgreSQL/Redis/Nginx/Apache/MySQL/coturn/Kamailio it
did not install. This protects existing workloads from package upgrades, service restarts and firewall changes.

## 2. Build the release bundle (workstation)

```bash
npm ci
bash scripts/build-release.sh      # → dist-release/betazen-sip-<version>.tar.gz (+ .sha256)
```

The bundle contains `install.sh` and `release/`: the prebuilt API (with its schema migrations), the admin panel, the lockfile
and `release/MANIFEST`, which lists the SHA-256 of every file. Preflight refuses a bundle whose files do not
match the manifest. Production dependencies are installed on the server from the lockfile with
`npm ci --omit=dev --ignore-scripts`.

## 2a. How releases are hosted (INS-11, ADR-94; INS-14, ADR-141)

Two ways to serve a release exist. The first is the one in section 0.

**GitHub Releases (the default one-command install).** The workflow `.github/workflows/release.yml` publishes a release after the `ci` workflow is green for a push to `main` whose version in `package.json` has no release yet. Release files: `release-manifest.json`, `betazen-sip-<version>.tar.gz`, `install.sh`, `SHA256SUMS` and, for a signed release, `release-manifest.json.sig` and `release-signing.pub`. `install.sh` (online mode) reads `https://github.com/BetaZen-InfoTech/sip-server/releases/latest/download/release-manifest.json` to find the newest stable version, then `.../releases/download/v<version>/<file>`. Nothing from the download runs before it is verified. How to publish, sign and rotate the key: [DEPLOYMENT.md](DEPLOYMENT.md) section 13.

**Your own HTTPS host (mirror).** `scripts/bootstrap.sh` and `scripts/publish-release.sh` stay as the way to serve releases from a static HTTPS host you control, and that layout is what the Update Center feed reads (below). On your workstation, once per release (the private key never leaves your machine; see [DEPLOYMENT.md](DEPLOYMENT.md)):

```bash
bash scripts/build-release.sh
bash scripts/sign-release.sh dist-release/betazen-sip-<v>/release-manifest.json /secure/release-ed25519.pem
bash scripts/publish-release.sh --dist dist-release --version <v> --pubkey release-signing.pub --out site/
# upload site/ unchanged to https://YOUR-HOST/PATH ; the command prints the bootstrap SHA-256 and the key fingerprint
```

On the new Ubuntu 24.04 server (root), the two values you check by hand are the bootstrap SHA-256 and the key fingerprint, both printed by `publish-release.sh` and kept by you outside the host:

```bash
curl -fsSLo bootstrap.sh https://YOUR-HOST/PATH/bootstrap.sh
echo 'BOOTSTRAP_SHA256  bootstrap.sh' | sha256sum -c -
sudo bash bootstrap.sh --base https://YOUR-HOST/PATH --version <v> --key-sha256 KEY_FINGERPRINT
```

`bootstrap.sh` downloads the public key and refuses it unless its SHA-256 equals the fingerprint you typed, verifies the Ed25519 signature of `<v>/release-manifest.json`, checks the tarball size and SHA-256 against that signed manifest, refuses archives with paths outside `betazen-sip-<v>/` or with links, extracts to `/root/betazen-sip-<v>`, pins the key, and runs `install.sh`. `install.sh` checks the chain again (manifest signature, `installerSha256`, `bundleManifestSha256`, then every file in `release/MANIFEST`). Options after `--` go to `install.sh`: `... --key-sha256 FPR -- --mongodb=remote --mongodb-uri-file=/root/mongo.uri`. A server that already pins a different key refuses the bootstrap. If the run stops, run `sudo bash /root/betazen-sip-<v>/install.sh` again (completed stages are skipped).

**Known gap: the Update Center.** The Update Center in the panel reads its own feed layout (`<base>/<channel>/release-manifest.json`, no redirects) and does **not** read GitHub Releases yet, because GitHub serves its files through redirects. Until that is added, upgrade by running the one-command line again (section 0), or point the Update Center at a mirror made with `publish-release.sh`.

Unattended installs: `sudo bash install.sh --config=/root/install.conf` (see section 11).

## 3. Run (VPS SSH shell, as root)

This is the manual path: you build or copy the release tarball yourself. For the normal case use the one-command install in section 0.

```bash
scp dist-release/betazen-sip-0.9.1.tar.gz root@<server>:/root/
ssh root@<server>
sha256sum betazen-sip-0.9.1.tar.gz          # compare with the .sha256 file
tar xzf betazen-sip-0.9.1.tar.gz
sudo bash betazen-sip-0.9.1/install.sh --check     # preflight only, changes nothing
sudo bash betazen-sip-0.9.1/install.sh --dry-run   # preflight + the stages that would run
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.9.1/install.sh
sudo tail -f /var/log/betazen-sip/install.log
```

### Domain and trusted certificate (recommended)

Before the run, create A records for `sip-admin.<domain>` and `sip-api.<domain>` with the server's IPv4 address. If you use Cloudflare, set them to DNS only (grey cloud). Then add the domain to the command:

```bash
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.9.1/install.sh --domain=example.com
```

At the end of the run the installer:

1. Saves the domain (unless the admin panel already has one).
2. Runs the same DNS check as **Domains & SSL**.
3. If `sip-admin` points at this server, requests a Let's Encrypt certificate for `sip-admin` (and `sip-api` if it points here too).
4. Serves both names with that certificate.

Renewal is automatic (`certbot.timer`). The domain is remembered in `/etc/betazen-sip/domain.env`, so later runs and upgrades need no flag. A run where the certificate is already valid changes nothing. If DNS is not ready yet, the run still succeeds: the panel stays on the self-signed certificate, and the next run, or **Domains & SSL**, issues the certificate. Use `--acme-email=you@example.com` to choose the Let's Encrypt contact address; the default is the owner's email.

### Database: local or remote MongoDB

On the first run the installer asks which database to use (or pass the choice as a flag). The choice is
remembered in `/etc/betazen-sip/install.conf`; later runs (upgrades) keep it.

| Option | What happens |
|---|---|
| `--mongodb=local` *(default)* | Installs **MongoDB 8.0** from the official repository (signing key pinned by fingerprint). Bound to 127.0.0.1, authentication on, internal keyfile, single-node replica set `rs0` (transactions), WiredTiger cache 25% of RAM. Creates the users `bz_root` (break-glass), `betazen_admin` (schema owner) and `betazen_api` (service, least privilege). Needs a CPU with AVX. |
| `--mongodb=remote` | Uses your MongoDB (Atlas, or a self-hosted replica set). Requirements: MongoDB **7.0+**, replica set or sharded cluster (transactions), **TLS** for any non-loopback host (`mongodb+srv://` or `tls=true`). The user in the URI needs readWrite and dbAdmin on the database (Atlas: "Read and write to any database" or a custom role). The installer checks all of this before it switches the release. |

Give the remote URI without putting it on the command line:

```bash
# 1) from a file (first line); delete the file afterwards
install -m 600 /dev/null /root/mongo.uri && nano /root/mongo.uri
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.9.1/install.sh --mongodb=remote --mongodb-uri-file=/root/mongo.uri
# 2) or interactively: run install.sh in a terminal without flags, choose 2, paste the URI (hidden input)
```

The database name is taken from the URI path (default `betazen_sip`). To rotate the remote credentials, run
the installer again with a new `--mongodb-uri-file`. Switching between local and remote on an existing
installation is refused (data would be left behind).

### Upgrading from v0.3

Run the v0.4 bundle the same way. It adds the stage `s115_agent` (agent service, root helper, sudoers rule,
certificate renewal hook), applies database migration `0002`, starts the public API on 127.0.0.1:3000 and
adds the ACME webroot and `/v1` to Nginx. Nothing is asked; your data and sessions stay.

### Upgrading from v0.2 (PostgreSQL)

Running the v0.3 (or newer) installer on a v0.2 server installs MongoDB, then exports the v0.2 data from PostgreSQL into a
private directory and imports it **once**: settings, the owner (same password, same authenticator), the
encrypted vault (same master key), recovery codes and the full audit log. The source audit chain is verified
before anything is written; a broken chain aborts the upgrade with nothing switched. Sessions are not carried
over, so sign in again afterwards. After the new release is healthy, PostgreSQL is **stopped and disabled, not
purged**: its data stays in `/var/lib/postgresql` until you remove it (`apt purge 'postgresql*'`).

`systemd-run` keeps the installation running if SSH drops. The Asterisk build takes about 10–20 minutes on
the first run. Re-running is safe: completed stages are recorded in `/var/lib/betazen-sip/install-stages/`
and skipped. The application stages run on every run and are no-ops when nothing changed. Running a newer
bundle the same way upgrades the application.

## 4. First login

1. On the server console: `betazen-sip enroll-token` (valid 1 hour, single use).
2. Open `https://<server-ip>/`. The browser warns about the self-signed certificate. Check that the
   fingerprint matches the one on the console before you continue:
   `openssl x509 -in /etc/betazen-sip/tls/server.crt -noout -fingerprint -sha256`
3. Paste the token, scan the QR code with an authenticator app, choose an email and a password
   (14+ characters), and enter the 6-digit code.
4. Store the 10 recovery codes offline.

Later sign-ins need the password, a **console code** and the authenticator code. Get the console code with
`betazen-sip login-token` (valid 10 minutes). The email OTP replaces the console code once SMTP is set up.

Local console commands (root): `betazen-sip status | enroll-token | login-token | verify-audit | self-test |
owner reset --confirm`, and for maintenance `db-check | migrate | db-provision-user | domain-auto | email-otp status|off --confirm | import-legacy-pg | sdk-generate`. The wrapper runs as the
unprivileged `betazen-api` user; maintenance commands receive the schema-owner connection through a file
descriptor opened by root.

## 5. What it does

| Stage | Action |
|---|---|
| preflight | OS, architecture, CPU, RAM, disk, NTP, internet, existing workloads and listening ports, release manifest |
| `s10_packages` | Security updates; Nginx, Redis, WireGuard tools, certbot, fail2ban, ufw, FFmpeg, sngrep, tcpdump; Asterisk build dependencies. Nginx's default public page is removed immediately. |
| `s15_firewall` | ufw: deny inbound by default, allow only 22/tcp. Runs right after packages, because installed services (e.g. Nginx) start listening immediately. |
| `s20_users_dirs` | System users `asterisk`, `betazen-api`, `betazen-agent`; `/opt/betazen-sip`, `/etc/betazen-sip`, `/var/lib/betazen-sip`, `/var/log/betazen-sip`, `/run/betazen-sip` |
| `s30_master_key` | Generates the AES-256 master keyring `/etc/betazen-sip/master.key` (0400). **Never overwritten.** |
| `s40_mongodb` | **local**: MongoDB 8.0 repository + packages, managed `/etc/mongod.conf` (loopback, auth, keyfile, replica set), replica set initiated, users created with generated passwords. **remote**: stores the URI (root-only and service env files). |
| `s50_redis` | Generated password, loopback only, `DEBUG` disabled |
| `s60_asterisk_build` | Downloads Asterisk **22.12.0**, verifies the pinned SHA-256, builds with bundled pjproject, checks the required modules (PJSIP, ARI, SRTP, MixMonitor, ConfBridge, Stasis) |
| `s70_asterisk_config` | Minimal managed config: no public SIP transport, ARI on 127.0.0.1:8088 with a generated password (crypt), AMI disabled, unused channel drivers not loaded, RTP 10000–20000. Runs as user `asterisk` under a hardened systemd unit. |
| `s80_nginx` | Removes the default site; `server_tokens off` |
| `s85_wireguard` | Server key pair only (interfaces and peers come from the VPN wizard) |
| `s90_fail2ban` | SSH jail: 5 failures in 10 minutes → 1 hour ban |
| `s100_node_runtime` | Node.js **24.23.0** from nodejs.org, pinned SHA-256, in `/opt/betazen-sip/runtime` |
| `s110_app_release` *(every run)* | New immutable release in `/opt/betazen-sip/releases/<version>-<digest>`. Then: production dependencies from the lockfile; MongoDB check (version, replica set), schema migrations and the service role/user from the new release; one-time import of v0.2 PostgreSQL data; atomic switch of `/opt/betazen-sip/current`; hardened `betazen-api.service` (admin API on 127.0.0.1:3001, public API on 127.0.0.1:3000). Then `betazen-sip self-test` runs as a transient unit with exactly the `[Service]` sandbox settings of `betazen-api` and reads every data source the admin panel uses (database, host facts, service states, certificates, domains and public IP, jobs, applications, setup status, audit chain). If the new release fails its health check or the self-test, the previous release is restored. The newest 3 releases are kept. |
| `s115_agent` *(every run)* | `betazen-agent.service` (non-root) on `/run/betazen-sip/agent.sock` (0660, group `betazen-api`); root helper `/usr/lib/betazen-sip/helpers/bz-helper`; `/etc/sudoers.d/betazen-agent` allowing only that helper (checked with `visudo -c`); certbot renewal hook that reloads Nginx; `certbot.timer` enabled. |
| `s118_voice_media` *(every run, Phase 10)* | Checks that the Asterisk modules for IVR and AI media (`chan_rtp`, `res_ari_playbacks`, `format_sln`, `codec_resample`) are present and loaded; links `/var/lib/asterisk/sounds/bz-prompts` to `/var/lib/betazen-prompts` (a real directory or another link there is left alone with a warning); checks that Asterisk can read the prompts directory. A missing module only **warns** ("IVR/AI media BLOCKED: ..."): these features are optional. The prompts directory itself (`/var/lib/betazen-prompts`, owner `betazen-api`, group `asterisk`, mode 2750) is created by `s110_app_release` and added to the API unit's writable paths. No new port is opened: the audio engine binds 127.0.0.1 only. |
| `s120_tls_selfsigned` *(every run)* | Self-signed ECDSA certificate for the server's IP addresses (397 days, renewed 30 days before expiry). A certificate from a real CA is never replaced. |
| `s130_admin_site` *(every run)* | Nginx: HTTPS admin panel as the default site; 80 → 443 except the ACME challenge path (`/var/www/betazen-acme`); `/v1` proxied to the public API; CSP and security headers; rate limits on the auth endpoints; `/admin/v1` proxied to loopback. ufw opens 80/443 (owner decision ADR-13). A failing `nginx -t` restores the previous files. |
| health | Services active, firewall on, private ports bound to loopback only, MongoDB reachable with the service user (schema current, audit chain intact), anonymous MongoDB access refused, real Redis/ARI logins, admin API and panel reachable over HTTPS with security headers, HTTP→HTTPS redirect, `/v1/health`, ACME path served on port 80, agent socket permissions, the agent can run the helper and **nothing else** through sudo |

| `s118_webrtc` *(every run, 0.7.0)* | Installs coturn and nftables without auto-starting them. Generates the TURN shared secret once (kept on later runs). Rewrites the managed `rtp.conf` (ICE on, host candidate only the public IPv4) and `http.conf` (loopback WebSocket), then runs `bz-helper turn-apply`: coturn on the public IPv4 only, the relay-egress nftables table, and ufw rules for 3478/udp, 3478/tcp (and 5349/tcp with TLS). The relay port range is not opened. A server whose public IPv4 is not on an interface (1:1 NAT) gets a warning and WebRTC stays disabled. |
| `s145_turn_tls` *(every run, 0.7.0)* | When `turn.<domain>` is covered by the domain certificate, installs it for coturn and a renewal hook. Otherwise TURN over TLS stays off (a warning, never a failure). |

Extra installer option: `--rotate-turn-secret` makes a new TURN secret. Credentials already issued stop working at their next refresh and calls in progress over the relay can drop.

Ports added in 0.7.0: **3478 udp+tcp** (TURN/STUN) and **5349 tcp** (TURN over TLS, only when configured). WebRTC signalling uses 443. The relay range (default 49152-49999) and ARI 8088 are never public. After an upgrade, open WebRTC & Devices in the panel and run the checks.

The stages added in 0.8.0 (`s147_meta_tls`, `s152_sip_guard`, `s155_network`, `s155_setup_ops`, `s155_hardening`) are described in sections 10, 14 and 15.

Managed config files start with `Managed by BetaZen SIP Controller`. Before a managed file is changed its
previous version is copied to `/var/lib/betazen-sip/config-backups/<timestamp>/`. Files without the marker
are never overwritten.

## 6. Generated secrets

| File | Contents | Permissions |
|---|---|---|
| `/etc/betazen-sip/master.key` | Master keyring (encrypts all stored secrets) | 0400 `betazen-api` |
| `/etc/betazen-sip/api.env` | `MONGODB_URI` (service user), `REDIS_URL`, key file path | 0640 `root:betazen-api` |
| `/etc/betazen-sip/mongodb-admin.env` | `MONGODB_ADMIN_URI` (schema owner, migrations only) | 0600 `root` |
| `/etc/betazen-sip/mongodb-root.env` | local MongoDB break-glass root user | 0600 `root` |
| `/etc/mongodb/keyfile` | replica-set internal authentication | 0400 `mongodb` |
| `/etc/betazen-sip/runtime.env` | ARI URL, user and password | 0640 `root:betazen-api` |
| `/etc/betazen-sip/tls/server.key` | TLS private key | 0600 `root` |

Secrets are generated on the server and are never printed or written to the install log.
**Back up `master.key` offline**: without it, encrypted secrets in the database cannot be recovered.

## 7. Logs

- `/var/log/betazen-sip/install.log`: installer output (root only)
- `/var/log/betazen-sip/asterisk-build.log`: full Asterisk configure/compile output (when the build fails, the installer prints the last 40 lines of it)
- `/var/lib/betazen-sip/install-journal.log`: stage and release history
- `journalctl -u betazen-api`: API service
- `journalctl -u betazen-agent`: privileged agent; job logs are also in the panel under **Jobs**

## 8. After installation

1. Give the owner's SSH public key, verify key login, then disable password and root password login (SEC-15).
2. SMTP details, so email OTP replaces the console code.
3. Domain and DNS: in the panel, **Domains & SSL** lists the records to create, checks them and issues a
   Let's Encrypt certificate ([DNS_SSL_SETUP.md](DNS_SSL_SETUP.md)).
4. Management VPN, operator handoffs and trunks: Network & VPN, Hardware Connection Center and SIP in the panel; one runbook per carrier is in [runbooks/](runbooks/README.md).

## 8a. IVR and AI media (Phase 10)

- **Prompts directory**: `/var/lib/betazen-prompts` holds IVR prompt audio (content-addressed, never edited in place). It is part of every encrypted backup since Phase 13 (a `prompts` component, ADR-64; see [BACKUP_RESTORE.md](BACKUP_RESTORE.md)). Do not put other files there.
- **nginx limits** (admin and public snippets): JSON bodies to `/admin/v1/ivr` and `/admin/v1/ai` are limited to 256 kB; the prompt upload route `/admin/v1/voice-prompts/<id>/audio` accepts up to 8 MB (the application limit is 6 MB) with a 60 s body timeout; `/v1/ivr` and `/v1/ai` are limited to 256 kB.
- **Firewall**: no new public port and no new rule. The AI media ports (default 40000-40999) are loopback only; check with `ss -lunp | grep 4[0-9][0-9][0-9][0-9]`. Calls to AI providers use the default outgoing rule (HTTPS and WebSocket to the fixed provider hosts).
- **After installing or upgrading**: open AI providers in the panel and run the audio engine self-test. A numbered DID without an extension that you route to an IVR needs one SIP apply in controlled mode.

## 9. Upgrade, rollback, release key, backup tools (Phase 12)

New `install.sh` flags:

| Flag | Meaning |
|---|---|
| `--release-key=FILE` | pin the Ed25519 public key that signed releases must verify against (printed with its SHA-256 fingerprint). Only the console can set it, never the panel |
| `--upgrade` | upgrade an existing installation through the idempotent stages; refuses a fresh server; prints `BZ-INSTALL-RESULT ok version=<v>` or `BZ-INSTALL-RESULT failed stage=<s>` |
| `--rollback` | switch back to the previous release, restart API and agent, run the health check; refused if the database has migrations the previous release does not know |

New stage `s150_ops` installs the `age` encryption tool and the MongoDB database tools (`mongodump`, `mongorestore`, `mongosh`), creates `/var/lib/betazen-backups`, `/var/lib/betazen-ops` and `/etc/betazen-sip/backup`, and installs the (initially disabled) backup timer. A failed tool installation is a warning: backups then report `tools_missing`. The health check now also lists the loopback-only metrics port 9464. No new public port is opened.

See [DEPLOYMENT.md](DEPLOYMENT.md) for signing and hosting releases and [BACKUP_RESTORE.md](BACKUP_RESTORE.md) for backups.

## 10. Hardening stages (Phase 13)

Two stages run on every install and upgrade (they are in `ALWAYS_STAGES`) and are safe to repeat:

| Stage | What it does |
|---|---|
| `s152_sip_guard` | Checks that nginx has `ngx_http_auth_request_module` (needed for the WebSocket ticket check; stops with a clear message when missing), makes sure `/var/log/asterisk/security.log` exists, writes the default fail2ban jail `betazen-asterisk` (SIP ports 5060 and 5061 only) **only when the file does not exist**, reloads fail2ban, and reports whether the ticket listener `127.0.0.1:3002` is up (it starts with `betazen-api`; warns when it is bound to anything else). |
| `s155_hardening` | Writes systemd drop-ins `20-betazen-hardening.conf` for `betazen-api`, `betazen-agent`, `asterisk`, `coturn` and `mongod` (a local one only). It never edits the base units; a service that fails to restart with its drop-in gets the drop-in removed again and the installer warns. Asterisk and coturn are not restarted while Asterisk has active calls (or the count cannot be read): the next installer run restarts them. |

Also changed on upgrade: the nginx `/rtc/ws` snippet (ticket check, no query string in the access log, `proxy_bind 127.0.0.2`), two lines in `betazen-ratelimit.conf` (`betazen_rtcws` zone and the `betazen_noargs` log format), the RTP range written to `runtime.env` by `s118_webrtc`, and one directory for backup holds in `s150_ops`.

**Ports.** No new public port and no new firewall rule. Port **3002** is the ticket check and listens on `127.0.0.1` only; nginx is the only caller. The health check lists it with the other loopback ports (3001, 9464, 8088).

**After the upgrade, as the owner:** approve the AI disclosure template, review SIP security (destinations, limits, bans), and run the checks in [TESTING.md](TESTING.md) (Phase 13 live checks). WebRTC clients must request a ticket before connecting; see [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md).

## 11. Repair and unattended install (INS-08)

| Flag | Meaning |
|---|---|
| `--repair` | run **every** stage again, ignoring the completed-stage markers, then the health checks. Existing secrets (master key, database and Redis passwords, ARI password, WireGuard key), all data and the Asterisk build (skipped when the pinned version is installed) are kept. Needs an existing installation; cannot be combined with `--upgrade`, `--rollback`, `--uninstall`. With `--dry-run` it lists what would run |
| `--allow-call-drop` | with `--repair` only: go on although Asterisk reports active calls (or the count cannot be read). Without it `--repair` refuses, because it restarts Asterisk, MongoDB, Redis and fail2ban |
| `--config=FILE` | read documented options from FILE (below). Options typed on the command line win |

`--config` file rules: a regular file, **owned by root, mode 0600 (or 0400), not a symbolic link**; one `KEY=VALUE` per line, `#` comments, no quotes, spaces, `$`, backslash or backticks in values; a key may appear once. Anything else, including an unknown key, stops the installer with exit code 64 before any change.

| Key | Same as | Value |
|---|---|---|
| `MONGODB` | `--mongodb=` | `local` or `remote` |
| `MONGODB_URI_FILE` | `--mongodb-uri-file=` | path of a root-owned 0600 file whose first line is the URI (the URI itself is never in the config file) |
| `DOMAIN` | `--domain=` | base DNS name |
| `ACME_EMAIL` | `--acme-email=` | address for Let's Encrypt |
| `RELEASE_KEY` | `--release-key=` | path of the Ed25519 public key to pin; the installation then continues |

Flag parsing is covered by `bash scripts/test-installer-flags.sh` (no root needed, changes nothing).

`--repair` does not run `apt-get upgrade` (missing packages are still installed), does not rebuild Asterisk when the pinned version is installed, and never regenerates a secret. `RELEASE_KEY` in a config file pins the key only on a real first install and never replaces a different pinned key; to rotate the key use the console flag `--release-key=FILE`. The config file and the key file are checked by path (root-owned, not a symlink, mode 0600 or 0400, or 0644 for a public key); keep their directory root-only. A live `--repair` run on a server has not been done (BLOCKED on a clean Ubuntu 24.04 server, see [DEPLOYMENT.md](DEPLOYMENT.md) section 10).

## 12. Asterisk base files (CFG-01)

Besides the files listed earlier, the installer now writes minimal managed `confbridge.conf`, `queues.conf`, `features.conf` and `voicemail.conf` (the Asterisk build creates none of them). They are drift-tracked baseline files in the Configuration Center. CEL stays off; see ADR-91 and ADR-92 in [ARCHITECTURE.md](ARCHITECTURE.md).

## 13. Uninstall (Phase 15)

Uninstall is available only on the server console (Where: VPS SSH (root)); the panel shows the plan on **Server > Uninstall** but cannot start it.

| Flag | Meaning |
|---|---|
| `--uninstall` | remove the controller after you type `UNINSTALL <hostname>` (or pass `--confirm-uninstall=<hostname>` without a terminal) |
| `--dry-run` | with `--uninstall`: print the plan and change nothing |
| `--purge-data` | also delete the controller database files (local MongoDB only), recordings, backups and keys; needs a second typed phrase `DELETE ALL DATA <hostname>` and a backup less than 24 hours old |

Removed: the controller, agent, backup and drift services, the helper, the BetaZen default nginx site (only files carrying the managed marker, with `nginx -t` before reload), the logrotate and journald drop-ins, and `/opt/betazen-sip`. Kept (remove by hand if wanted): firewall rules, the fail2ban jail, coturn and Asterisk configuration, other nginx snippets, the agent sudoers entry and the `betazen-sip` command; Asterisk and the other services are not stopped.

Kept by default: MongoDB data (the local database is stopped, remote databases are never touched), `/etc/betazen-sip` (the master key is needed to read data and backups), `/var/lib/betazen-sip`, backups, recordings, logs, WireGuard and the SSH hardening file (removing it could turn password login back on).

The installer also gains the stage `s155_setup_ops`: log rotation, a journald size cap, the hourly drift timer and the managed-file baselines. See [runbook: uninstall](runbooks/uninstall.md).

## 14. Network stage (Phase 5)

New always-run stage `s155_network` (after `s150_ops`): installs `wireguard-tools` if missing, creates `/etc/wireguard` and `/etc/wireguard/bz-keys` (mode 0700) and the network state and status directories, and reports active `wg-quick@wg-bz*` units. It never writes `wg-bz*.conf`, never changes sysctl or forwarding, and never overwrites an existing admin-access snippet. VPN and firewall changes are made from the panel (see [VPN_SETUP.md](VPN_SETUP.md) and [NETWORK_CONFIGURATION.md](NETWORK_CONFIGURATION.md)).

## 15. Upgrading an existing 0.7.0 installation (what really happens)

Run the new bundle the same way as a first install (section 3) or use the Update Center (signed release, [DEPLOYMENT.md](DEPLOYMENT.md)); both end in `install.sh --upgrade`. Completed one-time stages are skipped; the **always** stages run again and are idempotent. Your database, owner account, vault, recordings, prompts and settings stay. Back up first (Backups) and keep the provider console open.

The always-stages, in order: `s110_app_release s115_agent s116_asterisk_generated s117_call_runtime s118_webrtc s118_voice_media s120_tls_selfsigned s130_admin_site s140_domain_tls s145_turn_tls s147_meta_tls s150_ops s152_sip_guard s155_network s155_setup_ops s155_hardening`.

| Stage | What it does on an upgrade from 0.7.0 | What you do afterwards |
|---|---|---|
| `s110_app_release` | New immutable release, production dependencies, **database migrations 0010 to 0017** (Meta and applications, hardening, network and hardware, setup and operations, DID routing, transcript encryption, IVR nodes, recording encryption), atomic switch, restart. No data is rewritten or dropped (0011 seeds new settings; 0015 only widens validators and the service converts old transcripts row by row at start) | Check the Update Center or `betazen-sip status`. After migration 0011 a code-only rollback is refused; the Update Center then offers restore |
| `s147_meta_tls` | Only re-installs an existing WhatsApp (sip-meta) certificate for Asterisk when the host is enabled and covered; it never requests a certificate | Issue the sip-meta certificate in the panel (WhatsApp calling, TLS) when you use WhatsApp calling |
| `s150_ops` | `age`, MongoDB tools, ops directories, the backup hold directory, the (disabled) backup timer | Configure backups (Backups page) |
| `s152_sip_guard` | Checks nginx has `ngx_http_auth_request_module` (stops with a clear message if not); creates `/var/log/asterisk/security.log`; writes the fail2ban jail `betazen-asterisk` only if absent, and **disabled** on an existing server; WebSocket ticket listener 127.0.0.1:3002 (loopback only) | Review SIP security > Bans and the ignore list, then enable the jail. Update WebRTC clients to request a ticket; the ticket mode starts in monitor for 7 days on an upgrade |
| `s155_network` | `wireguard-tools`, `jq`, `/etc/wireguard/bz-keys` (0700), state directories, and `betazen-net-recover.service` (rolls back an unconfirmed network change after a reboot). Never writes `wg-bz*.conf`, sysctl, forwarding, netplan or the default route | Use Network Planner, VPN Manager, Firewall as needed; nothing changes by itself |
| `s155_setup_ops` | logrotate for the BetaZen logs, journald limits (an existing retention is not shortened), the hourly drift timer, and the managed-file baselines (existing baselines are never replaced) | Open Configuration Center and Diagnostics; run the setup wizard probes |
| `s155_hardening` | systemd hardening drop-ins for `betazen-api`, `betazen-agent`, `asterisk`, `coturn` and `mongod`; a drop-in that stops a service from starting is removed again with a warning. Asterisk and coturn are not restarted by the stage while Asterisk has active calls | Check the warnings in `install.log`; run the installer again in a quiet hour (it restarts the units it put off) |
| `s130_admin_site`, `s118_webrtc` | nginx snippets updated: the `/rtc/ws` ticket check (no query string in the access log, `proxy_bind 127.0.0.2`), body limits for the new import and upload routes | none |
| `s115_agent` | The agent unit no longer sets `ProtectHome` (the helper manages `authorized_keys` of server users) and the helper has the new operations (network, SSH, secret rotation, config validation) | none |
| `s117_call_runtime` | Also writes the minimal managed `confbridge.conf`, `queues.conf`, `features.conf`, `voicemail.conf` (only if absent or managed) | none |

Behaviour that is deliberately **off or in monitor mode** on an upgrade, so existing traffic keeps working: the WebSocket ticket (monitor, 7 days), the fail2ban SIP jail (disabled), endpoint limits (loose: 100 calls per second and 1000 concurrent until you set them), AI disclosure templates (not required for existing application agents), the IVR external-number prefixes (merged into the fraud allow list). No new public port is opened by an upgrade; 3002 is loopback only.

Release 0.8.0 installer behaviour on an upgrade: when the server is already built, the preflight no longer needs `downloads.asterisk.org` or the MongoDB key URL. A bundle without a signed manifest while a release key is pinned only warns (the tarball sha256 is the check). A failed `turn-apply` makes the coturn health checks warn, not fail. If a migration fails, a warning says the previous release may not restart and that you should run the installer again. `/var/log/asterisk` is mode 0750 and `needrestart` is suppressed during the upgrade. Asterisk and coturn are not restarted while Asterisk has active calls (the next installer run restarts them); `turn-apply` restarts coturn when a renewed TLS certificate (or an upgraded coturn binary) is newer than the running process, and reloads the TURN egress rules on every run. `mongod` is not gated on calls.

An upgrade does not enable anything that costs money or calls out: AI stays off, the Meta, DNS provider and SMTP settings are yours to enter. Live checks of every stage are listed in [TESTING.md](TESTING.md); none has been run on a real server for this release.

## 16. Upgrading an existing 0.8.5 installation to 0.9.0 (what really happens)

Run the new bundle like a first install or use the Update Center ([DEPLOYMENT.md](DEPLOYMENT.md) section 12 has the full list of effects); both end in `install.sh --upgrade`. Only two stages change anything:

| Stage | What it does on an upgrade from 0.8.5 | What you do afterwards |
|---|---|---|
| `s110_app_release` | New immutable release, production dependencies, **database migration 0018** (`0018_bizenly_integration`: 17 new collections, optional DID lifecycle fields, additive backfills; no data is dropped or rewritten), atomic switch, restart. The migration is **irreversible**: a pre-upgrade backup is taken first and "code and restore" is the only way back | Take your own fresh backup before the first 0.9.0 upgrade of production; afterwards, per Bizenly application, grant the new scopes and set the entitlements (Integrations, Bizenly integration) |
| `s130_admin_site` / the public API nginx snippet | `betazen-public-api.conf` is rewritten (as on every upgrade) and now contains the `location ^~ /docs/bizenly` block for the Bizenly documentation portal (proxied to the API on loopback, HSTS only, no second CSP) | Check `curl -sI https://<api-host>/docs/bizenly` returns 200 with a `Content-Security-Policy` header; nothing else |

No new package, service, port or firewall rule. The API process now also runs one scheduler for the integration's periodic work; it needs no setup. The installer is idempotent: running the upgrade again changes nothing. Live checks are in [TESTING.md](TESTING.md); none has been run on a real server for this release.

## 17. Upgrading an existing 0.9.0 installation to 0.9.1 (what really happens)

Run the one-command line of section 0 again (or the 0.9.1 tarball as in section 3, or the Update Center with a mirror). Release 0.9.1 changes the installer and the release tooling; no new database migration (the newest is still `0018_bizenly_integration`). The installer runs its usual path: the one-time stages are skipped when their markers exist, and the always-stages (`s110_app_release` and the others listed in section 15) run again and are idempotent; `s110_app_release` switches to the new immutable release and restarts the services as every upgrade does. Data, secrets, certificates and the pinned release key stay.

New on the console: the stage counter and per-stage times, the apt lock wait, the hostname fix, and the swap file when the server has under 6 GB RAM and no swap (a server that already built Asterisk skips the build, so the swap file is not created then). Nothing about this upgrade has been run on a real server yet. [DEPLOYMENT.md](DEPLOYMENT.md) section 14 has the short version.
