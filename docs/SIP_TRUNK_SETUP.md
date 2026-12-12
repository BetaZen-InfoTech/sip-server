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

## 10. Call control, recording and CDR (controlled vs direct mode)

The **Calls** page works with two runtime modes, chosen under Calls, Settings (needs verification; the mode takes effect when you apply the SIP configuration):

| Mode | What happens | Use it when |
| --- | --- | --- |
| **Controlled** (default) | Calls are routed through the call runtime. You can see them live, hold, mute, transfer to an internal phone, add a participant, merge and record. Outbound calls are refused if the runtime is down | Normal operation |
| **Direct** | Plain Asterisk dialing, the same configuration as before this feature. No live control, recording or per-call history; Asterisk still enforces the limits in the dialplan | The runtime is not wanted, or you need calls to work while you fix it |

Things to know:

- **After upgrading from 0.5.1 or earlier, apply once.** The installed dialplan stays the old direct one until you press **Apply** on the SIP page. The Calls page shows an amber "direct" badge until then, and the kill switch and call limits do not bind.
- **Kill switch.** Settings has "Block all outbound calls" for suspected fraud. It acts immediately; unblocking asks for verification.
- **Limits.** Calls per second per trunk and maximum active calls are set in Settings. The per-trunk channel limit is the trunk's max concurrent channels; the Live tab shows active against maximum for each trunk.
- **Recording.** Off by default. Choose on demand or always, keep the announcement on unless your legal advice says otherwise, and set the retention days. Playing or deleting a recording asks for verification.
- **CDR.** Asterisk writes one line per call leg to a file, and the panel reads it every 15 seconds. A record appears within about 30 seconds after a call ends. The CDR tab shows the ingestion status; "not configured" means the file is not present on this server.
- **Not automatic.** Real call audio needs a carrier trunk and its whitelisting of your server (see section 9). Until then the Live tab can only show test calls between your own phones.

## 11. Fraud protection and address bans (Phase 13)

**Destination policy (SIP security, Destinations).** By default only your home country (`+91`) can be called. Everything else is refused before the carrier sees it, whatever the application's or desk phone's own allowed prefixes say. Satellite, international premium-rate and shared-cost ranges (`+808`, `+870`, `+881`, `+882`, `+883`, `+979`) are on a block list that always wins. To call abroad, choose "Allow listed countries only" and list the prefixes. On upgrade the panel keeps every international prefix you had already allowed.

**Default limits.** 1 call per second and 4 concurrent calls per desk phone, 20 inbound calls per second per trunk, no per-application cap. Override them per desk phone, application or trunk under Call limits. In direct mode the concurrent limit is rendered into the dialplan; the calls per second limit and spend caps need controlled mode (the call runtime).

**Daily spend caps.** Need a cost rate card for every enabled trunk (Billing, rate cards). Without one the panel refuses to save a cap and says which trunk is missing. Calls that cannot be priced are refused while a cap is set (switchable). Live calls are ended when a cap is reached. Enforcement is estimated per call; the final amount is the rated usage, so a cap can be passed by the cost of the calls in progress.

**Address bans (fail2ban).** One jail, `betazen-asterisk`, watches `/var/log/asterisk/security.log` and bans an address that fails SIP authentication repeatedly (default: 5 failures in 10 minutes, ban 60 minutes). Only ports 5060 and 5061 are blocked, never the admin panel. Your trunk addresses and loopback are always on the ignore list; add your office or VPN address under "Never ban these addresses". If a carrier address changes, apply the SIP configuration again and the ignore list follows. Bans and releases by hand are listed and audited.

**What this does not do.** It cannot stop fraud that happens on the carrier side (ask the carrier for its own spend and destination limits), and it cannot verify trunk-side CPS limits without a live carrier trunk. The enforcement against real calls through a carrier is therefore verified in tests with a simulated carrier only.
