# Server setup and operations

Release 0.7.x plus Phases 5, 13 and 15 on `main`. Status: **IMPLEMENTED**; targeted specs passed in the phase reports and the live checks in [TESTING.md](TESTING.md) decide TESTED and VERIFIED. The controller runs on one server. Every command below says where it runs.

## 1. Requirements

| Item | Needed |
|---|---|
| Operating system | Ubuntu 24.04 LTS (other versions show "degraded" in the wizard) |
| CPU, memory, disk | at least 2 cores, 4 GiB memory, 10 GiB free disk and 15 percent free |
| Clock | NTP synchronized (SIP, TLS and one-time codes depend on it) |
| Network | a public IPv4 address; provider firewall open for TCP 22, 80 and 443 (SIP and media ports are opened by the controller when you add trunks or endpoints) |
| A way in without SSH | your provider's web console. Open it once before you change SSH |

Installation: [INSTALLATION.md](INSTALLATION.md). Step-by-step: [runbook: VPS bootstrap](runbooks/vps-bootstrap.md).

## 2. Server page

**Server** in the panel shows host facts, disks, clock state, versions, services, listening ports and top processes. Two sources are never mixed silently: facts the API can read without privileges, and a privileged snapshot taken by the agent (press **Refresh (privileged)**). The snapshot has an age; the page says when it is missing.

Listening ports are classified: loopback, private or public, and "expected" or not. SIP ports count as expected only when trunks or endpoints exist, TURN ports only when TURN is enabled. A database, Redis, ARI, AMI or API port reachable from outside is shown in red.

## 3. Services and reboot

Allowed: asterisk (start, stop, restart, reload), nginx (start, reload, restart; tested with `nginx -t` first), coturn (start, restart, only when TURN is enabled), fail2ban, redis-server, betazen-api (restart), systemd-timesyncd (restart). MongoDB and the privileged agent are not controllable from the panel; use the console. Stopping or restarting Asterisk with calls connected needs a typed phrase.

Reboot: choose a delay of 60 to 600 seconds, type `REBOOT <hostname>`; it can be canceled until the countdown ends. See [runbook: reboot](runbooks/reboot.md).

## 4. SSH keys and hardening

**SSH & root** lists users and keys with fingerprints (SHA256), adds keys (ed25519, ECDSA, security keys, or RSA of at least 3072 bits; no option prefixes), removes keys (never the last one while password login is off) and shows an access log summary.

Hardening turns password login off and sets root login to key-only (or off). The order is fixed: prove a key login in the server's own log, apply with a rollback timer, open a **new** session with the key, confirm. If you do not confirm the old settings return by themselves. Console recovery (write this down before you start): open the provider web console, log in as root, and follow [runbook: recovery console](runbooks/recovery-console.md). Details and errors: [runbook: SSH keys and hardening](runbooks/ssh-keys-and-hardening.md).

The controller writes only `/etc/ssh/sshd_config.d/00-betazen-hardening.conf`. It never changes the SSH port, allowed users or `Match` blocks.

## 5. Logging and rotation

Process logs are JSON lines (`ts`, `level`, `component`, `nodeId`, `msg`) with secrets removed: `journalctl -u betazen-api -o cat` (Where: VPS SSH (root)). Journald disk use is capped at 1 GiB by `/etc/systemd/journald.conf.d/90-betazen.conf` (written only when you have not set `SystemMaxUse` yourself; the retention time is not shortened); installer and other files in `/var/log/betazen-sip` rotate weekly (8 kept, compressed). See [runbook: logging](runbooks/logging.md).

## 6. Configuration files and drift

The Configuration Center lists the files the controller generates or installs and checks them hourly against a baseline. See [runbook: Configuration Center](runbooks/configuration-center.md).

## 7. Uninstall

Console only; keeps data by default. See [INSTALLATION.md](INSTALLATION.md) section 13 and [runbook: uninstall](runbooks/uninstall.md).

## 8. What stays outside the panel

| Task | Where |
|---|---|
| Creating the VPS, provider firewall, console access | provider panel |
| Uninstall, MongoDB and agent control, recovery | VPS SSH (root) or provider console |
| Network, VPN and MikroTik setup | the panel pages Network Planner, VPN Manager, Firewall, Hardware Connection Center and MikroTik Manager generate and stage the changes; the cable, the router import and the carrier side are yours ([HARDWARE_SETUP.md](HARDWARE_SETUP.md), [MIKROTIK_SETUP.md](MIKROTIK_SETUP.md), [VPN_SETUP.md](VPN_SETUP.md)) |
| Carrier provisioning, Meta account, DNS provider access | the carrier, Meta or your DNS provider |

## 9. Where things are on the server

| Path | Holds |
|---|---|
| `/opt/betazen-sip/releases/<version>-<digest>` and `/opt/betazen-sip/current` | immutable releases and the link to the running one (the previous releases are kept for rollback) |
| `/etc/betazen-sip` | protected configuration: `master.key` (0400), `api.env`, `runtime.env`, `install.conf`, `domain.env`, `release-signing.pub`, `tls/` |
| `/var/lib/betazen-sip` | state: install stage markers, config backups, update inbox, managed-file baselines |
| `/var/lib/betazen-ops` | status files written by the helper for the API (drift, discovery, network) |
| `/var/lib/betazen-backups`, `/var/lib/betazen-prompts`, `/var/lib/betazen-cdr` | encrypted backups, IVR prompt audio, the CDR file Asterisk writes |
| `/var/log/betazen-sip` | `install.log`, `asterisk-build.log`; the services log to journald |
| `/usr/lib/betazen-sip/helpers/bz-helper` | the one root helper (`deploy/bz-helper`); the agent reaches it only through a sudo rule that names it |
| `/etc/wireguard/bz-keys` | WireGuard private keys, root only; the API never reads them |

## 10. Ports

| Port | Who can reach it | Notes |
|---|---|---|
| 22/tcp | everyone, or only your VPN or addresses if you restrict it | SSH; the controller never changes the port |
| 80, 443/tcp | public | 80 only redirects and serves the ACME path; 443 serves the panel, `/v1`, the WebSocket path and the webhook intake. The panel can be limited to the VPN or listed addresses in Firewall (admin access) |
| 5060 udp/tcp, 10000-20000 udp | only your carrier and SIP access networks | opened by SIP applies; never `0.0.0.0/0` |
| 5061/tcp | only Meta's networks | only with a WhatsApp calling connection |
| 3478 udp+tcp, 5349/tcp | public (TURN) | only with WebRTC; 5349 only when TURN over TLS is configured; the relay range is not public |
| 3000, 3001, 3002, 9464, 8088, 27017, 6379, 40000-40999 | loopback only | public API, admin API, WebSocket ticket check, metrics, ARI, MongoDB, Redis, AI media. The health check and the Server page flag any of them reachable from outside |
| WireGuard UDP port | the peers | only after you create an interface in VPN Manager |

## 11. Health and evidence

`betazen-sip status` and `betazen-sip self-test` (VPS SSH, root) and the Diagnostics page check services, ports, the database, Redis, ARI and the certificates. **Diagnostics > report** downloads a report without secrets that you can keep as evidence. The installer's own health check runs at the end of every install and upgrade and prints each failed item.
