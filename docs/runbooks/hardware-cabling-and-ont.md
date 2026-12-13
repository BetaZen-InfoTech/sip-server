# Hardware cabling and operator ONT connection

Status: IMPLEMENTED (documentation written from the code). Nothing in this runbook has been run against real cables, a real ONT or a real operator. Steps that need hardware or an operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Record your devices, ports and cables in the panel, print the labels, plug everything in the right order, and connect the operator ONT (or operator router) so that the next runbooks can configure the switch and the router. The panel records and draws. It cannot plug a cable, see a link light or provision an operator.

## Who does what

| Work | Who | Notes |
|---|---|---|
| Mounting, cables, SFP modules, power | Physical (you) | Nothing here is automatic. |
| Fibre into the ONT, ONT provisioning, which ONT port carries the service, the handoff sheet, written permission to carry the traffic over a VPN | Operator side | You cannot speed this up from the panel. Ask the operator for it in writing. |
| Recording devices, ports and cables, conflict checks, wiring diagram, labels, handoff readiness | Automatic (panel) | Real data only. No operator value is prefilled. |
| Reading port names and link state on a MikroTik, importing files | Manual on the device | Next runbooks. |

## Prerequisites

- The model names of your devices. The catalogue has: CRS326-24G-2S+RM, CRS326-24G-2S+IN, CRS326-24S+2Q+RM, CCR2004-16G-2S+, CCR2004-16G-2S+PC, CCR2004-1G-12S+2XS and a generic "Operator ONT / CPE" (ports PON, LAN1 to LAN4). Anything else is entered by hand and is never configured automatically.
- Console access to each MikroTik (WinBox or a console cable).
- The operator order is placed. The operator sends the handoff values later; you do not need them to cable.

## Where it runs

Panel page: Hardware Connection Center (tabs Devices, Ports, Cables, Diagram, Labels, Operator handoffs). Cabling is physical. Reading link state is on the MikroTik (RouterOS Terminal, not the VPS).

## Typical wiring

```text
 Operator ONT / CPE --C01 (access, one VLAN per operator)--> [ CRS326 switch ] --C02 (trunk)--> [ CCR2004 router ] --C03 (uplink)--> Internet
                                                                                                        |
                                                                          WireGuard tunnel "wg-betazen" (router end) to "wg-bzoffice" (VPS end)
                                                                                                        v
                                                                                                    this VPS
```

The cable codes C01, C02 and so on are examples. The panel assigns real codes when you record a cable. The VLAN number per operator is your choice for an untagged handoff, and the operator's number for a tagged handoff. The panel never fills either in.

## Steps

1. **Add the devices** (Devices tab, "Add a device"). Choose the model, give it a label (letters, digits, space, dot, dash, underscore, up to 40 characters), choose the operating system (RouterOS or SwOS, or "I do not know yet") and, for RouterOS, the version (7.12 or newer is needed for generated files). The bridge name defaults to `bridge`. Add the CRS326, the CCR2004 and the operator ONT.
2. **Confirm the real port names** (Ports tab). The catalogue names are factory names and are shown as "to be confirmed". On each MikroTik, in **Terminal** (runs on the MikroTik):

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /interface/print terse
   ```

   Paste the output under "Confirm real port names: paste the interface list from the device", press **Read ports**, then **Use these port names** and **Save ports**. The paste is parsed and not stored.
3. **Record the management VLAN and address of the switch** (Ports tab, block "Management VLAN and address of the device", shown for switches; the generated router files do not use a management address): VLAN, the port you manage from, address with prefix, optional gateway. The panel checks the format. Without them the generated switch files carry no management address, the MikroTik Manager shows a warning, and stage 2 (VLAN filtering) can cut you off.
   Then **set the role of each port** (Ports tab). Roles are `carrier_access`, `carrier_tagged`, `trunk`, `uplink_internet`, `mgmt`, `lan` and `unused`. The switch and router runbooks explain what each role does in the generated files: [CRS326 ports and VLANs](mikrotik-crs326-ports-vlans.md) and [CCR2004 routing and VPN](mikrotik-ccr2004-routing-vpn.md). Access ports need a VLAN number; only trunk ports carry a list of tagged VLANs.
4. **Record each cable** (Cables tab, "Record a cable"). Choose device and port at both ends, the cable type (cat6, cat5e, cat6a, fiber_sm, fiber_mm, dac, sfp_rj45, other), optionally the speed and a colour. Each port can have one cable; a port that already has one is refused. The panel assigns the code.
5. **Print the labels** (Labels tab, **Print**, or "Save as HTML file"). Cut them out and stick one on each end of each cable before you plug anything in.
6. **Look at the diagram** (Diagram tab). Check it against your plan. "Save as SVG file" puts a copy in the Downloads Center.
7. **Add one operator handoff per operator** (Operator handoffs tab). Choose the operator and how it connects (table below), give it a name you will recognise, and, for an untagged handoff, your own local VLAN (2 to 4094). Use "Open wizard", step 1 "Where it connects", to choose the switch and port, the router and port, and the local VLAN. Entering the operator's values is covered in the carrier runbooks, for example [Reliance Jio trunk](carrier-jio.md).
8. **Plug in, in this order** (physical, you):
   1. Power the CRS326 and the CCR2004. Keep a console cable or a laptop on the management port ready.
   2. Plug the trunk cable between the CRS326 and the CCR2004.
   3. Plug the operator ONT or operator cable into its access port on the CRS326 (or the port you recorded).
   4. Plug the router uplink to the internet last.
9. **Check the links** (manual, on each MikroTik, Terminal):

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /interface/print
   ```

   A port with a cable shows the flag `R` (running). No `R` means no link at the other end. The panel cannot see this.

