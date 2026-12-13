# Management VPN (WireGuard) for the owner

Status: IMPLEMENTED (documentation written from the code). Not VERIFIED against a real laptop, phone or provider network. The live checks are in [TESTING.md](../TESTING.md).

## Purpose

Give your own laptop and phone a private WireGuard tunnel to this server (interface `wg-bzmgmt`), and, if you choose, restrict the admin panel to that tunnel. The tunnel carries only the server's tunnel address, not all of your traffic. SSH is never routed through WireGuard by this product.

## Who does what

| Work | Who |
|---|---|
| Choosing the network, writing `/etc/wireguard/wg-bzmgmt.conf`, starting the interface, opening its UDP port, allowing the panel (443/tcp) and the SSH port(s) on the tunnel, staged with a rollback timer | Automatic (panel and privileged helper) |
| Creating the peer key on your device, installing the WireGuard app, importing the file, switching the tunnel on | Manual on your device |
| UDP reachability from your network to the server | Network in between: if a network blocks UDP, use another network |

## Prerequisites

- You can sign in to the panel, and your provider's web console works (open it once now, in case you lock yourself out).
- The server's public IP is known (Domains & SSL), or you know it and type it in the "Endpoint host" field.
- Your provider firewall allows the UDP port you choose (default 51820). The panel opens the port in the server firewall (ufw) itself when you apply.

## Where it runs

Panel: VPN Manager (tabs "Interfaces and peers", "Add peer", "Install on a device"), Network & VPN > "Admin panel access", Network Planner (optional). Your device: the WireGuard app.

## Steps

1. **Optional: look at the plan.** Network Planner shows the address pool (default `10.240.0.0/16`). A management tunnel network of `10.240.10.0/24` is the suggested one. A free block is taken from the pool automatically; the panel refuses overlaps.
2. **Enable the management VPN** (VPN Manager > Interfaces and peers > "Management VPN" card, interface `wg-bzmgmt`). Tick **Enabled**. Prefix length: 24 is plenty (allowed 16 to 30). **UDP listen port**: default 51820 (1024 to 65535; the port must differ from the office VPN and must not be one the server uses for something else). **MTU** (optional, 1280 to 1500). **Endpoint host in client files**: the public name or IP your devices connect to; empty means the server public IP from Domains & SSL. Press **Save** (step-up verification). The card shows the network and the server tunnel address (the first address of the network, for example `10.240.10.1/24`).
3. **Apply.** A banner "The saved VPN settings are not applied on the server yet" appears: press **Apply**, choose the rollback window (60 to 1800 seconds; 0 is only for changes that touch peers only), confirm. The server writes the interface file, starts the interface and opens the UDP port. When the page still works, press **Confirm and keep** in the amber banner. If you do nothing the server undoes the change by itself.
4. **Create your device's key and add the peer.** The recommended way is peer-generated: the private key never leaves your device.
   - **Windows or macOS:** install the WireGuard app, "Add empty tunnel", copy the **public key** it shows.
   - **Linux:** the peer's "Files" button gives a setup script (see below); or `wg genkey | tee private.key | wg pubkey`.
   - **Android or iOS:** install WireGuard, add an empty tunnel, copy its public key. (Or use the server-generated option below.)

   VPN Manager > **Add peer**: Interface "Management VPN", Kind "Owner device", a name, "I paste the device public key", paste the key (44 characters ending in `=`). Leave "Add a pre-shared key" off unless you want it (the files then contain a secret that downloads once). Keepalive stays 25. Press **Add peer** (step-up).
