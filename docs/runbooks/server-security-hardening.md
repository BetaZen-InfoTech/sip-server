# Server security hardening: firewall, exposure and access

Status: IMPLEMENTED (documentation written from the installer, the helper and the panel code). Steps that need a real server are checked only by the live checks in [TESTING.md](../TESTING.md). This page does not claim compliance with any external hardening standard.

## Purpose

Know what the installer already hardened, check it from the panel, and finish the parts that only you can decide: key-only SSH, who can reach the admin panel, which ports are open, updates and backups. The panel never gives you a root shell. Privileged work goes through a restricted local agent and one root helper with fixed operations.

## Who does what

| Work | Who |
|---|---|
| Firewall baseline, fail2ban, automatic security updates, nginx TLS and rate limits, service sandboxing, file permissions | Automatic (installer, on every install and upgrade) |
| Checks of ports, firewall, fail2ban, SSH, updates, drift | Automatic (Diagnostics) |
| Firewall rules of your own, admin panel restriction, VPN, SSH hardening | You, in the panel, with a rollback timer where the panel offers one |
| The provider firewall, the provider web console, closing public SSH, any change made by hand on the server | Manual (you) |

## Prerequisites

- You can open your provider's **web console** and log in as root there. Do this once now. It is your way back in when SSH or the panel is unreachable. See [recovery through the provider console](recovery-console.md).
- An SSH key pair on your computer (`ssh-keygen -t ed25519`).
- The owner account is fully enrolled (password, email code, authenticator or security key), see [owner enrollment](owner-enrollment.md).

## Where it runs

Panel pages: Diagnostics, Server, SSH & root, Firewall, Network & VPN, VPN Manager, SIP security, Domains & SSL, Backups, Update Center. Some commands run on the VPS (provider console or SSH, as root); each command below says where.

## What the installer already did

| Area | State after install | Where to see it |
|---|---|---|
| Firewall (ufw) | Default deny for incoming, allow for outgoing. SSH is allowed on the port(s) sshd really listens on, from anywhere. 80/tcp (redirect and certificate challenge) and 443/tcp (panel, protected by your sign-in factors) are open. SIP, WebRTC, TURN and VPN ports are added only by their own pages and only for the networks you configure. | Firewall > "Current server rules" (rules grouped by owner) |
| Never public | MongoDB 27017, Redis 6379, ARI 8088, AMI 5038, the API listeners 3000 and 3001, 9464 and the internal ports stay on loopback. The Firewall page refuses to open them to the internet. | Server > listening ports (red when reachable from outside), Diagnostics "Exposed ports" |
| fail2ban | SSH jail: 5 failures within 10 minutes give a 1 hour ban. A SIP jail `betazen-asterisk` (5 failures in 10 minutes, 60 minute ban, ports 5060 and 5061). On a server that already ran before, the SIP jail is written **disabled**: enable it yourself in SIP security > Address bans after checking the ignore list. | Diagnostics "fail2ban", SIP security |
| Updates | `unattended-upgrades` installed and enabled. A reboot may still be pending. | Diagnostics "Automatic updates", [scheduled reboot](reboot.md) |
| nginx | TLS 1.2 and 1.3, no server version, request rate limits for sign-in, API and WebSocket paths. | Domains & SSL, [TLS certificates](tls.md) |
| Services | The API and the agent run as their own users (not root). Extra systemd drop-ins (`20-betazen-hardening.conf`) are added for the API, agent, Asterisk, coturn and MongoDB. A service that fails to restart with its drop-in gets it removed again with a warning. | `systemd-analyze security <unit>` on the VPS |
| Secrets and files | `/etc/betazen-sip/master.key` is mode 0400, environment files are not world readable, WireGuard private keys are root only. Credentials are stored encrypted, passwords are hashed with Argon2id. | Configuration Center (drift) |
| Privileged operations | API to agent over a local socket, agent to one root helper through one sudo rule, three layers of validation, one job at a time, audit log. | Jobs, Audit log |

## Steps

1. **Run Diagnostics** (Diagnostics > **Run all**). Look at the security results first: SSH hardening, Exposed ports, Firewall, fail2ban, Admin panel exposure, Automatic updates, Configuration drift. Read each non-passing explanation ("What to do").
2. **Look at what is really open** (Server page, press **Refresh (privileged)**, then the listening ports table; and Firewall > **Inspect server**). Anything database, Redis, ARI, AMI or API that is reachable from outside is shown in red and Diagnostics "Exposed ports" fails. Fix the cause; do not open the port.
3. **Turn password SSH login off** with the safety timer: follow [SSH keys and hardening](ssh-keys-and-hardening.md). Do not skip the step "log in with the key from a second terminal and confirm".
4. **Set up the management VPN** and, when it works, **restrict the admin panel to it**: follow [management VPN](management-vpn.md). This clears the Diagnostics warning "Admin panel exposure" about the VPN peer. It is the single biggest reduction of exposure. Keep the provider console in reach.
5. **Review the firewall** (Firewall > Current server rules). You see every rule with its owner (yours, VPN, SIP, WebRTC and TURN, installer). To block an abusive address add a **Deny** rule with a source network on the "Your rules" tab, press **Preview changes**, then **Apply with rollback window**, and press **Confirm and keep** in the amber banner once the page still works. Guards enforced by the server: no deny rule for your own address, an SSH client or the gateway; SSH cannot be denied; the never-public ports cannot be opened to everyone; SIP, WebRTC and VPN ports are edited only on their own pages; ufw cannot be turned off from the panel. Only one staged change can wait at a time.
6. **Check SIP exposure** (SIP page and SIP security). SIP and media ports are opened only for the carrier and endpoint networks you entered, never `0.0.0.0/0`. Enable the SIP jail if it is disabled (Address bans). Set call limits and spend caps there.
7. **Check certificates** (Domains & SSL): the panel and API host names have a trusted certificate and the expiry alerts are on, see [TLS certificates](tls.md).
8. **Keep it updated.** Security updates install by themselves. Reboot in a quiet period when Diagnostics says a reboot is pending ([scheduled reboot](reboot.md), delay 60 to 600 seconds, typed phrase). Update the controller with the Update Center ([updates and rollback](updates.md)).
9. **Back up** (Backups): backups are encrypted. Run one now and test the restore as described in [backup and restore](backup-restore.md).
10. **Optional, manual: close public SSH.** The panel has no control for this: the SSH rule is an installer rule and the Firewall page cannot remove it. If you want SSH reachable only through the VPN, first prove that SSH works over the tunnel (when the management VPN is enabled, the panel opens the SSH port(s) on `wg-bzmgmt` too), then on the VPS list the rules and delete the public SSH rule by its number:

    ```bash
    # Runs on the VPS (provider console recommended): list rules with numbers
    sudo ufw status numbered
    ```

    A mistake here locks you out of SSH; the provider console is the way back. This change is not staged, not rolled back by the panel, and a later installer repair or upgrade may add the SSH rule again, so check Firewall after each upgrade. Not verified on a live server.
