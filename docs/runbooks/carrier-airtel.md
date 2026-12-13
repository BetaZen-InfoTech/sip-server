# Bharti Airtel SIP trunk: handoff, trunk and test call

Status: IMPLEMENTED (documentation written from the code). The panel contains no Airtel value: every IP, port, VLAN, codec, number range and limit comes from the handoff sheet that Airtel gives you. A live Airtel call is BLOCKED until you have that sheet, a provisioned trunk and a number; nothing in this runbook has been run against a real Airtel service.

## Purpose

Take the handoff values Airtel sends you, store them in the panel, create the trunk from them and place the first inbound and outbound test call.

## Prerequisites

- A SIP trunk (and at least one number) ordered from Airtel and provisioned by Airtel. This is operator-side work that the controller cannot do or check.
- The **handoff sheet** from Airtel. It must give, as a minimum, the values the form asks for: customer IP, prefix, gateway, SIP proxy (and registrar if registration is used), authentication type, signalling networks (CIDR), media networks (CIDR), codecs, DTMF method, channel limit, calls-per-second limit, number format, the VLAN tag if the link is tagged, and Airtel's answer on whether a VPN or tunnel to the office router is permitted.
- Your server's public IP given to Airtel for IP-authenticated trunks (the panel shows it on the Server page).
- For a wired handoff: the CRS326 and CCR2004 set up as in [HARDWARE_SETUP.md](../HARDWARE_SETUP.md) and [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md).
- An endpoint (a registered phone or softphone) on the SIP page to answer or place the test calls.

## Where it runs

Panel pages: Hardware Connection Center (tab Operator handoffs), Network & VPN, SIP (sections 3b, 4, 4b, 6). Every physical connection and every Airtel-side change is outside the panel and is marked below.

## Steps