5. **Apply again** (banner > **Apply**). A change that only adds peers may use a window of 0; use 60 or more if you prefer a safety timer.
6. **Complete the tunnel on your device.** In the Peers table press **Files** on your peer and download the "Peer block" file. It contains `PublicKey` (the server), `Endpoint`, `AllowedIPs` (the server tunnel address /32 only) and `PersistentKeepalive = 25`, and a comment with **your tunnel address**. In the WireGuard app edit the empty tunnel: under `[Interface]` add `Address = <your tunnel address>/32` (from the Peers table, column "Tunnel address"), then paste the `[Peer]` block. On Linux, run the downloaded script with sudo on your Linux computer: it writes the interface file, prints your public key (enter it in the panel if you did not yet) and tells you to run `systemctl enable --now wg-quick@<name>`.
   - **Alternative, server-generated key** (owner devices only, convenient for a phone): in Add peer choose "Generate the key pair on the server". The interface must already be applied. The private key exists on the server for 15 minutes and leaves exactly once, after a fresh verification, as a file and a QR code in a dialog ("This file contains a private key"). Save it, or scan the QR code in the phone app (Android: + > Scan from QR code; iOS: Add a tunnel > Create from QR code), then press **I saved it, close**. It cannot be shown again; rotate the peer to get a new one. Treat the file like a password.
7. **Switch the tunnel on** in the app. A handshake appears within about a minute.
8. **Check** (VPN Manager > Peers > **Diagnose** > **Run checks**): handshake "ok" (under 180 s), traffic received and sent, route to the tunnel address "through WireGuard", ping replies.

### Install on a device (runs on your device)

| System | Steps |
|---|---|
| Windows | Install WireGuard from wireguard.com/install. Add Tunnel (file or empty tunnel), edit, then **Activate**. |
| macOS | Install WireGuard from the Mac App Store, import or add an empty tunnel, activate. |
| Linux | `sudo apt install wireguard-tools resolvconf`, `sudo install -m 600 <file>.conf /etc/wireguard/wg-betazen.conf`, `sudo wg-quick up wg-betazen` (stop: `sudo wg-quick down wg-betazen`). |
| Android | WireGuard from Google Play. + > Scan from QR code, or import the file. |
| iOS | WireGuard from the App Store. Add a tunnel > Create from QR code. |

## Optional: restrict the admin panel to the VPN

Do this only after the tunnel works. Until then the panel is open on HTTPS and protected by your password, email code and authenticator.

1. **Connect through the VPN first**, then open the panel again at the server's tunnel address, for example `https://10.240.10.1/` (your actual address is on the Management VPN card). Expect a certificate warning if the certificate is issued for a domain name and not for the address; I could not verify this behaviour from the code.
2. Network & VPN > **Admin panel access**. The page shows "Your address as the server sees it". Through the tunnel that is your tunnel address.
3. Choose **Restricted to the networks below**. Add the management VPN network (the suggested chips fill it in) and, if you want a second way in, your current public address. Do not remove your own current address from the list.
4. Press **Preview**, read blocks and warnings (with global IPv6 on the server an IPv4 list also blocks IPv6 clients), set the rollback window (60 to 1800), press **Apply with rollback window**, confirm.
5. **Confirm and keep** in the banner, **from an address inside the list** (the VPN). If you confirm from outside the list or not at all, the change is undone.

What is restricted: `/`, `/admin/v1/` and the static assets. Not restricted: `/v1` (applications), WebRTC and the certificate challenge. Localhost is always allowed.

## Expected result

The Management VPN card shows state `active` with its network, the peer shows a handshake under 180 s, and `https://<server tunnel address>/` opens the panel through the tunnel. When restricted, a browser outside the list gets a refusal.

## Validation

- Peers table: state and "Handshake".
- Diagnose: handshake, traffic, route, ping.
- Diagnostics page > Security: "Admin panel exposure" (it reports a warning until at least one VPN peer exists; it does not check whether you restricted the panel).
- Raw state, runs on the VPS over SSH (private keys are never printed): `sudo wg show wg-bzmgmt`.

## Common errors

