# BetaZen SIP Controller - generated RouterOS script (not applied automatically)
# Profile: ccr2004-firewall   Generator: v1   Revision: 1   Content id: d9aabe73328c
# For: CCR2004 (ccr2004-16g-2s+)
# Router firewall for the carrier VLANs and the office tunnel
# Requires: RouterOS >= 7.12 (version 7). Not for RouterOS 6 or SwOS.
#
# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.
# Before you import, take your own backup in that terminal (use your own password where asked):
#   /export file=pre-betazen
#   /system backup save name=pre-betazen
# Upload this file (WinBox > Files > Upload), then import it:
#   /import file-name=ccr2004-firewall-CCR2004.rsc verbose=yes
# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.
# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.
# Rules are inserted at the top of the chains, in the order shown by /ip/firewall/filter/print.

# ---- Interface and address lists
:if ([:len [/interface/list/find name="bz-carrier-vlans"]] = 0) do={ /interface/list/add name=bz-carrier-vlans comment="betazen:ccr2004-firewall:list" }
:if ([:len [/interface/list/member/find list="bz-carrier-vlans" interface="vlan101-jio"]] = 0) do={ /interface/list/member/add list=bz-carrier-vlans interface=vlan101-jio comment="betazen:ccr2004-firewall:member-vlan101-jio" }

# ---- Filter rules (reverse insertion keeps the order listed here)
:if ([:len [/ip/firewall/filter/find chain="forward" in-interface-list="bz-carrier-vlans" action="drop"]] = 0) do={ /ip/firewall/filter/add chain=forward in-interface-list=bz-carrier-vlans action=drop place-before=0 comment="betazen:ccr2004-firewall:fwd-drop-carrier-other" }
:if ([:len [/ip/firewall/filter/find chain="forward" in-interface-list="bz-carrier-vlans" out-interface-list="bz-carrier-vlans" action="drop"]] = 0) do={ /ip/firewall/filter/add chain=forward in-interface-list=bz-carrier-vlans out-interface-list=bz-carrier-vlans action=drop place-before=0 comment="betazen:ccr2004-firewall:fwd-drop-carrier-carrier" }
:if ([:len [/ip/firewall/filter/find chain="forward" in-interface-list="bz-carrier-vlans" connection-state="established,related" action="accept"]] = 0) do={ /ip/firewall/filter/add chain=forward in-interface-list=bz-carrier-vlans connection-state=established,related action=accept place-before=0 comment="betazen:ccr2004-firewall:fwd-carrier-established" }
:if ([:len [/ip/firewall/filter/find chain="forward" in-interface-list="bz-carrier-vlans" out-interface="wg-betazen" connection-nat-state="dstnat" action="accept"]] = 0) do={ /ip/firewall/filter/add chain=forward in-interface-list=bz-carrier-vlans out-interface=wg-betazen connection-nat-state=dstnat action=accept place-before=0 comment="betazen:ccr2004-firewall:fwd-carrier-dnat" }
:if ([:len [/ip/firewall/filter/find chain="forward" in-interface="wg-betazen" out-interface-list="bz-carrier-vlans" action="accept"]] = 0) do={ /ip/firewall/filter/add chain=forward in-interface=wg-betazen out-interface-list=bz-carrier-vlans action=accept place-before=0 comment="betazen:ccr2004-firewall:fwd-wg-to-carrier" }
:if ([:len [/ip/firewall/filter/find chain="input" in-interface-list="bz-carrier-vlans" action="drop"]] = 0) do={ /ip/firewall/filter/add chain=input in-interface-list=bz-carrier-vlans action=drop place-before=0 comment="betazen:ccr2004-firewall:in-drop-carrier" }
:if ([:len [/ip/firewall/filter/find chain="input" protocol="udp" dst-port="13231" action="accept"]] = 0) do={ /ip/firewall/filter/add chain=input protocol=udp dst-port=13231 action=accept place-before=0 comment="betazen:ccr2004-firewall:in-wg-from-vps" }
:if ([:len [/ip/firewall/filter/find chain="input" connection-state="established,related,untracked" action="accept"]] = 0) do={ /ip/firewall/filter/add chain=input connection-state=established,related,untracked action=accept place-before=0 comment="betazen:ccr2004-firewall:in-established" }