## How the operator connects

| Handoff type in the panel | What it means | Panel needs |
|---|---|---|
| Ethernet, untagged | One cable from the operator device into a switch port that is an access port in a VLAN of your choice | switch and port, router and port, local VLAN |
| Ethernet, VLAN tagged | The operator tags its traffic with a VLAN number it tells you | switch and port, router and port, the operator's VLAN tag (entered as a carrier value) |
| Operator-managed router (CPE) | The operator router stays in place and you connect behind it | router and port, local VLAN (no switch port) |
| Direct into our router | The operator cable goes straight into a CCR2004 port | router and port, local VLAN (no switch port) |
| Carrier cloud SIP | The operator terminates SIP in its cloud: no cable | nothing physical; use the SIP and Meta pages |

Ask the operator which of these applies, which ONT or CPE port carries your service, and whether the handoff is tagged. Do not guess and do not reset or reconfigure an operator ONT yourself.

Limit to know about: for "Operator-managed router" and "Direct into our router" the generated CCR2004 file still creates a VLAN interface (`/interface/vlan add ... vlan-id=<your local VLAN> interface=<router port>`). That only receives frames that are tagged with that VLAN. A plain untagged cable straight into the router does not match it. For a plain cable use the switch path (access port) instead, or read the generated lines and adjust by hand. This has not been verified on real hardware.

## Expected result

Every cable in the Cables tab has a code and a label on both ends. The diagram matches the real wiring. `/interface/print` shows `R` on each used port. Each operator handoff shows where it connects.

## Validation

Diagram tab against what is on the rack. Link flags on the MikroTik. After the files are imported, MikroTik Manager verification and VPN Manager "Diagnose" (see the switch and router runbooks).

## Common errors

| Symptom or message | Meaning and what to do |
|---|---|
| No link light | Wrong cable, wrong SFP, or port disabled. Try another port or cable and check the speed recorded on the cable. |
| Link but no traffic | The VLAN on the switch port differs from the operator's tag, or the operator has not enabled the service. Compare the Ports tab with the handoff sheet. |
| "port is in use" when recording a cable | That port already has a cable record. Remove the old record first. |
| A device cannot be deleted | It has a cable or an operator handoff. Remove those first. |
| "VLAN ... is already used by ... on the same switch" | Two handoffs on one switch share a VLAN. Choose another local VLAN. |
| Handoff stays "awaiting external action" | Operator values are missing. The list names them. Ask the operator; do not guess. |
| Status "blocked overlap" | The operator network overlaps one of your ranges or another operator. Ask the operator for another range or a mapping. The panel does not isolate overlapping networks. |

## Where you could lock yourself out

Cabling alone cannot lock you out of the VPS. The risk is on the MikroTik: moving the cable you manage a device through, or enabling VLAN filtering on the switch. Keep a console cable or a second port, and follow the Safe Mode steps in the switch runbook. How to get back in is in [CRS326 ports and VLANs](mikrotik-crs326-ports-vlans.md), section "Where you could lock yourself out".

## Rollback

Cable and device records can be removed in the panel ("Only the record is removed. Unplugging the real cable is a physical step."). An active handoff must be deactivated first. Undoing device configuration is the rollback file of the switch or router runbook.

## Evidence to export

The wiring diagram (SVG), the label sheet (HTML) and the handoff sheet, all from the Downloads Center. The handoff sheet lists what is still missing.

## See also

[HARDWARE_SETUP.md](../HARDWARE_SETUP.md), [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md), [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md), [CRS326 ports and VLANs](mikrotik-crs326-ports-vlans.md), [CCR2004 routing and VPN](mikrotik-ccr2004-routing-vpn.md), [Reliance Jio](carrier-jio.md), [Bharti Airtel](carrier-airtel.md), [Vodafone Idea](carrier-vi.md), [BSNL](carrier-bsnl.md).