11. **Run Diagnostics again** and download the report (no secrets) as evidence.

## Expected result

Diagnostics shows no critical failure in the security category. Firewall is active with default incoming deny. No internal port is reachable from outside. SSH uses keys only. The admin panel answers only through the VPN or your listed addresses (if you restricted it). fail2ban is active, security updates are on, and a recent backup exists.

## Validation

- Diagnostics > Security results and the downloaded report.
- Server > listening ports; Firewall > Current server rules.
- On the VPS: `sudo ufw status verbose` must show `Default: deny (incoming)`; `sudo ss -tulpn` must show the internal services only on `127.0.0.1`; `sudo fail2ban-client status` lists the jails; `sudo systemctl status unattended-upgrades`.
- From another computer, a password SSH login must be refused.

## Common errors

| Symptom | Meaning and what to do |
|---|---|
| Diagnostics "Firewall" fails | ufw is inactive or its default incoming policy is not deny. Use the Recovery Center or the provider console; see [recovery through the provider console](recovery-console.md). |
| "Exposed ports" fails | A service listens on a public address. Bind it to 127.0.0.1 or close the port; never open it. |
| "Admin panel exposure" warns | No management VPN peer exists yet. Set up [management VPN](management-vpn.md). |
| `lockout_risk` or `protected_port` | The server refused a rule that would cut SSH, your own session or a protected port. Change the rule. |
| `change_pending` (409) | Another staged change is waiting. Confirm or roll it back first. |
| Your firewall change rolled back | You did not confirm in time or a safety check failed. The banner names the reason. |
| SIP, WhatsApp or TURN pages refuse with a message about a pending change | A firewall or WireGuard change awaits confirmation. Confirm or roll back first. |
| The SIP jail is disabled | Expected on an existing server. Enable it in SIP security > Address bans. |
| Configuration drift warns | A managed file differs from its baseline. Review the Configuration Center, see [Configuration Center](configuration-center.md). |

## Where you could lock yourself out

- **SSH hardening** (password login off): the panel proves a key login before it applies and restores the old settings unless you confirm from a new session.
- **Firewall and VPN changes**: staged with a server-side timer that works even if the API is unreachable, and again after a reboot. Before and after each change the helper checks that the default route, the SSH listeners and the SSH firewall rules are unchanged.
- **Admin panel restriction**: must be confirmed from an address in the allow list.
- **Manual changes** (step 10, `ufw`, `sshd_config`): nothing protects you. Keep the provider console open in another window.
- **Break-glass** (runs on the VPS, provider console or SSH as root):

  ```bash
  # Firewall problem: turn ufw off, fix the cause, turn it on again
  sudo ufw disable
  sudo ufw enable
  ```

  ```bash
  # Admin panel restriction problem: open the panel again
  printf '# Managed by BetaZen SIP Controller\n' | sudo tee /etc/nginx/snippets/betazen-admin-access.conf && sudo nginx -t && sudo systemctl reload nginx
  ```

  ```bash
  # VPN problem
  sudo systemctl stop wg-quick@wg-bzmgmt
  ```

  Leaving ufw disabled leaves every service port open: enable it again as soon as you can. For SSH settings see [SSH keys and hardening](ssh-keys-and-hardening.md) and [recovery through the provider console](recovery-console.md).

## Rollback

SSH hardening: **Roll back now** while pending, later **Revert hardening** (typed phrase REVERT SSH HARDENING). Firewall and VPN: **Roll back now** while pending, or delete your rule and apply again. Admin panel restriction: set it back to Open or use the break-glass command. Services: the drop-ins live in `/etc/systemd/system/<unit>.d/20-betazen-hardening.conf` and can be removed on the VPS if a unit misbehaves.

## What this page does not cover

IPv6 firewall rules (the panel plans and filters IPv4 only), a managed intrusion detection system, disk encryption, the provider's own network firewall and anything on the operator's side. SSH port changes and SSH allowed-user lists are never changed by the controller.

## Evidence to export

The Diagnostics report, the audit log entries `ssh.*`, `firewall.rule.*`, `network.change.*`, `network.admin_access.staged` and `vpn.*`, and the Server page ports table.

## See also

[SECURITY.md](../SECURITY.md), [SERVER_SETUP.md](../SERVER_SETUP.md), [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md), [VPN_SETUP.md](../VPN_SETUP.md), [diagnostics](diagnostics.md), [server discovery and services](server-discovery-and-services.md), [security keys](security-keys.md), [security alerts](security-alerts.md).
