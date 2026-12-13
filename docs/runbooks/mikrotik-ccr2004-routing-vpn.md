# MikroTik CCR2004 router: carrier routing and office VPN

Status: IMPLEMENTED (documentation written from the generator code). Not VERIFIED: it has not been imported on a real CCR2004 or a RouterOS CHR. The live checks are in [TESTING.md](../TESTING.md).

## Purpose

Make the CCR2004 the meeting point between the operator VLANs and this server. The router holds the customer address the operator gave you, routes to the operator's networks, and carries SIP and RTP to the VPS through an "office" WireGuard tunnel. The operator sees only its own customer address. The panel generates the RouterOS files and the VPS end of the tunnel. You import the files yourself.

## Who does what

| Work | Who |
|---|---|
| VPS end of the tunnel (`wg-bzoffice`), router peer, allowed addresses, firewall rules on the VPS, generating the router files, handshake and route checks | Automatic (panel), with a rollback timer for VPN changes |
| Cabling, the router's internet uplink | Physical (you) |
| The handoff sheet, customer IP, gateway, networks, the written VPN permission | Operator side |
| Creating the tunnel interface on the router, importing the files, Safe Mode, backups, the router's own internet access and default route | Manual on the device (you) |

## Prerequisites

- RouterOS **7.12 or newer** on the CCR2004. The files **do not** configure the router's internet uplink, default route, DHCP, LAN or masquerade: the router must already reach the internet and the VPS public address.
- The router, its ports and the operator handoff are recorded ([hardware cabling](hardware-cabling-and-ont.md)). The switch is done ([CRS326](mikrotik-crs326-ports-vlans.md)) or the operator cable is connected as the handoff type needs.
- The handoff has all carrier values the files need: customer IP, prefix (8 to 30), gateway, at least one signalling network and one media network, and authentication type. Its VPN permission is **approved**. Without that the handoff cannot be activated and the base file cannot be generated. Use only values from the operator's sheet; the panel fills none in.
- The VPS public address is known (Domains & SSL), or you type the "Endpoint host" in the VPN Manager.
- Console access to the router and a fresh backup.

## Where it runs

Panel: VPN Manager, Hardware Connection Center, MikroTik Manager, SIP. Router: **RouterOS Terminal or WinBox** (not the VPS).

## Order matters

All CCR2004 files need the office router to exist as a VPN peer first, and the peer needs the router's public key, which exists only after the tunnel interface exists on the router. Generating the Router WireGuard file first and adding the peer afterwards does not work: generation stops with "add the office router as a VPN peer first". The panel states the same order where you work: in MikroTik Manager (box "Order for the router tunnel", on every router), in the VPN Manager (hint of the peer public key field) and in the guides. Follow the order below. The server never creates or stores the router's private key: the router makes it, and only the public key is entered.

## Steps

