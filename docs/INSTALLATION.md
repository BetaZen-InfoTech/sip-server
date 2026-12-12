# Installation

> **Installer v0.7.0** installs the infrastructure layer plus the controller application: Node.js runtime,
> MongoDB (local) or a connection to your MongoDB (remote), owner admin API, public `/v1` API, the privileged
> agent and the admin panel, which is served over HTTPS on the server IP (and on `sip-admin.<your-domain>`
> once you activate a certificate, see [DNS_SSL_SETUP.md](DNS_SSL_SETUP.md)). Signed online distribution
> (`curl … && gpgv … && sudo bash`) is not published yet (INS-11). Until then, copy the release bundle to the
> server yourself and check its SHA-256.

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

## 3. Run (VPS SSH shell, as root)

```bash
scp dist-release/betazen-sip-0.7.0.tar.gz root@<server>:/root/
ssh root@<server>
sha256sum betazen-sip-0.7.0.tar.gz          # compare with the .sha256 file
tar xzf betazen-sip-0.7.0.tar.gz
sudo bash betazen-sip-0.7.0/install.sh --check     # preflight only, changes nothing
sudo bash betazen-sip-0.7.0/install.sh --dry-run   # preflight + the stages that would run
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.7.0/install.sh
sudo tail -f /var/log/betazen-sip/install.log
```

### Domain and trusted certificate (recommended)

Before the run, create A records for `sip-admin.<domain>` and `sip-api.<domain>` with the server's IPv4 address. If you use Cloudflare, set them to DNS only (grey cloud). Then add the domain to the command:

```bash
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.7.0/install.sh --domain=example.com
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
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.7.0/install.sh --mongodb=remote --mongodb-uri-file=/root/mongo.uri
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
owner reset --confirm`, and for maintenance `db-check | migrate | db-provision-user`. The wrapper runs as the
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
- `/var/log/betazen-sip/asterisk-build.log`: full Asterisk configure/compile output
- `/var/lib/betazen-sip/install-journal.log`: stage and release history
- `journalctl -u betazen-api`: API service
- `journalctl -u betazen-agent`: privileged agent; job logs are also in the panel under **Jobs**

## 8. After installation

1. Give the owner's SSH public key, verify key login, then disable password and root password login (SEC-15).
2. SMTP details, so email OTP replaces the console code.
3. Domain and DNS: in the panel, **Domains & SSL** lists the records to create, checks them and issues a
   Let's Encrypt certificate ([DNS_SSL_SETUP.md](DNS_SSL_SETUP.md)).
4. Management VPN, operator VPN, trunks: through the admin panel wizards in later releases.

## Phase 10: IVR and AI media

- **Prompts directory**: `/var/lib/betazen-prompts` holds IVR prompt audio (content-addressed, never edited in place). It is **not yet included in encrypted backups** (0.7.0; planned for Phase 13): after a restore on a new server, upload or re-synthesize the prompts and publish the flows again. Do not put other files there.
- **nginx limits** (admin and public snippets): JSON bodies to `/admin/v1/ivr` and `/admin/v1/ai` are limited to 256 kB; the prompt upload route `/admin/v1/voice-prompts/<id>/audio` accepts up to 8 MB (the application limit is 6 MB) with a 60 s body timeout; `/v1/ivr` and `/v1/ai` are limited to 256 kB.
- **Firewall**: no new public port and no new rule. The AI media ports (default 40000-40999) are loopback only; check with `ss -lunp | grep 4[0-9][0-9][0-9][0-9]`. Calls to AI providers use the default outgoing rule (HTTPS and WebSocket to the fixed provider hosts).
- **After installing or upgrading**: open AI providers in the panel and run the audio engine self-test. A numbered DID without an extension that you route to an IVR needs one SIP apply in controlled mode.

## 9. Phase 12: upgrade, rollback, release key, backup tools

New `install.sh` flags:

| Flag | Meaning |
|---|---|
| `--release-key=FILE` | pin the Ed25519 public key that signed releases must verify against (printed with its SHA-256 fingerprint). Only the console can set it, never the panel |
| `--upgrade` | upgrade an existing installation through the idempotent stages; refuses a fresh server; prints `BZ-INSTALL-RESULT ok version=<v>` or `BZ-INSTALL-RESULT failed stage=<s>` |
| `--rollback` | switch back to the previous release, restart API and agent, run the health check; refused if the database has migrations the previous release does not know |

