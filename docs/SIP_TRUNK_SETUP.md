# SIP trunk setup (owner runbook)

This runbook covers connecting phones (endpoints), an operator trunk and phone numbers (DIDs) through the **SIP** page of the admin panel. It states what the panel does for you and what only you, the carrier or the network can do.

## 1. What the panel automates and what it cannot

| Panel does | Only you / the carrier can do |
| --- | --- |
| Stores endpoints, trunks, DIDs and SIP access networks in the database | Order the trunk and numbers from the operator; sign the contract |
| Generates `pjsip.conf` and the dialplan from validated fields only | Get the **handoff sheet** (signaling IPs/ports, media networks, number format, channel limit, credentials) |
| Applies the files to Asterisk through the root helper (backup, validation, reload, restore on failure) | Ask the carrier to allow **this server's public IP** (IP-authenticated trunks) |
| Opens the SIP (5060 UDP/TCP) and RTP (10000-20000 UDP) ports in the firewall **only** for the carrier addresses and your SIP access networks | Open the same ports in any cloud/provider firewall in front of the server |
| Generates endpoint passwords, keeps trunk passwords encrypted, never shows them again | Enter the password into the softphone/desk phone |
| Keeps a version history of every applied configuration | Physical phones, network, and the carrier's own provisioning |

Nothing is guessed. The panel ships no carrier IPs, ports or credentials. Every carrier field must come from your operator's handoff sheet.

## 2. Recommended order

1. **Trunk** (section 3 on the page) from the handoff sheet.
2. **Endpoint** (section 2) for each phone. Copy the password immediately.
3. **DID** (section 4) for each number, routed to an endpoint.
4. **SIP access networks** (section 5): the public network of every place a phone registers from.
5. **Configuration** (section 6): Preview, check, then Apply configuration (asks you to verify again).
6. Check **Live status** and place a test call.

Until you apply, nothing changes on Asterisk. The "Pending changes" badge shows when the saved settings differ from what was last applied.

## 3. Trunks

Fields marked "carrier" in the form come from the handoff sheet.

| Field | Meaning |
| --- | --- |
| Operator | Jio, Airtel, Vi, BSNL or Other. A label and a reminder only. It does not preset any value |
| Authentication | **IP**: the carrier sends calls from fixed addresses and you send to their peer. **Registration**: the server registers to the carrier with a username and password |
| Carrier SIP host / port | The carrier's SIP peer or registrar (IPv4 address or hostname) |
| Signaling transport | UDP or TCP, as the carrier specifies |
| Carrier source networks | IPs/CIDRs the carrier sends from. Required for IP trunks. Calls are matched to the trunk by these addresses and they are opened in the firewall |
| Number format | How the carrier wants the called number and how it presents the dialed DID (see section 4) |
| Max concurrent channels | The limit agreed with the carrier. The dialplan refuses calls beyond it |
| Carrier username / password | Registration trunks only. The password is stored encrypted; leave it empty when editing to keep it |
| From domain | Only when the carrier requires a specific domain |

Creating, changing or deleting a trunk asks for a fresh verification (step-up).

### IP vs registration trunks

* **IP trunk**: the carrier must whitelist your server's public IP on their side, and you must enter the carrier's source networks. No password is involved. Inbound calls from any other address are not accepted for this trunk.
* **Registration trunk**: needs the username and password. The server registers, and the carrier sends calls to the registered contact. Carrier source networks are optional but, when you know them, entering them also opens them in the firewall.

## 4. Numbers (DIDs) and number formats

Enter every number in **E.164 with country code**, for example `+919876543210`, whatever format the carrier uses. The trunk's **Number format** converts it:

| Format | Example sent / matched |
| --- | --- |
| E.164 with + | `+919876543210` |
| E.164 without + | `919876543210` |
| National with 0 | `09876543210` |
| National | `9876543210` |

The national formats are only supported for Indian (+91) 10-digit numbers. For inbound calls the dialplan accepts the usual forms of the DID, so a carrier presenting `0` + national or `+91...` both reach the same number.

