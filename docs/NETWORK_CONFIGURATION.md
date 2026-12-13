# Network configuration (addresses, planner, firewall, admin access)

Status: IMPLEMENTED (not yet VERIFIED; live checks in [TESTING.md](TESTING.md)).
In the panel: **Network & VPN**, **Network Planner**, **Firewall**, **Downloads Center**, guide "Network, IP addresses and firewall".

Step-by-step runbooks: [server security hardening](runbooks/server-security-hardening.md), [management VPN](runbooks/management-vpn.md), [hardware cabling](runbooks/hardware-cabling-and-ont.md), [CRS326](runbooks/mikrotik-crs326-ports-vlans.md) and [CCR2004](runbooks/mikrotik-ccr2004-routing-vpn.md).

## Purpose

Show what the server's network really looks like, plan address ranges without overlaps, and change only the parts this product is allowed to change, with a server-side timed rollback.

## What is automatic, and what never is

| Area | Automatic from the panel | Never automatic (ADR-68) |
|---|---|---|
| Reading the network | `ip -j address/route/rule/link`, listening sockets, resolvers, WireGuard state, SSH ports and clients, Docker bridges (read-only) | - |
| WireGuard interfaces `wg-bzmgmt`, `wg-bzoffice`, routes `dev wg-bz*` | Yes, staged with rollback | - |
| Firewall (ufw) | Rules tagged `betazen-owner` and `betazen-wg`, staged with rollback | Disabling ufw, SSH rules, never-public ports, ports owned by SIP/WebRTC/VPN pages |
| Admin panel access restriction | nginx allow-list snippet, staged with rollback | - |
| Provider network (netplan, cloud-init), default route, the interface that carries SSH | No | Not touched |
| Additional host IP addresses | A generated `90-betazen-secondary.yaml` file plus commands | You apply it over SSH with `netplan try` |
| IPv6 | Shown in discovery; no planning or owner firewall rules | IPv4 only in this release |

## Addresses: the distinctions the panel keeps

| Value | Meaning | Where it comes from |
|---|---|---|
| Interface address | What is configured on a server interface | Discovery |
| Provider static public IP | The address the provider gave you | Confirmed on Domains & SSL, or an interface when it is public |
| NAT egress IP | What the internet sees when the server connects out | A DNS-based probe (cached 10 minutes); differs from the interface address behind NAT |
| Advertised SIP address | What Asterisk uses towards peers | The default-route interface address (Asterisk binds all addresses) |
| Advertised media address | What RTP uses | `RTC_PUBLIC_IPV4` when set, else the interface |
| VPN addresses | Tunnel addresses of `wg-bz*` | WireGuard state |
| Operator addresses | The customer IP and networks each carrier assigned | Carrier handoffs (entered by you from the operator sheet) |

Run "Discover now" on Network & VPN. No discovery means an explicit empty state, never guessed values.

## Network Planner

* Ranges are stored as integer start/end; overlap detection covers VPS, office, operator, Docker and VPN ranges.
* **Planned** ranges (management VPN, office VPN, VPS private, office LAN, management LAN, reserved) are disjoint from everything. Allocation is transactional (serialized by a counter write conflict) with a unique index on active planned CIDRs, so two simultaneous requests never receive the same block.
* **Facts** (observed on the server, supplied by a carrier) may overlap; overlaps become conflicts. Two carriers with overlapping networks, or a carrier overlapping the VPS, office or VPN ranges, **block activation**. VRF, namespace or address-mapping isolation is not automated in this release (documented manual design).
* Default pool `10.240.0.0/16`; suggested management VPN `10.240.10.0/24`, office VPN `10.240.20.0/30`.
* Export the plan as JSON or YAML (no keys); import accepts JSON only, previews first, creates only what is missing and never overwrites.

## Staged changes and rollback (ADR-67)

Every firewall, WireGuard or admin-access change goes through the same pipeline:

