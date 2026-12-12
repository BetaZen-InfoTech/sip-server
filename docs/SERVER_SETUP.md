# Server setup and operations

Release 0.7.x plus Phase 15. Status: **IMPLEMENTED** (code and tests written; live checks in [TESTING.md](TESTING.md) decide TESTED and VERIFIED). The controller runs on one server. Every command below says where it runs.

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

Process logs are JSON lines (`ts`, `level`, `component`, `nodeId`, `msg`) with secrets removed: `journalctl -u betazen-api -o cat` (Where: VPS SSH (root)). Journald is capped at 1 GiB and one month by `/etc/systemd/journald.conf.d/betazen.conf`; installer and other files in `/var/log/betazen-sip` rotate weekly (8 kept, compressed). See [runbook: logging](runbooks/logging.md).

## 6. Configuration files and drift

The Configuration Center lists the files the controller generates or installs and checks them hourly against a baseline. See [runbook: Configuration Center](runbooks/configuration-center.md).

## 7. Uninstall

Console only; keeps data by default. See [INSTALLATION.md](INSTALLATION.md) section 10 and [runbook: uninstall](runbooks/uninstall.md).

## 8. What stays outside the panel

| Task | Where |
|---|---|
| Creating the VPS, provider firewall, console access | provider panel |
| Uninstall, MongoDB and agent control, recovery | VPS SSH (root) or provider console |
| Network, VPN and MikroTik setup | arrives with the network module; the wizard shows "not installed yet" |