New stage `s150_ops` installs the `age` encryption tool and the MongoDB database tools (`mongodump`, `mongorestore`, `mongosh`), creates `/var/lib/betazen-backups`, `/var/lib/betazen-ops` and `/etc/betazen-sip/backup`, and installs the (initially disabled) backup timer. A failed tool installation is a warning: backups then report `tools_missing`. The health check now also lists the loopback-only metrics port 9464. No new public port is opened.

See [DEPLOYMENT.md](DEPLOYMENT.md) for signing and hosting releases and [BACKUP_RESTORE.md](BACKUP_RESTORE.md) for backups.

## 10. Phase 13: hardening stages (release 0.7.x)

Two stages run on every install and upgrade (they are in `ALWAYS_STAGES`) and are safe to repeat:

| Stage | What it does |
|---|---|
| `s152_sip_guard` | Checks that nginx has `ngx_http_auth_request_module` (needed for the WebSocket ticket check; stops with a clear message when missing), makes sure `/var/log/asterisk/security.log` exists, writes the default fail2ban jail `betazen-asterisk` (SIP ports 5060 and 5061 only) **only when the file does not exist**, reloads fail2ban, and reports whether the ticket listener `127.0.0.1:3002` is up (it starts with `betazen-api`; warns when it is bound to anything else). |
| `s155_hardening` | Writes systemd drop-ins `20-betazen-hardening.conf` for `betazen-api`, `betazen-agent`, `asterisk`, `coturn` and `mongod` (a local one only). It never edits the base units; a service that fails to restart with its drop-in gets the drop-in removed again and the installer warns. Asterisk with active calls is not restarted: the drop-in applies at its next restart. |

Also changed on upgrade: the nginx `/rtc/ws` snippet (ticket check, no query string in the access log, `proxy_bind 127.0.0.2`), two lines in `betazen-ratelimit.conf` (`betazen_rtcws` zone and the `betazen_noargs` log format), the RTP range written to `runtime.env` by `s118_webrtc`, and one directory for backup holds in `s150_ops`.

**Ports.** No new public port and no new firewall rule. Port **3002** is the ticket check and listens on `127.0.0.1` only; nginx is the only caller. The health check lists it with the other loopback ports (3001, 9464, 8088).

**After the upgrade, as the owner:** approve the AI disclosure template, review SIP security (destinations, limits, bans), and run the checks in [TESTING.md](TESTING.md) (Phase 13 live checks). WebRTC clients must request a ticket before connecting; see [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md).

## 11. Phase 15: uninstall

Uninstall is available only on the server console (Where: VPS SSH (root)); the panel shows the plan on **Server > Uninstall** but cannot start it.

| Flag | Meaning |
|---|---|
| `--uninstall` | remove the controller after you type `UNINSTALL <hostname>` (or pass `--confirm-uninstall=<hostname>` without a terminal) |
| `--dry-run` | with `--uninstall`: print the plan and change nothing |
| `--purge-data` | also delete the controller database files (local MongoDB only), recordings, backups and keys; needs a second typed phrase `DELETE ALL DATA <hostname>` and a backup less than 24 hours old |

Removed: the controller, agent, backup and drift services, the sudoers rule for the agent, the helper, BetaZen nginx sites (only files carrying the managed marker, with `nginx -t` before reload), firewall rules tagged by the controller (never SSH, 80 or 443), the coturn configuration, the fail2ban jail, logrotate and journald drop-ins, and `/opt/betazen-sip`. Asterisk is stopped and disabled; its binaries stay.

Kept by default: MongoDB data (the local database is stopped, remote databases are never touched), `/etc/betazen-sip` (the master key is needed to read data and backups), `/var/lib/betazen-sip`, backups, recordings, logs, WireGuard and the SSH hardening file (removing it could turn password login back on).

The installer also gains the stage `s155_setup_ops`: log rotation, a journald size cap, the hourly drift timer and the managed-file baselines. See [runbook: uninstall](runbooks/uninstall.md).

## 12. Phase 5: network stage

New always-run stage `s155_network` (after `s150_ops`): installs `wireguard-tools` if missing, creates `/etc/wireguard` and `/etc/wireguard/bz-keys` (mode 0700) and the network state and status directories, and reports active `wg-quick@wg-bz*` units. It never writes `wg-bz*.conf`, never changes sysctl or forwarding, and never overwrites an existing admin-access snippet. VPN and firewall changes are made from the panel (see [VPN_SETUP.md](VPN_SETUP.md) and [NETWORK_CONFIGURATION.md](NETWORK_CONFIGURATION.md)).