1. The panel previews the difference and refuses blocked changes (lock-out risk, protected ports, port owned elsewhere).
2. You apply with a rollback window (60 to 1800 seconds, default 300). Step-up verification is required.
3. The root helper snapshots the files, applies, and checks that the default route, the SSH listeners and the SSH firewall rules are unchanged.
4. A transient systemd timer is armed **on the server**. If you do not confirm in time, the timer restores the snapshot. This works even if the API or the panel is unreachable or restarted.
5. A banner on every network page shows the countdown. **Confirm and keep** or **Roll back now**. Only one change can be pending at a time.

For the admin access restriction, confirmation must come from an address inside the new allow list.

Additional protections of the staged pipeline:

* **Through the VPN.** When you work through the management tunnel, the address the server sees is your tunnel address. The server then also protects the public address your tunnel comes from: a deny rule or an allowed network that contains it is refused. A VPN change that removes or disables the peer you are connected through, or that no longer routes your tunnel address, is refused with a rollback window of 0 and needs a window of at least 60 seconds, so a lock-out is undone automatically.
* **Existing routes.** A WireGuard allowed network that equals a route this server already has outside WireGuard (static routes, connected networks, the default route) is refused in the preview and again by the helper, because the VPN route would replace it.
* **Reboot.** The rollback timer is a transient systemd timer that does not survive a reboot. The installer therefore enables `betazen-net-recover.service`, which runs at boot only while a pending change exists: an expired change is rolled back, an unexpired one gets its timer re-armed for the remaining time (`bz-helper net-recover`).
* **Other firewall pages.** The SIP, WhatsApp (Meta) and TURN pages edit the same ufw files. While a firewall or WireGuard change awaits confirmation they are refused with a message (confirm or roll back first), because the rollback restores the ufw rule files and would otherwise undo their change silently. An expired pending change is rolled back before they continue. Admin-access changes do not block them.

## Firewall page

* Current ufw rules are shown grouped by owner: yours, VPN, SIP, WebRTC/TURN, installer.
* Your rules are saved as desired state; nothing changes until you preview and apply.
* Guards (also enforced by the server): no rule opens 27017, 6379, 8088, 5038, 3000, 3001 or 9464 to the internet; no deny rule can cover your own address, an SSH client or the gateway; SSH cannot be denied; SIP, WebRTC and VPN ports are edited on their own pages.
* "Blocked addresses" lists your deny rules. Automatic blocking of SIP scanners is a separate feature.

## Admin panel access (optional)

Default is open (password, email code and authenticator remain mandatory). To restrict: Network & VPN > Admin panel access. List the management VPN range and your current address, preview and apply. `/`, `/admin/v1/` and the static assets are restricted; `/v1` (applications), WebRTC and the certificate challenge are not. Localhost is always allowed for health checks. With global IPv6 on the server, an IPv4 list blocks IPv6 clients: the preview warns.

## Commands (labelled by where they run)

```bash
# Runs on the VPS over SSH: read-only look at what the panel shows
ip -j address; ip -j route; sudo ufw status numbered; sudo ss -tulpn
```

```bash
# Runs on the VPS (provider console or SSH): break-glass if you are locked out
sudo ufw disable                                   # firewall problem; re-enable after fixing
printf '# Managed by BetaZen SIP Controller\n' | sudo tee /etc/nginx/snippets/betazen-admin-access.conf && sudo nginx -t && sudo systemctl reload nginx   # admin restriction
sudo systemctl stop wg-quick@wg-bzmgmt             # VPN problem (SSH is never routed through WireGuard by this product)
```

## Secondary host IP addresses (manual)

Downloads Center > "Secondary host IP address (netplan)". The generated file goes to `/etc/netplan/90-betazen-secondary.yaml`; apply with:

```bash
# Runs on the VPS over SSH. netplan rolls back by itself after 120 s unless you press Enter.
sudo install -m 600 90-betazen-secondary.yaml /etc/netplan/90-betazen-secondary.yaml
sudo netplan try
```

## Troubleshooting

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md), section "Network, VPN and MikroTik".
