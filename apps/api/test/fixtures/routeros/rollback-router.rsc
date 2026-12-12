# BetaZen SIP Controller - generated RouterOS script (not applied automatically)
# Profile: rollback   Generator: v1   Revision: 1   Content id: 9d63ea2db87b
# For: CCR2004 (ccr2004-16g-2s+)
# Remove what the BetaZen scripts created on this router
# Requires: RouterOS >= 7.12 (version 7). Not for RouterOS 6 or SwOS.
#
# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.
# Before you import, take your own backup in that terminal (use your own password where asked):
#   /export file=pre-betazen
#   /system backup save name=pre-betazen
# Upload this file (WinBox > Files > Upload), then import it:
#   /import file-name=rollback-CCR2004.rsc verbose=yes
# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.
# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.
# Removes only objects with a comment starting betazen: . Never resets the configuration.
# To undo changes to objects that existed before, restore the backup you took before the import.

# ---- Router
:do { /ip/firewall/filter/remove [/ip/firewall/filter/find comment~"^betazen:"] } on-error={}
:do { /ip/firewall/nat/remove [/ip/firewall/nat/find comment~"^betazen:"] } on-error={}
:do { /ip/route/remove [/ip/route/find comment~"^betazen:"] } on-error={}
:do { /ip/firewall/address-list/remove [/ip/firewall/address-list/find comment~"^betazen:"] } on-error={}
:do { /interface/list/member/remove [/interface/list/member/find comment~"^betazen:"] } on-error={}
:do { /interface/list/remove [/interface/list/find comment~"^betazen:"] } on-error={}
:do { /ip/address/remove [/ip/address/find comment~"^betazen:"] } on-error={}
:do { /interface/wireguard/peers/remove [/interface/wireguard/peers/find comment~"^betazen:"] } on-error={}
:do { /interface/vlan/remove [/interface/vlan/find comment~"^betazen:"] } on-error={}
# The wg-betazen interface is kept (its private key stays on the router).