1. **Ask Airtel for the handoff sheet and for written VPN permission** (provider side, you). The handoff page can generate a sheet of the questions to send to Airtel (button "Generate the sheet to send to the operator"). If Airtel forbids a VPN or tunnel, tell the panel so: a handoff with `forbidden` permission cannot be activated and a trunk created from it cannot be enabled.
2. **Add the handoff** (Hardware Connection Center, tab Operator handoffs, Add operator handoff). Operator: Airtel. Choose how Airtel connects (untagged Ethernet, tagged Ethernet, managed CPE, direct to the router, or carrier cloud SIP). Give it a name you will recognise.
3. **Enter the carrier values exactly as written on the sheet** (form "Carrier values"). Leave a field empty when the sheet does not give it. The panel never fills a carrier field in for you; the handoff status stays `awaiting_external` and lists the missing fields until they are supplied. Record the document name and the date you received it.
4. **Record where it connects** (form "Where it connects"): the CRS326 port, the CCR2004 port and, for untagged handoffs, your own local VLAN. The status moves to `ready` only when nothing is missing and no overlap or permission block remains (`blocked_overlap`, `blocked_permission`).
5. **Connect the cable** (physical, you; or Airtel's installer). Follow the wiring diagram tab and the generated labels. The panel cannot see the cable.
6. **Activate the handoff** (tab Operator handoffs, Activate, with step-up verification). Activating is not a staged change and has no timed rollback: it marks the handoff active, reserves its SIP transport port (5071 to 5079) and flags the office VPN as having a pending change. The staged part, with the timed rollback window and the confirmation, is the **Apply** of the office VPN (VPN Manager) that you do next; the SIP page then shows its own pending change.
7. **Apply the router files** (Downloads Center, MikroTik Manager): after the office VPN is applied (Network & VPN), download the RouterOS file generated for the handoff, import it on your own CCR2004 as the MikroTik guide says (MikroTik Terminal, not the VPS), and run the verification. The handoff is not shown as verified until at least one check observed by the router itself passes.
8. **Create the trunk from the handoff** (SIP page, section 3b "Create a trunk from a carrier handoff"). Choose the Airtel handoff and read the preview: it shows the host and port from the SIP proxy, the signalling networks, the codecs that are supported (an unsupported codec such as G.729 is named and dropped), DTMF, channel limit and calls per second. A missing SIP proxy, authentication type, signalling networks (IP trunks), codecs or channel limit is a refusal, not a default. If the sheet gave no port, the panel uses 5060 and says so; for TLS enter the port Airtel states.
9. **Create it** (confirm with step-up). The trunk is created **disabled**. Open it in section 3, add the registration username and password if Airtel uses registration (stored encrypted), check the number format against the sheet, then enable it (step-up). If the handoff is `forbidden` the enable is refused.
10. **Add the numbers** (section 4, or section 4b for many: paste or upload CSV, press Check, read the per-row result, then Import). Numbers must be E.164; a number without a leading + is taken as Indian. Route each number to your test endpoint.
11. **Apply the configuration** (section 6: Preview, then Apply with verification). The firewall opens SIP and RTP only for the signalling and media networks you entered. If Airtel requires TLS, the SIP TLS certificate host must be installed first (Domains & SSL), otherwise the build fails with a clear message.
12. **Tell Airtel your public IP** for IP-authenticated trunks and ask them to confirm the trunk is live (provider side, you).
13. **Test calls.** Place a call from your phone to an outside number (outbound) and from an outside phone to the number (inbound). Check two-way audio and DTMF.

## Expected result

The trunk shows online on Live status (registered, or reachable for an IP trunk), the inbound call rings the endpoint, the outbound call connects with audio both ways, and both calls appear in Calls with a CDR.

## Validation

- SIP page, Live status, and the trunk row.
- Diagnostics: the SIP tests and the Network checks of the handoff (Operator handoffs tab, the handoff checks).
- Setup Center step "first trunk and test call".

## Common errors

| Error | Meaning and what to do |
|---|---|
| Handoff stays awaiting_external | A field from the sheet is missing. The list names it; ask Airtel or enter it. Do not guess. |
| blocked_permission | Airtel has not approved, or has forbidden, the VPN or tunnel. Get written permission or choose a connection type without it. |
| blocked_overlap | The carrier subnet overlaps one of your own ranges. Pick another local range; do not change the carrier's. |
| Trunk from handoff refused: missing value | The preview names the value (for example SIP proxy or signalling networks). Add it to the handoff and try again. |
| Enable refused for a forbidden handoff | The handoff says VPN forbidden. Change the handoff only if Airtel changed its answer in writing. |
| Build fails: SIP TLS certificate host not installed | A TLS trunk needs the SIP host certificate. Install it in Domains & SSL first. |
| Registration fails (401, 403) | Wrong username or password, or Airtel has not allowed your public IP. Re-enter the password (leave it empty to keep it) and ask Airtel. |
| Inbound call never arrives | Airtel sends to another number format or address. Compare the number format and the signalling networks with the sheet; check the firewall rows for the carrier networks. |
| One-way audio | Media networks incomplete or NAT policy; compare the media CIDRs and NAT answer on the sheet. See [TROUBLESHOOTING.md](../TROUBLESHOOTING.md). |

## Rollback

SIP page: disable the trunk, or roll the configuration back from the version history. Operator handoffs tab: Deactivate (it releases the transport port and flags the office VPN as changed; the carrier networks leave the tunnel when you apply the office VPN, which has the timed rollback). Cable and Airtel-side provisioning are undone only by you and Airtel.

## Evidence to export

The handoff record (carrier values and the document reference), the configuration revision, the Diagnostics report and the CDR of both test calls. Do not export passwords; the panel never includes them.

## See also

[SIP_TRUNK_SETUP.md](../SIP_TRUNK_SETUP.md), [HARDWARE_SETUP.md](../HARDWARE_SETUP.md), [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md), [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md), [first trunk and test call](sip-first-trunk-and-test-call.md).
