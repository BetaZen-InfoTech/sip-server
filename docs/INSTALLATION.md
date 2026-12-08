# Installation

> **Installer v0.2.0** installs the infrastructure layer plus the controller application: Node.js runtime,
> owner admin API and the admin panel, which is served over HTTPS on the server IP. Signed online distribution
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
running Docker containers, cPanel, or an Asterisk/PostgreSQL/Redis/Nginx/Apache/MySQL/coturn/Kamailio it
did not install. This protects existing workloads from package upgrades, service restarts and firewall changes.

## 2. Build the release bundle (workstation)

```bash
npm ci
bash scripts/build-release.sh      # → dist-release/betazen-sip-<version>.tar.gz (+ .sha256)
```

The bundle contains `install.sh` and `release/`: the prebuilt API, the admin panel, migrations, the lockfile
and `release/MANIFEST`, which lists the SHA-256 of every file. Preflight refuses a bundle whose files do not
match the manifest. Production dependencies are installed on the server from the lockfile with
`npm ci --omit=dev --ignore-scripts`.

## 3. Run (VPS SSH shell, as root)

```bash
scp dist-release/betazen-sip-0.2.0.tar.gz root@<server>:/root/
ssh root@<server>
sha256sum betazen-sip-0.2.0.tar.gz          # compare with the .sha256 file
tar xzf betazen-sip-0.2.0.tar.gz
sudo bash betazen-sip-0.2.0/install.sh --check     # preflight only, changes nothing
sudo bash betazen-sip-0.2.0/install.sh --dry-run   # preflight + the stages that would run
sudo systemd-run --unit=betazen-install --collect bash /root/betazen-sip-0.2.0/install.sh
sudo tail -f /var/log/betazen-sip/install.log
```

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

Local console commands (root): `betazen-sip status | enroll-token | login-token | migrate | verify-audit |
owner reset --confirm`. The wrapper runs as the unprivileged `betazen-api` user.

## 5. What it does

| Stage | Action |
|---|---|
| preflight | OS, architecture, CPU, RAM, disk, NTP, internet, existing workloads and listening ports, release manifest |
| `s10_packages` | Security updates; Nginx, PostgreSQL, Redis, WireGuard tools, certbot, fail2ban, ufw, FFmpeg, sngrep, tcpdump; Asterisk build dependencies. Nginx's default public page is removed immediately. |
| `s15_firewall` | ufw: deny inbound by default, allow only 22/tcp. Runs right after packages, because installed services (e.g. Nginx) start listening immediately. |
| `s20_users_dirs` | System users `asterisk`, `betazen-api`, `betazen-agent`; `/opt/betazen-sip`, `/etc/betazen-sip`, `/var/lib/betazen-sip`, `/var/log/betazen-sip`, `/run/betazen-sip` |
| `s30_master_key` | Generates the AES-256 master keyring `/etc/betazen-sip/master.key` (0400). **Never overwritten.** |
| `s40_postgres` | Database `betazen_sip`, role `betazen_api` with a generated password, loopback only, `PUBLIC` privileges revoked |
| `s50_redis` | Generated password, loopback only, `DEBUG` disabled |
| `s60_asterisk_build` | Downloads Asterisk **22.12.0**, verifies the pinned SHA-256, builds with bundled pjproject, checks the required modules (PJSIP, ARI, SRTP, MixMonitor, ConfBridge, Stasis) |
| `s70_asterisk_config` | Minimal managed config: no public SIP transport, ARI on 127.0.0.1:8088 with a generated password (crypt), AMI disabled, unused channel drivers not loaded, RTP 10000–20000. Runs as user `asterisk` under a hardened systemd unit. |
| `s80_nginx` | Removes the default site; `server_tokens off` |
| `s85_wireguard` | Server key pair only (interfaces and peers come from the VPN wizard) |
| `s90_fail2ban` | SSH jail: 5 failures in 10 minutes → 1 hour ban |
| `s100_node_runtime` | Node.js **24.23.0** from nodejs.org, pinned SHA-256, in `/opt/betazen-sip/runtime` |
| `s110_app_release` *(every run)* | New immutable release in `/opt/betazen-sip/releases/<version>-<digest>`. Then: production dependencies from the lockfile; database migrations from the new release; atomic switch of `/opt/betazen-sip/current`; hardened `betazen-api.service` on 127.0.0.1:3001. If the new release fails its health check, the previous release is restored. The newest 3 releases are kept. |
| `s120_tls_selfsigned` *(every run)* | Self-signed ECDSA certificate for the server's IP addresses (397 days, renewed 30 days before expiry). A certificate from a real CA is never replaced. |
| `s130_admin_site` *(every run)* | Nginx: HTTPS admin panel as the default site; 80 → 443; CSP and security headers; rate limits on the auth endpoints; `/admin/v1` proxied to loopback. ufw opens 80/443 (owner decision ADR-13). A failing `nginx -t` restores the previous files. |
| health | Services active, firewall on, private ports bound to loopback only, real PostgreSQL/Redis/ARI logins, admin API and panel reachable over HTTPS with security headers, HTTP→HTTPS redirect |

Managed config files start with `Managed by BetaZen SIP Controller`. Before a managed file is changed its
previous version is copied to `/var/lib/betazen-sip/config-backups/<timestamp>/`. Files without the marker
are never overwritten.

## 6. Generated secrets

| File | Contents | Permissions |
|---|---|---|
| `/etc/betazen-sip/master.key` | Master keyring (encrypts all stored secrets) | 0400 `betazen-api` |
| `/etc/betazen-sip/api.env` | `DATABASE_URL`, `REDIS_URL`, key file path | 0640 `root:betazen-api` |
| `/etc/betazen-sip/runtime.env` | ARI URL, user and password | 0640 `root:betazen-api` |
| `/etc/betazen-sip/tls/server.key` | TLS private key | 0600 `root` |

Secrets are generated on the server and are never printed or written to the install log.
**Back up `master.key` offline**: without it, encrypted secrets in the database cannot be recovered.

## 7. Logs

- `/var/log/betazen-sip/install.log`: installer output (root only)
- `/var/log/betazen-sip/asterisk-build.log`: full Asterisk configure/compile output
- `/var/lib/betazen-sip/install-journal.log`: stage and release history
- `journalctl -u betazen-api`: API service

## 8. After installation (pending)

1. Give the owner's SSH public key, verify key login, then disable password and root password login (SEC-15).
2. SMTP details, so email OTP replaces the console code.
3. Domain and DNS, so a trusted certificate replaces the self-signed one.
4. Management VPN, operator VPN, trunks: through the admin panel wizards in later releases.
