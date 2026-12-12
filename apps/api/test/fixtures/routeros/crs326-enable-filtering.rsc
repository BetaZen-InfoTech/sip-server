# BetaZen SIP Controller - generated RouterOS script (not applied automatically)
# Profile: crs326-enable-filtering   Generator: v1   Revision: 1   Content id: 3316b2585059
# For: CRS326 (crs326-24g-2s+rm)
# Stage 2 of 2: enable VLAN filtering. This can cut your own connection.
# Requires: RouterOS >= 7.12 (version 7). Not for RouterOS 6 or SwOS.
#
# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.
# Before you import, take your own backup in that terminal (use your own password where asked):
#   /export file=pre-betazen
#   /system backup save name=pre-betazen
# Upload this file (WinBox > Files > Upload), then import it:
#   /import file-name=crs326-enable-filtering-CRS326.rsc verbose=yes
# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.
# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.
# Run in Safe Mode (Ctrl+X) from a port in the management VLAN, or from the local console.
# If the router stops answering, Safe Mode reverts the change when the session drops.

# ---- Enable VLAN filtering
# Run this in Safe Mode. Confirm that you can still reach the router, then leave Safe Mode with Ctrl+X again.
/interface/bridge/set [/interface/bridge/find name="bridge"] vlan-filtering=yes
