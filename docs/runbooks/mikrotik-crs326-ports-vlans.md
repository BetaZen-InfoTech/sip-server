# MikroTik CRS326 switch: ports and VLANs

Status: IMPLEMENTED (documentation written from the generator code). Not VERIFIED: it has not been imported on a real CRS326 or a RouterOS CHR. The live checks are in [TESTING.md](../TESTING.md).

## Purpose

Put each operator in its own VLAN on the CRS326, carry those VLANs to the CCR2004 over one trunk cable, and turn VLAN filtering on safely. The panel generates the RouterOS files. You import them yourself. The panel never writes to a router remotely.

## Who does what

| Work | Who |
|---|---|
| Recording the switch, ports, roles, handoffs; generating the files; comparing them with the previous version | Automatic (panel) |
| Cabling | Physical (you), see [hardware cabling](hardware-cabling-and-ont.md) |
| The operator's VLAN tag and handoff values | Operator side |
| Uploading and importing the files, Safe Mode, backups, checking the result with Terminal | Manual on the device (you) |
| SwOS switches | Manual only: the panel writes instructions, nothing is applied |

## Prerequisites

- The CRS326 runs **RouterOS 7.12 or newer** (check below). On SwOS the panel generates written steps only ("SwOS: manual only"); to get generated files change the switch to RouterOS yourself.
- The switch, its ports and the operator handoff are recorded in the Hardware Connection Center ([hardware cabling](hardware-cabling-and-ont.md)). Port names are confirmed with `/interface/print terse`.
- You decided one VLAN number (2 to 4094) per untagged operator. For a tagged operator the number is the operator's.
- A way to reach the switch that does not depend on it: a console cable or a laptop on a port you can still reach. A fresh backup (step 7).
- Management is the delicate part. Record the switch's own **management VLAN, port, address and gateway** (step 2) before you generate anything. Read "Where you could lock yourself out" before step 10.

## Where it runs

Panel: Hardware Connection Center (Devices, Ports, Operator handoffs) and MikroTik Manager. Switch: **RouterOS Terminal or WinBox** (not the VPS).

## Steps

### In the panel (automatic)

1. **Devices tab > Add a device.** Model CRS326, a label, operating system `routeros`, the RouterOS version (for example the output of `/system/resource/print` on the switch, then enter the `version` value), and the **bridge name**. The bridge name must be the real one on the switch. Check it on the switch:

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /system/resource/print
   /interface/bridge/print
   ```

2. **Ports tab, first block "Management VLAN and address of the device".** Enter the management VLAN (1 to 4094, not used by any operator), the port you plug your laptop into, the switch address with prefix (for example `192.168.10.2/24`) and optionally the gateway, then press **Save management settings**. The same four fields are on the Add a device form. The panel checks the VLAN range and the address format. With all four empty the files give the switch no management address and the MikroTik Manager shows a warning on the switch. Set the role of the chosen port to `mgmt` below, otherwise the management VLAN is not put on it.

   Then, in the Ports block: paste `/interface/print terse` ("Confirm real port names"), press **Read ports**, **Use these port names**. Then set each port's role and VLAN mode and press **Save ports**:

   | Role | What the file does with the port |
   |---|---|
   | `carrier_access` | Untagged member of the VLAN of its handoff (the handoff's local VLAN, else the PVID you typed). PVID is set, only untagged frames are accepted. Needs a VLAN, otherwise generation stops with "has no VLAN: set the local VLAN of its handoff". |
   | `carrier_tagged` | Tagged member of the operator's VLAN tag (from the handoff's carrier value, else the tagged list). Only tagged frames are accepted. Needs a tag. |
   | `trunk` | Tagged member of every carrier VLAN, of the management VLAN (if one is recorded) and of the VLANs you list. Only tagged frames are accepted. This is the cable to the CCR2004. |
   | `mgmt` | Untagged member of the management VLAN (the device's recorded one, else the PVID of the port; needs a value). The port you plan to manage the switch from. It cannot also carry an operator handoff. |
   | `lan` | Only if its mode is `access` with a PVID: untagged member of that VLAN. |
   | `uplink_internet`, `unused` | Left out (unless set to `access` with a PVID). |

   The page refuses an access port without a VLAN number, and tagged VLANs on a port that is not a trunk.
3. **Operator handoffs tab > Add operator handoff**, then "Open wizard" > **1. Where it connects**: choose the Switch (CRS326), the Switch port, the Router and Router port, and the local VLAN. Two handoffs with the same VLAN on one switch are refused ("VLAN ... is already used by ..."), and so is a port that is not in the port list.
4. **MikroTik Manager.** Press **Open** on the switch. The default selection is only **Switch VLANs (stage 1)**. Press **Generate files**. Read "Changes since the previous file". Press **Download**. The file is named `crs326-vlans-<label in lower case, spaces and symbols as dashes>.rsc`, for example `crs326-vlans-crs326-a.rsc`. Stage 2 (**Enable VLAN filtering**) is not ticked by default: leave it for step 10.

### On the switch (manual)

5. **Be at the switch** (console, or a port you can reach). Open WinBox and press **Safe Mode**. While Safe Mode is on, a dropped connection makes the router undo the changes.
6. **Check the starting state.** Write it down; it is what you go back to:

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /interface/bridge/port/print
   /interface/bridge/vlan/print
   /ip/address/print
   ```

