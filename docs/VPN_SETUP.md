# VPN setup (WireGuard)

Status: IMPLEMENTED (not yet VERIFIED; live checks 4 to 6 in [TESTING.md](TESTING.md)).
In the panel: **VPN Manager**, **Network & VPN**, guide "WireGuard VPN setup".

Step-by-step runbooks: [management VPN](runbooks/management-vpn.md) and, for the office router end, [CCR2004 routing and office VPN](runbooks/mikrotik-ccr2004-routing-vpn.md). See also [server security hardening](runbooks/server-security-hardening.md).

## Purpose

Two WireGuard server interfaces on this VPS (ADR-70):

| Interface | Default UDP port | For | Peers |
|---|---|---|---|
| `wg-bzmgmt` | 51820 | You: laptop, phone. Reaches the admin panel and (optionally) SSH over the tunnel | Many owner devices |
| `wg-bzoffice` | 51821 | The office MikroTik CCR2004: carries SIP and RTP to the operator networks | Exactly one office router |

Carrier traffic model (ADR-71): the operator handoff VLANs end on the CCR2004; the VPS reaches the carrier signalling and media networks through `wg-bzoffice`; the router translates addresses so the operator sees only its own customer IP.

```mermaid
flowchart LR
  Laptop["Owner laptop / phone"] -- "wg-bzmgmt" --> VPS
  Router["CCR2004"] -- "wg-bzoffice" --> VPS["This VPS"]
  Router --- Carrier["Operator networks (VLANs)"]
```

## Keys (important)

* The interface private keys are created on the server in root-only files, never read by the panel, never in a config file, never in a backup. After restoring onto a new server, **apply the VPN again and re-issue the peer files**.
* **Peer-generated keys are preferred**: the device creates its own key; you paste only the public key. Mandatory for the router.
* **Server-generated keys** (owner devices only): the key pair is created on the server, the private key is kept for 15 minutes and leaves exactly once, after a fresh verification, in a file and QR code shown in a dialog. It is never logged. The server keeps only the public key. Treat the file like a password.
* Optional pre-shared key per peer; it makes the downloads secret-bearing.
* Client files route only the server tunnel address, never all traffic.

## Set up the management VPN

1. VPN Manager > Interfaces > Management VPN: tick Enabled, choose the prefix (a /24 is plenty), keep the port, enter the public endpoint if it differs from the server IP. Save (verification needed).
2. **Apply**: choose a rollback window and confirm from the banner once the page still works. The server writes `/etc/wireguard/wg-bzmgmt.conf`, starts the interface and opens its UDP port in the firewall.
3. Add peer. Preferred: install WireGuard on your device, create an empty tunnel, copy its public key and paste it. Or generate on the server and download once.
4. Apply again (peer changes use a short or zero window; they do not touch SSH).
5. Activate the tunnel on the device; the handshake appears within a minute. Use **Diagnose**.

### Install on a device (runs on your device)

| OS | Steps |
|---|---|
| Windows | Install WireGuard from wireguard.com/install; Add Tunnel > Import tunnel(s) from file; Activate |
| macOS | Install WireGuard from the Mac App Store; Import tunnel(s) from file; Activate |
| Linux | `sudo apt install wireguard-tools`; `sudo install -m 600 betazen-mgmt.conf /etc/wireguard/wg-betazen.conf`; `sudo wg-quick up wg-betazen` |
| Android | WireGuard from Google Play; + > Scan from QR code |
| iOS | WireGuard from the App Store; Add a tunnel > Create from QR code |

## Set up the office VPN (router)

The router peer must exist **before** the Router WireGuard file can be generated, and the peer needs the router's public key. The order is therefore:

1. Enable and apply the office VPN (a /30 is enough).
2. On the router (RouterOS Terminal) create the interface and read its key: `/interface/wireguard/add name=wg-betazen listen-port=13231`, then `/interface/wireguard/print`, and copy the public key. The router creates its private key; this server never sees or stores it.
3. Add peer kind "Office router" in the VPN Manager with that public key (peer-generated only), apply.
4. MikroTik Manager: generate **Router WireGuard** (the default selection also tries the other router files and reports any it had to skip), import it on the CCR2004 ([MIKROTIK_SETUP.md](MIKROTIK_SETUP.md)).
4. When an operator handoff is activated, its signalling and media networks join the router peer's allowed addresses on the next apply. A router's allowed addresses never include `0.0.0.0/0`.

## Restrict the admin panel to the VPN (optional, ADR-74)

Network & VPN > Admin panel access: add the management VPN range plus your current address, preview, apply, confirm from an allowed address. Connect through the VPN first. To undo, switch back to Open, or use the break-glass command in [NETWORK_CONFIGURATION.md](NETWORK_CONFIGURATION.md).

## Diagnostics

Diagnose a peer: handshake age, bytes in and out, endpoint, route lookup of the peer address, ping, and for the office router an optional SIP OPTIONS probe to a carrier signalling address (only inside activated handoff networks). The result includes explanations for the likely cause.

```bash
# Runs on the VPS over SSH: raw state (private keys are never printed by "wg show")
sudo wg show wg-bzmgmt
```

## Revoke and rotate

* **Revoke** removes the peer on the next apply. Refused while your own browser uses that tunnel.
* **Rotate** replaces the key (server-generated owner devices in the panel; for the router remove and re-add the peer with its new public key). The old key keeps working until you apply.

## Rollback

Every apply has a server-side timer. If you do not confirm, the previous configuration is restored. If the server reboots while a change is unconfirmed, the rollback still happens at boot (or the timer is re-armed for the remaining time). A change that removes the peer you are connected through, or that routes a network the server already routes elsewhere, is refused. Manual stop if ever needed (runs on the VPS): `sudo systemctl stop wg-quick@wg-bzmgmt` or `wg-bzoffice`.

## Troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| No handshake | Wrong key | Rotate the peer, re-import |
| No handshake | UDP blocked on the client network | Try a phone hotspot; check the firewall page shows the UDP port |
| Handshake then silence | NAT without keepalive, or MTU | Keepalive 25 s (already set); set MTU 1380 |
| Ping fails, handshake ok | Missing return route or allowed address | Check allowed IPs and the other side's route |
| Overlapping networks | Tunnel range equals a client network | Planner: choose another range |
| Wrong VLAN or cable (router) | Router cannot reach the VPS public IP | Check uplink and default route on the router |