| Error | Meaning and what to do |
|---|---|
| "the public address of this server is unknown: set the endpoint host" | Fill "Endpoint host in client files" or confirm the public IP on Domains & SSL. |
| "apply the interface first so that the server public key exists, then add the peer" | You chose a server-generated key before the first Apply. Apply, then add the peer. |
| "port ... is reserved for another service" or "the other VPN interface already uses this port" | Choose another UDP port. |
| "the interface has peers; revoke them before changing its network" | Revoke the peers, or keep the network. |
| "the planner refuses a range: overlaps ..." | The tunnel network equals a network one of your devices already uses. Choose another range in the Network Planner. |
| "a rollback window of 0 is only allowed when only peers change" | Use 60 or more for interface changes. |
| "this change removes or disables the VPN peer your session comes through" | You are connected through that peer. Use a window of at least 60 seconds, or work from another connection. |
| "you are connected through this peer: revoking it would cut your own session" | Revoke it from a connection that does not use it. |
| "allowed network ... is already routed on this server" | The VPN route would replace an existing route. Choose another network. |
| "that public key already belongs to peer ..." | The key is registered. Create a fresh key on the device. |
| Secret download says it was consumed (410) | Rotate the peer to get a new file. |
| No handshake: wrong key | The server holds another public key than the device. Rotate the peer and import again. |
| No handshake: UDP blocked | Try a phone hotspot. The server firewall shows the port under "VPN (VPN Manager)" on the Firewall page. |
| Handshake, then silence | A NAT without keepalive (set to 25 s already) or MTU: set the MTU to 1380 and apply. |
| Handshake but ping fails | A missing allowed address or tunnel address on the device: compare `Address` with the Peers table. |

## Where you could lock yourself out

- **Restricting the admin panel is the main risk.** The panel allows it only when your current address is in the new list, and it must be confirmed from an address in the list. If it still goes wrong the server undoes it at the end of the window. If you have already confirmed and later lose the VPN, you cannot open the panel from outside the list.
- Do not restrict the panel before you have signed in through the tunnel at least once.
- **Break-glass** (runs on the VPS, in the provider web console or over SSH). Make the panel open again:

  ```bash
  # Runs on the VPS: opens the admin panel to everyone again (password, email code and authenticator still apply)
  printf '# Managed by BetaZen SIP Controller\n' | sudo tee /etc/nginx/snippets/betazen-admin-access.conf && sudo nginx -t && sudo systemctl reload nginx
  ```

  Stop the management tunnel (SSH and the panel's public address are not affected):

  ```bash
  # Runs on the VPS
  sudo systemctl stop wg-quick@wg-bzmgmt
  ```

  If the firewall is the problem: `sudo ufw disable`, fix the cause, then `sudo ufw enable`. The panel itself never turns ufw off.
- If the server restarts while a VPN or firewall change is unconfirmed, a boot-time service (`betazen-net-recover.service`) rolls it back or re-arms the timer.
- The panel cannot lock out the SSH session: before and after each change the privileged helper checks that the default route, the SSH listeners and the SSH firewall rules are unchanged and refuses a change that would cover an SSH client, your own address or the gateway.

## Rollback

While a change is pending: **Roll back now** in the banner. Later: disable the peer by **Revoke** (applies on the next Apply), or untick **Enabled** on the Management VPN card, Save and Apply. To go back to an open panel: Network & VPN > Admin panel access > **Open** > Preview > Apply, or the break-glass command above. **Rotate key** replaces a server-generated key; the old key keeps working until you Apply. For a peer-generated device, revoke the peer and add it again with its new public key.

## Keys and backups

The server's interface private keys are in root-only files (`/etc/wireguard/bz-keys/`), never read by the panel, never in a configuration file or a backup. After restoring a backup onto a new server, apply the VPN again and issue the peer files again.

## Evidence to export

The peer list, the Diagnose result, the pending-change list (Network & VPN) and the audit entries `vpn.*` and `network.admin_access.*`. Files you download hold no private key unless you used the server-generated option.

## See also

[VPN_SETUP.md](../VPN_SETUP.md), [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md), [server security hardening](server-security-hardening.md), [SSH keys and hardening](ssh-keys-and-hardening.md), [recovery through the provider console](recovery-console.md), [CCR2004 routing and VPN](mikrotik-ccr2004-routing-vpn.md).
