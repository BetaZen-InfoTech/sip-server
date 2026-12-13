# Runbooks

One page per supported operation. Each page names where every command runs (Panel page, VPS SSH (root), provider console, your computer) and lists purpose, prerequisites, steps, expected result, validation, common errors, rollback and evidence.

| Runbook | Panel page |
|---|---|
| [Setup wizard](setup-wizard.md) | Setup Center |
| [Fresh VPS bootstrap](vps-bootstrap.md) | (console) |
| [Owner enrollment and sign-in factors](owner-enrollment.md) | Security |
| [Email code at sign-in](email-otp.md) | Security |
| [Security keys (WebAuthn)](security-keys.md) | Security |
| [Security alert emails](security-alerts.md) | Security |
| [SSH keys and hardening](ssh-keys-and-hardening.md) | SSH & root |
| [Server discovery and services](server-discovery-and-services.md) | Server |
| [Scheduled reboot](reboot.md) | Server |
| [Configuration Center and drift](configuration-center.md) | Configuration Center |
| [Diagnostics](diagnostics.md) | Diagnostics |
| [Command Center (jobs, runs, manual commands)](command-center.md) | Jobs |
| [Uninstall](uninstall.md) | Server (plan) and console |
| [Server security hardening](server-security-hardening.md) | Diagnostics, Firewall, Server |
| [Management VPN (WireGuard)](management-vpn.md) | VPN Manager, Network & VPN |
| [Hardware cabling and operator ONT connection](hardware-cabling-and-ont.md) | Hardware Connection Center |
| [MikroTik CRS326 switch: ports and VLANs](mikrotik-crs326-ports-vlans.md) | Hardware Connection Center, MikroTik Manager |
| [MikroTik CCR2004 router: carrier routing and office VPN](mikrotik-ccr2004-routing-vpn.md) | VPN Manager, MikroTik Manager |
| [DNS records](dns.md) | Domains & SSL |
| [TLS certificates](tls.md) | Domains & SSL |
| [First trunk and test call](sip-first-trunk-and-test-call.md) | SIP |
| [Reliance Jio trunk: handoff to test call](carrier-jio.md) | Hardware Connection Center, SIP |
| [Bharti Airtel trunk: handoff to test call](carrier-airtel.md) | Hardware Connection Center, SIP |
| [Vodafone Idea (Vi) trunk: handoff to test call](carrier-vi.md) | Hardware Connection Center, SIP |
| [BSNL trunk: handoff to test call](carrier-bsnl.md) | Hardware Connection Center, SIP |
| [Call supervision (listen, whisper, barge)](call-supervision.md) | Calls |
| [Recording](recording.md) | Calls |
| [Applications](applications.md) | Applications |
| [Meta WhatsApp Business Calling](meta-whatsapp.md) | (Meta side) |
| [Mobile incoming calls](mobile-calling.md) | WebRTC & Devices |
| [WebRTC and the browser test softphone](webrtc-softphone.md) | WebRTC & Devices |
| [Bizenly integration](bizenly.md) | Applications |
| [WAapi integration](waapi.md) | Applications, WhatsApp calling |
| [IVR and AI calling](ai-ivr.md) | IVR, AI providers, AI agents, Translation |
| [Real-time translation between two people](translation.md) | Translation, AI providers |
| [Updates and rollback](updates.md) | Update Center |
| [Backup and restore](backup-restore.md) | Backups, Recovery Center |
| [Recovery through the provider console](recovery-console.md) | (provider console) |
| [Logging](logging.md) | (console) |

## About this documentation

The documents are bundled into the panel as plain text. Raw HTML in a document, for example <script>alert(1)</script>, is shown as text and never runs; images are shown as their description; only https links open outside the panel.

## Network, VPN and hardware

The Phase 5 pages (Network & VPN, Network Planner, VPN Manager, Firewall, Hardware Connection Center, MikroTik Manager, Downloads Center) are part of the release. Their step-by-step guides are the top-level documents, which the Documentation page lists under Guides: [HARDWARE_SETUP.md](../HARDWARE_SETUP.md), [NETWORK_CONFIGURATION.md](../NETWORK_CONFIGURATION.md), [MIKROTIK_SETUP.md](../MIKROTIK_SETUP.md) (CRS326 and CCR2004) and [VPN_SETUP.md](../VPN_SETUP.md). The four carrier runbooks above link to them. The step-by-step runbook pages for these guides are [hardware cabling and operator ONT connection](hardware-cabling-and-ont.md), [MikroTik CRS326 ports and VLANs](mikrotik-crs326-ports-vlans.md), [MikroTik CCR2004 routing and office VPN](mikrotik-ccr2004-routing-vpn.md), [management VPN](management-vpn.md) and [server security hardening](server-security-hardening.md). Where a guide and a runbook differ, the runbook follows the code.

## Adding a runbook

Every `docs/**/*.md` file is bundled into the panel at build time (ADR-122); a new runbook needs no code change. Name where each command runs, and never write a carrier value, address or secret that the owner has not entered.