1. **Add the router** (Hardware Connection Center > Devices): model CCR2004, label, operating system `routeros`, version. Confirm the port names with `/interface/print terse` on the Ports tab. Add the operator handoff and set Router and Router port (the router port that receives the trunk or the operator cable). Do not use the port you manage the router through unless you have a console.
2. **Enable the office VPN** (VPN Manager > Interfaces and peers > "Office VPN (CCR2004)" card): tick **Enabled**, keep the prefix length at 30 (a /30 holds the server and one router), keep the **UDP listen port** (default 51821; 1024 to 65535; ports used by SIP, Redis, the database and similar are refused), leave **Endpoint host** empty to use the server's public IP, press **Save** (step-up verification). Press **Apply**, choose a rollback window (60 to 1800 seconds), confirm, then press **Confirm and keep** in the amber banner once the page still works. The card now shows the server tunnel address (first address of the /30, for example `x.x.x.1/30`) and the server public key.
3. **Create the tunnel interface on the router** to get its public key. This is manual (RouterOS Terminal on the CCR2004). 13231 is the port the generated file uses; use another only if you also enter it in MikroTik Manager, field "Router WireGuard listen port":

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /interface/wireguard/add name=wg-betazen listen-port=13231
   /interface/wireguard/print
   ```

   Copy the `public-key` value (44 characters ending in `=`). The private key stays on the router. The generated file reuses this interface by its name `wg-betazen`.
4. **Add the router as a peer** (VPN Manager > Add peer): Interface "Office VPN", Kind "Office router (CCR2004)", a name, paste the public key. "Extra networks behind this peer" is optional (for example your office LAN). Keep keepalive 25. Press **Add peer**. Only one router peer is allowed on the office interface.
5. **Apply the VPN again** (banner "The saved VPN settings are not applied" > **Apply**, window 60 to 1800 seconds, then **Confirm and keep**). A router peer needs a rollback window; 0 is not accepted for it.
6. **Generate the tunnel file** (MikroTik Manager > Open the router): press **Generate files**, download `ccr2004-wireguard-<label in lower case>.rsc`. With the default selection (nothing ticked or unticked by you) the panel generates every file that can be produced and lists the others under "Not generated" with the reason: before a handoff is activated the Router base file is reported there, and the tunnel and firewall files are still made. If you tick files yourself, each ticked file must be producible, otherwise the request is refused with that file's error. The file sets the tunnel address on `wg-betazen` and adds the peer: the VPS public key, `endpoint-address` = your VPS public address, `endpoint-port` = the office port (51821 unless you changed it), `allowed-address` = the VPS tunnel address `/32`, keepalive 25 s. It contains no private key. If the peer has a pre-shared key the file is a one-time secret download.
7. **Import it on the router** (manual). In WinBox press **Safe Mode**, back up:

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /export file=pre-betazen
   /system backup save name=pre-betazen
   ```

   Upload the file (WinBox > Files) and import it with the exact file name that Files shows. It is the same name as the download and as the `/import` line in the file's header comment and in the panel's "How to import" box:

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /import file-name=<the file name shown in Files> verbose=yes
   ```

   Press Safe Mode again to keep it.
8. **Check the tunnel** (VPN Manager > Peers > **Diagnose** > **Run checks**). You want "Handshake" under 180 s ("ok"), traffic in both directions, "through WireGuard" for the route, and ping replies. If not, see the errors table.
9. **Activate the handoff** (Hardware Connection Center > Operator handoffs > Open wizard > 3. Readiness and activation > **Activate**, with step-up verification). It works only when the status is `ready`. Activating is not itself a staged change with a rollback timer: it marks the handoff active and flags the office VPN as changed. The staged part is the VPN apply of step 10. It reserves a SIP transport port (UDP 5071 to 5079; the wizard shows "SIP transport <port>/udp") and adds the operator's signalling and media networks to the router peer's allowed addresses. A VPN change that would replace a route the server already has is refused.
10. **Apply the VPN again** (Apply, window, **Confirm and keep**), then **apply the SIP configuration** (SIP page, section 6) so Asterisk gets the carrier transport bound to the server tunnel address.
11. **Generate the base and firewall files** (MikroTik Manager): leave the default selection (Router base, Router WireGuard, Router firewall) and press **Generate files**, download the files, then import them on the router as in step 7 (backup first, Safe Mode, exact file name).
   - **Router base** per handoff: a VLAN interface `vlan<id>-<operator>` on the router port, the customer IP on it, address lists `bz-<operator>-sig` and `bz-<operator>-media`, routes to every signalling and media network via the operator gateway, a source NAT from the server tunnel address leaving through that VLAN (to the customer IP), a destination NAT for UDP 5060 arriving on that VLAN from the signalling networks to the server tunnel address at the transport port (5071 to 5079), and a destination NAT for UDP 10000 to 20000 from the media networks to the server tunnel address. No default route is touched.
   - **Router firewall**: an interface list `bz-carrier-vlans`, input accepts established traffic and UDP to the router's WireGuard port and drops anything from the carrier VLANs to the router itself. Forwarding allows tunnel to carrier, NATed carrier to tunnel, and established carrier traffic, and drops carrier to carrier and carrier to anything else. It does **not** drop other traffic arriving from the internet (WAN) side, neither to the router nor through it: no such rule is generated, so the router's own default firewall or your own rules stay your responsibility.
12. **SIP ALG** (manual): the base file does not configure it and says to disable it if enabled. On the router run `/ip/firewall/service-port/print`. If the `sip` entry is not disabled, disable it (`/ip/firewall/service-port/set sip disabled=yes`); this is the standard RouterOS command, not generated by the panel.
13. **Check the router's own port settings** (manual, RouterOS behaviour that the panel does not check): the router port that carries the VLAN interface should not be a member of a bridge on the router, otherwise the VLAN interface does not receive the traffic. Check with `/interface/bridge/port/print`.
14. **Report and verify.** In MikroTik Manager press **I imported it** for each file. "Verify from the device state" compares the router's addresses, routes and WireGuard peer with what was generated, and checks the VPS side (handshake younger than 180 s, a route towards a carrier network through `wg-bzoffice`). The box offers `/ip/address/print terse`, `/ip/route/print terse`, `/interface/wireguard/peers/print terse` and `/system/resource/print`; run the one shown and paste it. Finally run **Diagnose** with the optional "SIP OPTIONS target" (an address inside the operator's signalling network).

## Expected result

The Peers table shows the router peer with a recent handshake. `/interface/wireguard/peers/print` on the router shows the VPS key and a last handshake. `/ip/address/print` shows the customer IP on the VLAN interface and the tunnel address on `wg-betazen`. `/ip/route/print` shows a route to each operator network via the gateway. The SIP OPTIONS probe returns a status.

## Validation

- VPN Manager > Peers > Diagnose (handshake, bytes, route, ping, SIP OPTIONS).
- Network & VPN > "Route lookup and ping": an operator signalling address must go out through `wg-bzoffice`.
- MikroTik Manager verification (paste of the commands named in step 14). The VPS-side checks alone never mark a file verified; at least one check observed on the router must pass.
- A real call test with a number from the operator, as in the carrier runbooks.

## Common errors

| Error | Meaning and what to do |
|---|---|
| "add the office router as a VPN peer first" | Do steps 2 to 5 before generating any CCR2004 file. |
| "configure the office VPN interface first" or "the office VPN interface has no public key yet" | Enable, Save and Apply the Office VPN card first. |
| "the VPS public address is unknown: set the endpoint of the office VPN interface" | Enter the Endpoint host on the Office VPN card, or confirm the public IP on Domains & SSL. |
| "no activated handoff is attached to this router; activate a handoff first" | The base file needs an activated handoff whose Router is this device. Do step 9 first. |
| "handoff ... is missing carrier or owner fields" | Complete the handoff (customer IP, prefix, gateway, signalling and media networks, a VLAN, the router port, the transport port). |
| "the office interface already has its router peer" | Only one router peer is allowed. Revoke the old one first. |
| "port ... is reserved for another service" | Pick another UDP port for the office interface. |
| Import error on a line | The port name differs from the catalogue, or RouterOS is older than 7.12. Paste `/interface/print terse` on the Ports tab and regenerate. |
| No handshake | The router has no internet or no default route, the VPS UDP port is blocked, the key in the peer is not the router's current key, or the endpoint host is wrong. Check `/interface/wireguard/peers/print` and ping the VPS public address from the router. |
| Handshake but no ping | Tunnel addresses differ from the peer record, or the router peer's allowed address is wrong. Compare `/ip/address/print` with the peer table. |
| Handshake but calls fail | NAT or firewall rule missing or in the wrong order: compare `/ip/firewall/nat/print` and `/ip/firewall/filter/print` with the generated file. Also check that the SIP configuration was applied and the operator networks are in the handoff. |
| TLS (SIP over TCP) trunk fails | The generated NAT forwards only UDP 5060 and UDP media. A TCP or TLS signalling trunk needs rules you add yourself on the router. Not verified. |
| One-way audio | The media network is incomplete or the operator's NAT policy differs. Compare with the sheet. See [TROUBLESHOOTING.md](../TROUBLESHOOTING.md). |

## Where you could lock yourself out

- **The router.** The files touch no default route, uplink address or management address, so they cannot cut the internet. The risks are importing on a port you are connected through and a typed command of your own. Use Safe Mode with the console connected. If the session drops in Safe Mode, the router undoes the import.
- **This server.** Applying the office VPN is staged with a server-side timer. If you do not press **Confirm and keep**, the previous configuration returns by itself, even if the panel is unreachable or restarted, and also after a reboot. The panel refuses an allowed network that equals a route the server already has outside WireGuard, or one that covers an SSH client or the gateway. SSH is never routed through WireGuard by this product.
- If the panel is not reachable after an apply and the timer has not run yet, use the provider console on the VPS: `sudo systemctl stop wg-quick@wg-bzoffice` (the office VPN stops and carrier calls stop; the management VPN and SSH are separate). See [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md) for the other break-glass commands.

## Rollback

- **Router:** generate **Rollback file** and import it (Safe Mode). On a router it removes only objects whose comment starts with `betazen:`: filter and NAT rules, routes, address lists, interface list and members, addresses, WireGuard peers and VLAN interfaces. The `wg-betazen` interface is kept (with its private key) unless you tick "The rollback file also removes the WireGuard interface". Your own backup remains the real safety net: `/system backup load name=pre-betazen` (standard RouterOS command, restores the whole configuration and reboots).
- **Panel:** Deactivate the handoff (the operator networks leave the office VPN on the next apply, the SIP transport on the next SIP apply). Revoke the router peer in VPN Manager and apply. Disable the Office VPN card and apply to stop the interface.

## Evidence to export

The generated files with their SHA-256, the VPN Manager diagnostic of the router peer, the verification result, the handoff record and the router's `/export` taken after the import. The files contain no key; never paste a private key anywhere.

## See also

[CRS326 ports and VLANs](mikrotik-crs326-ports-vlans.md), [management VPN](management-vpn.md), [hardware cabling](hardware-cabling-and-ont.md), [first trunk and test call](sip-first-trunk-and-test-call.md), [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md), [VPN_SETUP.md](../VPN_SETUP.md), [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md).
