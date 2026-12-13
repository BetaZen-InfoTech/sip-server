# Hardware setup (ONT, MikroTik CRS326, CCR2004)

Status: IMPLEMENTED (panel and generators written; not yet VERIFIED against real devices, see the live checks in [TESTING.md](TESTING.md)).
In the panel: **Hardware Connection Center** (devices, ports, cables, diagram, labels, operator handoffs) and the guide "Hardware connection".

Step-by-step runbooks: [hardware cabling and operator ONT connection](runbooks/hardware-cabling-and-ont.md), [CRS326 ports and VLANs](runbooks/mikrotik-crs326-ports-vlans.md), [CCR2004 routing and office VPN](runbooks/mikrotik-ccr2004-routing-vpn.md). The runbooks follow the code where this guide differs: the router end of the tunnel is `wg-betazen` (the VPS end is `wg-bzoffice`), and the supported models include CRS326-24G-2S+RM/IN, CRS326-24S+2Q+RM, CCR2004-16G-2S+, CCR2004-16G-2S+PC and CCR2004-1G-12S+2XS.

## Purpose

Describe, record and print how the operator connections, the switch, the router and this server are cabled, and keep the operator-supplied parameters for each handoff.
The panel records and draws; it cannot plug a cable or provision an operator.

## Who does what

| Step | Who | Notes |
|---|---|---|
| Mounting, cabling, SFP modules, power | Physical (you) | Nothing here is automatic. |
| Operator provisioning, handoff sheet, written permission to carry the traffic over a VPN | Operator side | Not under your or this product's control; lead times are the operator's. |
| Recording devices, ports, cables; conflict checks; diagram; labels; handoff readiness | Automatic (panel) | Real data only, nothing invented. |
| Importing RouterOS files on the MikroTik; everything on SwOS | Manual on the device | See [MIKROTIK_SETUP.md](MIKROTIK_SETUP.md). |

## Typical topology

```text
 Operator ONT / CPE ----C01 (access, VLAN 101)----> [ CRS326 ] ----C02 (trunk 101,102,...)----> [ CCR2004 ] ----C03 (uplink)----> Internet
 (Jio, Airtel, Vi, BSNL)                              switch                                       router                              |
                                                                                                     |                                  |
                                                                                    WireGuard tunnel "wg-bzoffice" over the internet to
                                                                                                                                    v
                                                                                                                              this VPS (Asterisk)
```

```mermaid
flowchart LR
  ONT["Operator ONT / CPE"] -- "C01 access VLAN" --> SW["MikroTik CRS326"]
  SW -- "C02 trunk" --> RT["MikroTik CCR2004"]
  RT -- "C03 uplink" --> NET((Internet))
  RT -. "WireGuard wg-bzoffice" .-> VPS["This VPS"]
```

The VLAN number per operator is **your choice** (untagged handoffs) or **the operator's** (tagged handoffs). The panel never prefills either.

## Prerequisites

* A fresh install with the panel reachable and, ideally, the management VPN working (see [VPN_SETUP.md](VPN_SETUP.md)).
* The exact model names of your devices. Supported for generated files: CRS326-24G-2S+ and CRS326-24S+2Q+ (RouterOS), CCR2004-16G-2S+ and CCR2004-1G-12S+2XS (RouterOS 7.12 or newer). SwOS and any other hardware get written manual instructions only; this product does not claim to configure them.
* Console access (or a management-VLAN port) to each MikroTik.

## Steps

1. **Devices**: Hardware Connection Center > Devices. Choose the model; ports are pre-filled from the catalogue and shown as *to be confirmed*.
2. **Confirm port names**: on each MikroTik, in **Terminal**, run `/interface/print terse` and paste the output on the Ports tab. The names are replaced by the real ones.
3. **Management VLAN and address** (switches; the router files do not use it; Ports tab, top block, or when adding the device): the management VLAN, the port you manage from, the device address with prefix and an optional gateway. Without them no management address is generated for the switch and stage 2 (VLAN filtering) can lock you out; the MikroTik Manager warns and asks for confirmation.
4. **Ports and VLANs**: set each port's role (`carrier_access`, `carrier_tagged`, `trunk`, `uplink_internet`, `mgmt`, `lan`) and VLAN mode.
5. **Cables**: record each cable; codes `C01`, `C02`, ... are assigned. One cable per port; the server refuses a port that is already cabled.
6. **Labels**: Labels tab > Print. Stick a label on both ends before plugging in.
7. **Operator handoffs**: add one per operator (see below).
8. **Diagram**: Diagram tab; "Save as SVG file" puts it in the Downloads Center.

## Operator handoffs

For each operator the wizard has three steps: where it connects (physical), the values from the operator, readiness and activation.

* The carrier fields (customer IP, prefix, gateway, SIP proxy, registrar, authentication type, signalling and media networks, DNS, codecs, DTMF, DID range, CLI rules, channels, CPS, NAT policy, VPN permission, contact, reference) start **empty** and are marked "From the carrier". Operator presets contain names and hints only, never values.
* "Generate the sheet to send to the operator" produces a Markdown handoff sheet listing what to ask for, the values entered so far and blanks marked.
* Readiness shows what is missing and who supplies it, overlap conflicts and the VPN permission. **Activation is blocked** when required values are missing, when the carrier network overlaps another carrier or one of your ranges, or when the operator has not approved carrying the traffic over a VPN. Isolation of overlapping carrier networks (VRF, namespaces, address mapping) is not automated in this release.

## Verification

* Link lights on both ends; `/interface/print` on the router shows `R` (running) on the used ports.
* After import: MikroTik Manager > verify (paste the command output). The panel compares VLANs, PVIDs and addresses with what it generated.
* After activation: VPN Manager > Diagnose the office router peer (handshake, route to the carrier networks, SIP OPTIONS probe).
* A bidirectional audio test per trunk needs an authorized test number at the operator; that is a manual test call, the evidence is recorded on the handoff.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| No link light | Wrong cable or SFP, port disabled | Try another port or cable; check speed on the cable record. |
| Link but no traffic | VLAN on the port differs from the operator's tag | Compare the Ports tab with the handoff sheet. |
| Locked out of the CRS326 | VLAN filtering enabled from the wrong port | Console cable or reset button; this is why filtering is a separate second file run in Safe Mode. |
| Readiness stays "awaiting external action" | Operator values missing | Ask the operator for the missing fields listed. |
| "Blocked: overlap" | Two networks share addresses | Ask the operator for another range or a mapping; never activate overlapping networks. |

## Rollback

Hardware records can be edited or deleted (a cabled device or an active handoff must be released first). Device configuration rollback is the generated rollback file ([MIKROTIK_SETUP.md](MIKROTIK_SETUP.md)).
