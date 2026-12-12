# BetaZen SIP Controller - generated RouterOS script (not applied automatically)
# Profile: crs326-vlans   Generator: v1   Revision: 1   Content id: b5cba334be06
# For: CRS326 (crs326-24g-2s+rm)
# Stage 1 of 2: bridge ports and VLAN table. VLAN filtering stays OFF in this file.
# Requires: RouterOS >= 7.12 (version 7). Not for RouterOS 6 or SwOS.
#
# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.
# Before you import, take your own backup in that terminal (use your own password where asked):
#   /export file=pre-betazen
#   /system backup save name=pre-betazen
# Upload this file (WinBox > Files > Upload), then import it:
#   /import file-name=crs326-vlans-CRS326.rsc verbose=yes
# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.
# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.
# Carrier VLANs and the management VLAN are added to every trunk port automatically.
# Port names are the factory names: check them with /interface/print before you import.

# ---- Bridge (created only if missing, VLAN filtering is enabled in stage 2)
:if ([:len [/interface/bridge/find name="bridge"]] = 0) do={ /interface/bridge/add name=bridge vlan-filtering=no comment="betazen:crs326-vlans:bridge" }

# ---- Bridge ports: PVID and accepted frame types per role
:if ([:len [/interface/bridge/port/find bridge="bridge" interface="ether1"]] = 0) do={ /interface/bridge/port/add bridge=bridge interface=ether1 pvid=101 frame-types=admit-only-untagged-and-priority-tagged comment="betazen:crs326-vlans:port-ether1" } else={ /interface/bridge/port/set [/interface/bridge/port/find bridge="bridge" interface="ether1"] pvid=101 frame-types=admit-only-untagged-and-priority-tagged }
:if ([:len [/interface/bridge/port/find bridge="bridge" interface="ether2"]] = 0) do={ /interface/bridge/port/add bridge=bridge interface=ether2 pvid=10 frame-types=admit-only-untagged-and-priority-tagged comment="betazen:crs326-vlans:port-ether2" } else={ /interface/bridge/port/set [/interface/bridge/port/find bridge="bridge" interface="ether2"] pvid=10 frame-types=admit-only-untagged-and-priority-tagged }
:if ([:len [/interface/bridge/port/find bridge="bridge" interface="ether3"]] = 0) do={ /interface/bridge/port/add bridge=bridge interface=ether3 pvid=1 frame-types=admit-only-vlan-tagged comment="betazen:crs326-vlans:port-ether3" } else={ /interface/bridge/port/set [/interface/bridge/port/find bridge="bridge" interface="ether3"] pvid=1 frame-types=admit-only-vlan-tagged }
:if ([:len [/interface/bridge/port/find bridge="bridge" interface="sfp-sfpplus1"]] = 0) do={ /interface/bridge/port/add bridge=bridge interface=sfp-sfpplus1 pvid=1 frame-types=admit-only-vlan-tagged comment="betazen:crs326-vlans:port-sfp-sfpplus1" } else={ /interface/bridge/port/set [/interface/bridge/port/find bridge="bridge" interface="sfp-sfpplus1"] pvid=1 frame-types=admit-only-vlan-tagged }

# ---- Bridge VLAN table
:if ([:len [/interface/bridge/vlan/find bridge="bridge" vlan-ids=10]] = 0) do={ /interface/bridge/vlan/add bridge=bridge vlan-ids=10 tagged=bridge,sfp-sfpplus1 untagged=ether2 comment="betazen:crs326-vlans:vlan-10" } else={ /interface/bridge/vlan/set [/interface/bridge/vlan/find bridge="bridge" vlan-ids=10] tagged=bridge,sfp-sfpplus1 untagged=ether2 }
:if ([:len [/interface/bridge/vlan/find bridge="bridge" vlan-ids=30]] = 0) do={ /interface/bridge/vlan/add bridge=bridge vlan-ids=30 tagged=sfp-sfpplus1 comment="betazen:crs326-vlans:vlan-30" } else={ /interface/bridge/vlan/set [/interface/bridge/vlan/find bridge="bridge" vlan-ids=30] tagged=sfp-sfpplus1 untagged="" }
:if ([:len [/interface/bridge/vlan/find bridge="bridge" vlan-ids=101]] = 0) do={ /interface/bridge/vlan/add bridge=bridge vlan-ids=101 tagged=sfp-sfpplus1 untagged=ether1 comment="betazen:crs326-vlans:vlan-101" } else={ /interface/bridge/vlan/set [/interface/bridge/vlan/find bridge="bridge" vlan-ids=101] tagged=sfp-sfpplus1 untagged=ether1 }
:if ([:len [/interface/bridge/vlan/find bridge="bridge" vlan-ids=200]] = 0) do={ /interface/bridge/vlan/add bridge=bridge vlan-ids=200 tagged=ether3,sfp-sfpplus1 comment="betazen:crs326-vlans:vlan-200" } else={ /interface/bridge/vlan/set [/interface/bridge/vlan/find bridge="bridge" vlan-ids=200] tagged=ether3,sfp-sfpplus1 untagged="" }

# ---- Management VLAN interface and address of the switch (no default route is changed)
:if ([:len [/interface/vlan/find name="vlan10-mgmt"]] = 0) do={ /interface/vlan/add name=vlan10-mgmt vlan-id=10 interface=bridge comment="betazen:crs326-vlans:mgmt-vlan" } else={ /interface/vlan/set [/interface/vlan/find name="vlan10-mgmt"] vlan-id=10 interface=bridge }
:if ([:len [/ip/address/find interface="vlan10-mgmt" address="192.168.10.2/24"]] = 0) do={ /ip/address/add interface=vlan10-mgmt address=192.168.10.2/24 comment="betazen:crs326-vlans:mgmt-addr" }

# ---- Next
:put "Stage 1 imported. Check the ports with /interface/bridge/port/print, then run the stage 2 file in Safe Mode."