7. **Back up** (you type this in Terminal):

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /export file=pre-betazen
   /system backup save name=pre-betazen
   ```

8. **Upload and import.** WinBox > Files > drag the `.rsc` in. Import with the **exact file name you uploaded**. The `/import` line in the comment lines at the top of the file and the "How to import" box of the panel show the same name as the download:

   ```routeros
   # Runs on the MikroTik: RouterOS Terminal
   /import file-name=<the file name shown in Files> verbose=yes
   ```

   Read the output. A line that fails names the cause (usually a port name that differs). Importing twice is safe: every object is looked up first. Press Safe Mode again to keep the changes. Stage 1 does **not** turn filtering on, so nothing is cut yet. Re-run the three print commands of step 6 and compare: each used port has its PVID and frame type, and `/interface/bridge/vlan/print` shows each VLAN with the right tagged and untagged ports.
9. **Plug the cables** if you have not (see the hardware runbook), then check link flags with `/interface/print`.
10. **Stage 2: turn VLAN filtering on.** In MikroTik Manager tick **Enable VLAN filtering (stage 2)** and generate. If the switch has no management VLAN recorded, the panel shows a warning and asks you to confirm that you understand the lock-out risk before it generates; the response also carries the same warning. Better: record the management VLAN first (step 2), generate stage 1 again, import it, and only then do stage 2. Then, **from a port that stays reachable** (the `mgmt` port, or the console), press **Safe Mode**, upload and import the stage 2 file. It contains one command: `vlan-filtering=yes` on your bridge. Test that you can still reach the switch and that the operator link comes up. Leave Safe Mode (press it again) only when everything works.
11. **Tell the panel.** In MikroTik Manager press **I imported it** (or **It failed**) next to the file. This is only your report, shown as "owner reported", never as verified.

## Expected result

`/interface/bridge/port/print` shows the PVID and accepted frame types from the table above for each used port. `/interface/bridge/vlan/print` shows each carrier VLAN tagged on the trunk and untagged on its access port. After stage 2 the bridge shows `vlan-filtering=yes` and the operator ONT still reaches the CCR2004.

## Validation

In MikroTik Manager, "Verify from the device state": run a command on the switch, paste the output, press **Verify**. The panel compares with what it generated. A file counts as verified only when the device output matches. The box offers, for a switch, the command to run for each kind: `/interface/bridge/vlan/print terse`, `/interface/bridge/port/print terse`, `/interface/bridge/print terse` (needed for the stage 2 check of `vlan-filtering=yes`), `/ip/address/print terse` (the management address) and `/system/resource/print`. The page sends the matching short type (`bridge_vlans`, `bridge_ports`, `bridges`, `addresses`, `resource`) and a test keeps the page and the server lists equal. A router-side read-only check over RouterOS API-SSL exists but stays BLOCKED until you enter dedicated read-only credentials; see [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md).

## Common errors

| Error | Meaning and what to do |
|---|---|
| "This device is not compatible" or "RouterOS ... is older than 7.12" | Upgrade RouterOS first, then enter the version. Generation refuses RouterOS 6 and SwOS. |
| "SwOS cannot be scripted. Manual steps were generated instead" | The panel wrote written steps into the Downloads Center. You enter them in the SwOS web page by hand. |
| "handoff ... uses port ..., which is not in the port list" | Fix the port name on the Ports tab (paste the interface list), then generate again. |
| "port ... (carrier access) has no VLAN" | Set the local VLAN of the handoff in step 1 of the wizard. |
| "port ... (carrier tagged) has no VLAN tag" | Enter the VLAN tag the operator gave you as a carrier value. |
| "port ... is the management port ... it cannot also carry a carrier handoff" | Use another port for the handoff. |
| Import stops on a line | A port name differs from the Ports tab. Paste the interface list, save, regenerate and import again. Objects already imported are skipped. |
| Verification says "differs" | Someone changed the switch, or the file was imported in part. Import again and compare again. |

## Where you could lock yourself out

- **Stage 2 is the dangerous step.** With filtering on, only frames of VLANs in the table are forwarded. The generated files create an address for the switch on a VLAN interface only when a management VLAN is recorded for the device (step 2). Without it the factory address of the switch (usually on the bridge itself) may stop answering after stage 2; how RouterOS treats the bridge's own traffic in that case is not confirmed on a real device. The panel therefore warns, and asks for confirmation, before it generates stage 2 for a switch with no management VLAN.
- What to do before stage 2: have the console cable connected, and Safe Mode on. If you lose the session, Safe Mode undoes everything done since you pressed it. If you left Safe Mode and lost access, use the console, run `/interface/bridge/set <your bridge name> vlan-filtering=no`, or press the reset button as the MikroTik manual describes and restore the backup.
- If you manage the switch through a port and that port is turned into an access port of another VLAN, you lose it. Do not assign the port you are connected through to a carrier role.
- Never run stage 2 from a port that is itself an operator port.

## Rollback

Generate **Rollback file** in MikroTik Manager and import it the same way, in Safe Mode, after reading the list. For a switch it first sets `vlan-filtering=no`, then removes only the objects whose comment starts with `betazen:` (management address, VLAN interface, bridge VLAN entries, bridge ports). It never resets the device and never deletes the bridge.

What it cannot undo: on a factory-configured CRS326 the ports are already bridge members, so stage 1 changes them in place (PVID and frame type) instead of adding new ones, and those changed settings are not tagged and are not restored. To get them back, use the backup you took in step 7. Standard RouterOS commands, not generated by the panel:

```routeros
# Runs on the MikroTik: RouterOS Terminal (restores the whole configuration and reboots)
/system backup load name=pre-betazen
```

## Evidence to export

The generated files (Downloads Center, with their SHA-256), the `/export file=pre-betazen` backup you kept, the printed output of step 8, and the MikroTik Manager profile state. The panel never includes keys.

## See also

[hardware cabling and ONT](hardware-cabling-and-ont.md), [CCR2004 routing and VPN](mikrotik-ccr2004-routing-vpn.md), [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md), [HARDWARE_SETUP.md](../HARDWARE_SETUP.md), [TROUBLESHOOTING.md](../TROUBLESHOOTING.md).
