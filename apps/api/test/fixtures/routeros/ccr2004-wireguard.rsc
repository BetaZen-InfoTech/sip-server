# BetaZen SIP Controller - generated RouterOS script (not applied automatically)
# Profile: ccr2004-wireguard   Generator: v1   Revision: 1   Content id: 88af4eda9941
# For: CCR2004 (ccr2004-16g-2s+)
# Office WireGuard tunnel to the BetaZen server
# Requires: RouterOS >= 7.12 (version 7). Not for RouterOS 6 or SwOS.
#
# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.
# Before you import, take your own backup in that terminal (use your own password where asked):
#   /export file=pre-betazen
#   /system backup save name=pre-betazen
# Upload this file (WinBox > Files > Upload), then import it:
#   /import file-name=ccr2004-wireguard-CCR2004.rsc verbose=yes
# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.
# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.

# ---- Tunnel interface
:if ([:len [/interface/wireguard/find name="wg-betazen"]] = 0) do={ /interface/wireguard/add name=wg-betazen listen-port=13231 mtu=1420 comment="betazen:ccr2004-wireguard:wg" } else={ /interface/wireguard/set [/interface/wireguard/find name="wg-betazen"] listen-port=13231 }
:if ([:len [/ip/address/find interface="wg-betazen" address="10.240.20.2/30"]] = 0) do={ /ip/address/add interface=wg-betazen address=10.240.20.2/30 comment="betazen:ccr2004-wireguard:wg-addr" }

# ---- Peer: the BetaZen server (office interface)
:if ([:len [/interface/wireguard/peers/find interface="wg-betazen" public-key="Rcky6Jm0YclyHyhPCqzyXtnZb+GodJX57sBkWcihv1o="]] = 0) do={ /interface/wireguard/peers/add interface=wg-betazen public-key=Rcky6Jm0YclyHyhPCqzyXtnZb+GodJX57sBkWcihv1o= endpoint-address=203.0.113.10 endpoint-port=51821 allowed-address=10.240.20.1/32 persistent-keepalive=25s comment="betazen:ccr2004-wireguard:peer" } else={ /interface/wireguard/peers/set [/interface/wireguard/peers/find interface="wg-betazen" public-key="Rcky6Jm0YclyHyhPCqzyXtnZb+GodJX57sBkWcihv1o="] endpoint-address=203.0.113.10 endpoint-port=51821 allowed-address=10.240.20.1/32 persistent-keepalive=25s }

# ---- Next
:put "Run /interface/wireguard/print and copy the public key of wg-betazen into the BetaZen panel (VPN Manager, office router peer)."
