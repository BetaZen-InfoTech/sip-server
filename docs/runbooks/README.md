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
| [Uninstall](uninstall.md) | Server (plan) and console |
| [DNS records](dns.md) | Domains & SSL |
| [TLS certificates](tls.md) | Domains & SSL |
| [First trunk and test call](sip-first-trunk-and-test-call.md) | SIP |
| [Call supervision (listen, whisper, barge)](call-supervision.md) | Calls |
| [Recording](recording.md) | Calls |
| [Applications](applications.md) | Applications |
| [Meta WhatsApp Business Calling](meta-whatsapp.md) | (Meta side) |
| [Mobile incoming calls](mobile-calling.md) | WebRTC & Devices |
| [IVR and AI calling](ai-ivr.md) | IVR, AI providers, AI agents, Translation |
| [Updates and rollback](updates.md) | Update Center |
| [Backup and restore](backup-restore.md) | Backups, Recovery Center |
| [Recovery through the provider console](recovery-console.md) | (provider console) |
| [Logging](logging.md) | (console) |

## About this documentation

The documents are bundled into the panel as plain text. Raw HTML in a document, for example <script>alert(1)</script>, is shown as text and never runs; images are shown as their description; only https links open outside the panel.

## Arriving with Phase 5 (network, VPN, hardware)

These runbooks are written together with the Network and VPN module and are not part of this release: management VPN (WireGuard), MikroTik CRS326 and CCR2004 setup, hardware connection, operator ONT handoff and VLAN and route planning. The setup wizard shows those steps as "not installed yet" until then.
