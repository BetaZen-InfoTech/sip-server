# Installation

> **Installer v0.1.0 installs the infrastructure layer only.** The application bundle (API, admin panel,
> privileged agent) ships in a later release. Signed online distribution (`curl … && gpgv … && sudo bash`)
> is not published yet (INS-11). Until then, copy `install.sh` to the server yourself.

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

## 2. Run

Where it runs: **VPS SSH shell, as root.**

```bash
sudo bash install.sh --check     # preflight only, changes nothing
sudo bash install.sh --dry-run   # preflight + list the stages that would run
sudo bash install.sh             # install, or resume after an interruption
```

The build of Asterisk takes about 10–20 minutes. To keep it running if your SSH connection drops:

```bash
sudo systemd-run --unit=betazen-install --collect bash install.sh
sudo tail -f /var/log/betazen-sip/install.log
```

Re-running is safe. Completed stages are recorded in `/var/lib/betazen-sip/install-stages/` and skipped.
A failed stage prints the reason; fix it and run the installer again.

## 3. What it does

| Stage | Action |
|---|---|
| preflight | OS, architecture, CPU, RAM, disk, NTP, internet, existing workloads and listening ports |
| `s10_packages` | Security updates; Nginx, PostgreSQL, Redis, WireGuard tools, certbot, fail2ban, ufw, FFmpeg, sngrep, tcpdump; Asterisk build dependencies. Nginx's default public page is removed immediately. |
| `s15_firewall` | ufw: deny inbound by default, allow only 22/tcp. Runs right after packages, because installed services (e.g. Nginx) start listening immediately. |
| `s20_users_dirs` | System users `asterisk`, `betazen-api`, `betazen-agent`; `/opt/betazen-sip`, `/etc/betazen-sip`, `/var/lib/betazen-sip`, `/var/log/betazen-sip`, `/run/betazen-sip` |
| `s30_master_key` | Generates the AES-256 master keyring `/etc/betazen-sip/master.key` (0400). **Never overwritten.** |
| `s40_postgres` | Database `betazen_sip`, role `betazen_api` with a generated password, loopback only, `PUBLIC` privileges revoked |
| `s50_redis` | Generated password, loopback only, `DEBUG` disabled |
| `s60_asterisk_build` | Downloads Asterisk **22.12.0**, verifies the pinned SHA-256, builds with bundled pjproject, checks the required modules (PJSIP, ARI, SRTP, MixMonitor, ConfBridge, Stasis) |
| `s70_asterisk_config` | Minimal managed config: no public SIP transport, ARI on 127.0.0.1:8088 with a generated password (crypt), AMI disabled, unused channel drivers not loaded, RTP 10000–20000. Runs as user `asterisk` under a hardened systemd unit. |
| `s80_nginx` | Default site removed; catch-all returns nothing (444) until domains/TLS are configured |
| `s85_wireguard` | Server key pair only (interfaces and peers come from the VPN wizard) |
| `s90_fail2ban` | SSH jail: 5 failures in 10 minutes → 1 hour ban |
| health | Services active, firewall on, 5432/6379/8088/5038/5060 bound to loopback only, summary |

Managed config files start with `; Managed by BetaZen SIP Controller`. Before a managed file is changed its
previous version is copied to `/var/lib/betazen-sip/config-backups/<timestamp>/`. Files without the marker
are never overwritten.

## 4. Generated secrets

| File | Contents | Permissions |
|---|---|---|
| `/etc/betazen-sip/master.key` | Master keyring (encrypts all stored secrets) | 0400 `betazen-api` |
| `/etc/betazen-sip/api.env` | `DATABASE_URL`, `REDIS_URL`, key file path | 0640 `root:betazen-api` |
| `/etc/betazen-sip/runtime.env` | ARI URL, user and password | 0640 `root:betazen-api` |

Secrets are generated on the server and are never printed or written to the install log.
**Back up `master.key` offline**: without it, encrypted secrets in the database cannot be recovered.

## 5. Logs

- `/var/log/betazen-sip/install.log`: installer output (root only)
- `/var/log/betazen-sip/asterisk-build.log`: full Asterisk configure/compile output
- `/var/lib/betazen-sip/install-journal.log`: stage start/finish/failure history

## 6. After installation (pending)

1. Give the owner's SSH public key, verify key login, then disable password and root password login (SEC-15).
2. Install the application bundle (later release) and enroll the owner from the console token.
3. Domains and DNS, TLS, management VPN, operator VPN, trunks: through the admin panel wizards.