A DID is routed to one endpoint, or set to **Reject calls** to keep it in your inventory while refusing calls. An endpoint can use a DID of its trunk as its outbound caller ID; you cannot type a free caller ID. This prevents number spoofing.

## 5. Endpoints and softphone setup

An endpoint is a phone login. Choose a username, a 3-6 digit extension and optionally an outbound trunk, a caller ID (one of that trunk's DIDs) and the destination prefixes the phone may dial (for example `+91`). With no outbound trunk the phone can only make internal calls.

After **Create endpoint** the panel shows a 24-character password **once**. It cannot be displayed again. If it is lost, use **Rotate secret**, which issues a new one and asks you to verify again. The password only works after the next **Apply configuration**.

Softphone settings (also shown in the panel next to the password):

* Server: the SIP hostname from Domains & SSL if you set one, otherwise the server IP
* Port: `5060`, transport UDP (TCP also works)
* Username: the endpoint username; Password: the one shown once; Realm: `betazen`
* Extension `600` is an echo test: dial it from a registered phone to check audio both ways

The phone's public network must be listed in **SIP access networks**, otherwise the firewall drops its registration.

## 6. SIP access networks (firewall)

The firewall allows SIP and RTP only from:

* the source networks and IP host of **enabled** trunks, and
* the networks you list under **SIP access networks** (an office, a home IP).

Never add `0.0.0.0/0`. Prefer a single address or small network. Changes take effect on the next apply. Ports opened: 5060 UDP/TCP and 10000-20000 UDP for audio.

If your hosting provider has its own network firewall or security group, open the same ports there for the same sources. The panel cannot change that.

## 7. Apply, history and rollback

1. **Preview** shows the exact `pjsip.conf` and dialplan (passwords redacted) and the firewall networks that will be allowed.
2. **Apply configuration** (step-up) creates a numbered version and starts a job. The helper backs up the current files, installs the new ones atomically, reloads Asterisk and restores the backup if it fails. The job log shows each step.
3. The **version history** lists every revision as applying, applied, failed or superseded, with the time and who started it.

There is no one-click revert. To roll back, set the endpoints, trunks and DIDs back to their earlier values and apply again, or fix the problem the failed job reported. A failed apply leaves the previous configuration running.

## 8. Troubleshooting

| Symptom | Likely cause and check |
| --- | --- |
| Phone gets **401 Unauthorized** repeatedly | Wrong username or password (or an old one after Rotate secret), or the configuration was not applied yet. Check the version history |
| Phone gets **403 Forbidden** or no answer | The phone's network is not in SIP access networks, or the endpoint is disabled |
| Phone registers but a carrier call is **404 / not found** | The dialed number is not a DID on this trunk, the DID is disabled, or the carrier sends it in a format the trunk's Number format does not cover. Compare the number in the carrier's INVITE with the DID |
| Calls from the carrier are rejected | The server's source IP is not whitelisted at the carrier, or the carrier source networks on the trunk do not match the addresses the carrier really sends from |
| Call connects but **no audio or one-way audio** | RTP 10000-20000 UDP is blocked by a provider firewall or the carrier media networks are not allowed; or the phone is behind NAT with SIP ALG enabled. Test with extension 600 |
| Outbound call refused | The endpoint has no outbound trunk, the number is outside its allowed prefixes, or the trunk is disabled |
| Calls fail when many are active | The trunk's **max concurrent channels** (the panel default is 10; set the limit from your carrier's handoff sheet) was reached |
| Live status says Asterisk not reachable | Asterisk is stopped or its local management interface is not configured. Use **Inspect on server** and the Setup Center |
| Apply job failed | Read the job log: the helper reports which check failed and restores the previous files |

## 9. What stays outside the panel

Your contract and KYC with the carrier, the carrier's whitelisting of your IP, provider firewalls, phone provisioning, number porting, emergency-call rules and any regulatory requirements. Check these with your operator.
