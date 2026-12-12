# BetaZen SIP Controller - generated RouterOS script (not applied automatically)
# Profile: ccr2004-base   Generator: v1   Revision: 1   Content id: 9cfea283619a
# For: CCR2004 (ccr2004-16g-2s+)
# VLAN interfaces, carrier routes and NAT to the VPS tunnel address
# Requires: RouterOS >= 7.12 (version 7). Not for RouterOS 6 or SwOS.
#
# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.
# Before you import, take your own backup in that terminal (use your own password where asked):
#   /export file=pre-betazen
#   /system backup save name=pre-betazen
# Upload this file (WinBox > Files > Upload), then import it:
#   /import file-name=ccr2004-base-CCR2004.rsc verbose=yes
# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.
# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.
# No default route is touched. No SIP ALG is configured: disable it in /ip/firewall/service-port if enabled.

# ---- Handoff JIO-1 (jio), VLAN 101
:if ([:len [/interface/vlan/find name="vlan101-jio"]] = 0) do={ /interface/vlan/add name=vlan101-jio vlan-id=101 interface=sfp-sfpplus1 comment="betazen:ccr2004-base:vlan-jio" } else={ /interface/vlan/set [/interface/vlan/find name="vlan101-jio"] vlan-id=101 interface=sfp-sfpplus1 }
:if ([:len [/ip/address/find interface="vlan101-jio" address="198.51.100.2/30"]] = 0) do={ /ip/address/add interface=vlan101-jio address=198.51.100.2/30 comment="betazen:ccr2004-base:addr-jio" }
:if ([:len [/ip/firewall/address-list/find list="bz-jio-sig" address="203.0.113.0/28"]] = 0) do={ /ip/firewall/address-list/add list=bz-jio-sig address=203.0.113.0/28 comment="betazen:ccr2004-base:sig-jio-0" }
:if ([:len [/ip/firewall/address-list/find list="bz-jio-media" address="203.0.113.64/26"]] = 0) do={ /ip/firewall/address-list/add list=bz-jio-media address=203.0.113.64/26 comment="betazen:ccr2004-base:media-jio-0" }
:if ([:len [/ip/route/find dst-address="203.0.113.0/28" gateway="198.51.100.1"]] = 0) do={ /ip/route/add dst-address=203.0.113.0/28 gateway=198.51.100.1 comment="betazen:ccr2004-base:route-jio-0" }
:if ([:len [/ip/route/find dst-address="203.0.113.64/26" gateway="198.51.100.1"]] = 0) do={ /ip/route/add dst-address=203.0.113.64/26 gateway=198.51.100.1 comment="betazen:ccr2004-base:route-jio-1" }
:if ([:len [/ip/firewall/nat/find chain="srcnat" src-address="10.240.20.1" out-interface="vlan101-jio" action="src-nat"]] = 0) do={ /ip/firewall/nat/add chain=srcnat src-address=10.240.20.1 out-interface=vlan101-jio action=src-nat to-addresses=198.51.100.2 place-before=0 comment="betazen:ccr2004-base:snat-jio" } else={ /ip/firewall/nat/set [/ip/firewall/nat/find chain="srcnat" src-address="10.240.20.1" out-interface="vlan101-jio" action="src-nat"] to-addresses=198.51.100.2 }
:if ([:len [/ip/firewall/nat/find chain="dstnat" protocol="udp" dst-port="5060" in-interface="vlan101-jio" src-address-list="bz-jio-sig"]] = 0) do={ /ip/firewall/nat/add chain=dstnat protocol=udp dst-port=5060 in-interface=vlan101-jio src-address-list=bz-jio-sig dst-address=198.51.100.2 action=dst-nat to-addresses=10.240.20.1 to-ports=5071 place-before=0 comment="betazen:ccr2004-base:dnat-sip-jio" } else={ /ip/firewall/nat/set [/ip/firewall/nat/find chain="dstnat" protocol="udp" dst-port="5060" in-interface="vlan101-jio" src-address-list="bz-jio-sig"] to-addresses=10.240.20.1 to-ports=5071 }
:if ([:len [/ip/firewall/nat/find chain="dstnat" protocol="udp" dst-port="10000-20000" in-interface="vlan101-jio" src-address-list="bz-jio-media"]] = 0) do={ /ip/firewall/nat/add chain=dstnat protocol=udp dst-port=10000-20000 in-interface=vlan101-jio src-address-list=bz-jio-media dst-address=198.51.100.2 action=dst-nat to-addresses=10.240.20.1 place-before=0 comment="betazen:ccr2004-base:dnat-rtp-jio" } else={ /ip/firewall/nat/set [/ip/firewall/nat/find chain="dstnat" protocol="udp" dst-port="10000-20000" in-interface="vlan101-jio" src-address-list="bz-jio-media"] to-addresses=10.240.20.1 }
