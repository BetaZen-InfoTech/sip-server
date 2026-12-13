# MikroTik setup (CRS326 switch, CCR2004 router)

Status: IMPLEMENTED (generators and verification written; **not VERIFIED**: needs a real CRS326/CCR2004 or a RouterOS CHR, see [TESTING.md](TESTING.md)).
In the panel: **MikroTik Manager**, **Downloads Center**, guide "MikroTik setup (RouterOS)".

Step-by-step runbooks: [CRS326 ports and VLANs](runbooks/mikrotik-crs326-ports-vlans.md) and [CCR2004 routing and office VPN](runbooks/mikrotik-ccr2004-routing-vpn.md). Where they differ from this guide, the runbooks follow the code (file names are `<profile>-<label in lower case, symbols as dashes>.rsc`, the same in the download, the header and the panel; the router tunnel interface must exist, and the router must be added as a VPN peer, before the CCR2004 tunnel and firewall files can be generated).

## Scope and honesty

* Generated files are for **RouterOS 7.12 or newer** on CRS326 and CCR2004. The version is entered by you or parsed from a pasted `/system/resource/print`.
* **SwOS** devices (and any other hardware) get written manual instructions only. This product does not claim to configure them.
* Files are built from validated fields only. Every object carries `comment="betazen:<profile>:<key>"` and is guarded by a "does it exist yet" test, so importing twice is safe. No file resets a device, deletes broadly, changes your default route, or contains a private key (RouterOS creates its own WireGuard key).
* The panel **does not write to routers remotely**. You upload and import the files. Optional read-only RouterOS API-SSL checks exist but are BLOCKED until you enter dedicated credentials.

## Files

| Profile | Device | What it does |
|---|---|---|
| `crs326-vlans` (stage 1) | CRS326 | Bridge (created if missing, `vlan-filtering=no`), ports with PVID and frame types, VLAN table, management VLAN interface and address |
| `crs326-enable-filtering` (stage 2) | CRS326 | One command that turns VLAN filtering on. Run it in Safe Mode from a port in the management VLAN |
| `ccr2004-base` | CCR2004 | VLAN interfaces `vlan<id>-<operator>`, customer IPs, address lists, routes to carrier networks, source NAT for VPS-to-carrier, destination NAT for carrier-to-VPS SIP (UDP 5060 to the VPS transport port 5071-5079) and RTP (10000-20000) |
| `ccr2004-wireguard` | CCR2004 | Interface `wg-betazen`, tunnel address, peer = the VPS office key, keepalive 25 s. A PSK variant exists and is a one-time secret download |
| `ccr2004-firewall` | CCR2004 | Isolates carrier VLANs from each other and from the router (input and forward drops for carrier VLAN traffic) and accepts the tunnel and the NATed carrier traffic between the tunnel and those VLANs. It adds **no** drop rule for traffic from the internet (WAN) side: protecting that interface stays your own job |
| `rollback` | per device | Removes only objects commented `betazen:`; WireGuard interface kept unless you tick the option |

With the default selection the panel generates every file it can and lists each skipped file with its reason (for example `ccr2004-base` while no handoff is activated). A file you tick yourself must be producible, otherwise the request fails with its error. Stage 2 for a switch with no management VLAN recorded produces a warning (the panel asks you to confirm first).

The generator refuses: a carrier role on your management port, two handoffs with the same VLAN, a VLAN on a port that is not in the device's port list, RouterOS older than 7.12, SwOS.

## Prerequisites

1. Devices, ports and cables recorded ([HARDWARE_SETUP.md](HARDWARE_SETUP.md)); port names confirmed with `/interface/print terse`.
2. For the CCR2004: office VPN enabled and applied ([VPN_SETUP.md](VPN_SETUP.md)); the carrier handoff values entered.
3. Local console access or a management-VLAN port. A recent backup.

## Import procedure (you do this on the device)

1. Open WinBox (or the console) and press **Safe Mode**.
2. Backup, typed by you in **Terminal**:

```routeros
# Runs on the MikroTik: RouterOS Terminal
/export file=pre-betazen
/system backup save name=pre-betazen
```

3. Upload the file (the name is `<profile>-<device label in lower case>.rsc`; the panel and the header of the file show the exact `/import` line): WinBox > Files > drag the `.rsc` in (or `scp` from your computer).
4. Import:

```routeros
# Runs on the MikroTik: RouterOS Terminal
/import file-name=crs326-vlans-crs326-a.rsc verbose=yes
```

5. Press Safe Mode again to keep the changes.
6. CRS326 only, after checking the VLANs: from a management-VLAN port, in Safe Mode, import the stage 2 file.
7. CCR2004 WireGuard, **in this order**: (a) enable and apply the office VPN; (b) on the router create the interface and read its public key (the router makes the private key and it never leaves the router); (c) add the router as the office router peer in the VPN Manager with that key and apply; (d) only then generate and import `ccr2004-wireguard`:

```routeros
# Runs on the MikroTik: RouterOS Terminal
/interface/wireguard/add name=wg-betazen listen-port=13231
/interface/wireguard/print
```

## Dry run and history

Each generation shows a line diff against the previous file of the same profile and device. Files are kept in the Downloads Center (checksum, 7-day expiry). A file is marked **outdated** when the inputs changed after it was generated.

## Verification

"I imported it" is your report; it is recorded as `owner_reported`, never as verified. `verified` requires the real device state:

* **Paste** the output of one command at a time (Terminal); the panel sends the matching kind: `/system/resource/print` (`resource`), `/interface/bridge/print terse` (`bridges`, needed for the stage 2 check), `/interface/bridge/port/print terse` (`bridge_ports`), `/interface/bridge/vlan/print terse` (`bridge_vlans`), `/interface/wireguard/peers/print terse` (`wg_peers`), `/ip/address/print terse` (`addresses`), `/ip/route/print terse` (`routes`). Any `private-key=` or `preshared-key=` token is dropped before parsing; the raw paste is not stored.
* Plus VPS-side checks: office peer handshake younger than 180 s and a route lookup of a carrier signalling address through `wg-bzoffice`.

### Optional read-only API-SSL (BLOCKED until configured)

Create a router user with only the `read` policy and enable `api-ssl` restricted to the VPN. Enter host (inside the VPN), user and password in the panel (stored encrypted, never shown again). The first connection shows the certificate SHA-256: compare it with `/certificate/print` on the router and pin it. Only an allowlist of read commands is sent (resource, routerboard, interface, bridge, bridge port, bridge vlan, wireguard peers without keys, ip address, ip route). No write command exists.

## Rollback

Import `rollback-<device label in lower case>.rsc` the same way. Check the printed list first: it removes only `betazen:` objects. For a CRS326 it turns VLAN filtering off first. There is no `/system reset-configuration` anywhere. If you are locked out, use the console or the router's reset button and your pre-betazen backup.

## Troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| Import error on a line | Port name differs from the catalogue | Paste the interface list on the Ports tab, regenerate |
| Cannot reach the switch after stage 2 | Filtering enabled from a non-management port, or no management VLAN and address recorded for the switch (Hardware, Ports tab) | Safe Mode reverts; else console |
| No WireGuard handshake | Router uplink down, VPS port blocked, public key not entered | Check default route, ping the VPS, add the peer |
| Handshake ok, no calls | NAT rule or carrier network missing | Compare the generated NAT with the readiness list |
| Verification shows "differs" | Someone changed the device or the file was only partly imported | Re-import, paste again |
