# BetaZen SIP Controller

Private, self-hosted control plane for Betazen Infotech's SIP infrastructure: one owner, one Ubuntu server,
Asterisk 22, operator trunks (Jio, Airtel, Vi, BSNL) over WireGuard, official Meta WhatsApp Calling, AI/IVR,
and a scoped API for Bizenly, WAapi and other calling apps.

## Quick start: install on a fresh server

On a fresh, dedicated Ubuntu 24.04 LTS (x86_64) server, as root:

```bash
curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash
```

Options go after `bash -s --`, for example `... | sudo bash -s -- --domain=example.com --detach` (`--detach` keeps the installation running if the SSH session drops). The command takes the newest stable GitHub release, checks it (an Ed25519 signature when the release is signed, always the SHA-256 of every file), unpacks it to `/root/betazen-sip-<version>` and runs its installer. Running the same command again upgrades an installed server; data is kept. A first installation takes about 20 to 45 minutes.

Releases are signed only once the repository secret `RELEASE_SIGNING_KEY` is set; until then they are unsigned and trusted over HTTPS only. Piping a script into a root shell trusts the transport: to read it first, download it with `curl -fsSLo install.sh <url>`, read it, then run `sudo bash install.sh`. Details, options and the trust model: [docs/INSTALLATION.md](docs/INSTALLATION.md) and [docs/SECURITY.md](docs/SECURITY.md). Not yet done: no real server has run this command, and the first GitHub release (0.9.1) is created by the release workflow after CI is green.

> **Status: v0.9.1, early development.** Done so far:
>
> - The installer sets up the infrastructure, MongoDB (local or remote) and the controller application.
> - The owner admin panel runs over HTTPS with MFA: enrollment, sign-in, live server overview, Setup
>   Center, sessions and the audit log.
> - Domains & SSL: DNS records for your domain, verification against public and authoritative DNS, and
>   Let's Encrypt certificates issued through a restricted privileged agent.
> - Applications: Bizenly, WAapi, Meta WhatsApp and custom apps get OAuth client credentials, a `/v1` API and
>   signed webhooks, with step-by-step integration guides in the panel.
> - SIP: endpoints, carrier trunks, DID numbers and the Asterisk configuration, applied from the panel
>   with automatic rollback, and a SIP/RTP firewall opened only to trunk and phone networks.
> - The panel is tested on desktop Chrome, Firefox and Safari, and on Android and iPhone screen sizes.
> - Calls: live call list with hangup, hold, mute, DTMF, transfer, conference and merge; recording with a
>   consent notice, retention and step-up playback; call history and CDR records from Asterisk.
> - API gateway: tenants and voice accounts per application, DID allocation, per-application policy and
>   quotas, `POST /v1/calls`, idempotency keys, rate limits, usage, an OpenAPI document, TypeScript and
>   Dart SDKs, a webhook outbox with retries, dead letters and replay, and a WebSocket event stream.
> - WebRTC and mobile calling: TURN and secure WebSocket signalling on the server, a browser softphone in the
>   panel, incoming calls answered by exactly one device, a device registry and optional direct push.
> - IVR and AI: versioned IVR flows, AI providers (keys from the owner), AI voice agents and live
>   translation through the call runtime, with a disclosure prompt and budgets.
> - Operations: monitoring and alerts, billing with rate cards and a ledger, encrypted backups with
>   restore drills, a signed Update Center, a Recovery Center and compliance tools.
> - Network and hardware: address planner, WireGuard, firewall with a lock-out guard, MikroTik guides and
>   generated device files in a Downloads Center.
> - Integrations: WhatsApp Business Calling (Meta), Bizenly and WAapi profiles with per-request ownership checks.
>   These need the owner's Meta, carrier and AI credentials before they carry real calls.
>   Since 0.9.0 the Bizenly integration is much deeper (automated tests only, nothing verified against a real Bizenly backend): a `/v1/integrations/bizenly` namespace, workstation
>   and DID lifecycle (reserve, assign, release with quarantine, replace), channel allocations with a live capacity gate,
>   sync and a documentation portal; a review round after the first implementation fixed security and correctness issues
>   (see [CHANGELOG.md](CHANGELOG.md)). It is implemented and tested against stubs only; nothing is verified against a real
>   Bizenly, Meta account or trunk. See [docs/BIZENLY_UPGRADE_PLAN.md](docs/BIZENLY_UPGRADE_PLAN.md).
> - Security hardening: SIP fraud guard, spend caps, WebSocket tickets, security keys and step-up.
> - Setup wizard, server and SSH management, Documentation Center, Diagnostics and a Configuration Center.
>
> See [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for the exact status of every requirement.

## Documents

| Document | Purpose |
|---|---|
| [BetaZen_SIP_Controller_Master_Blueprint_v2.md](BetaZen_SIP_Controller_Master_Blueprint_v2.md) | Authoritative specification |
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | One-command install, release bundle, first login, upgrades |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Publishing releases, signing key, Update Center, rollback |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, audit findings, decisions (ADRs) |
| [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) | Requirement matrix and progress tracker |
| [docs/SECURITY.md](docs/SECURITY.md) | Authentication, secrets, audit, exposure rules |
| [docs/DNS_SSL_SETUP.md](docs/DNS_SSL_SETUP.md) | Domain, DNS records and Let's Encrypt certificates |
| [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) | Public `/v1` API and OAuth client credentials |
| [docs/WEBHOOK_DOCUMENTATION.md](docs/WEBHOOK_DOCUMENTATION.md) | Webhook events, signatures, retries |
| [docs/BIZENLY_INTEGRATION.md](docs/BIZENLY_INTEGRATION.md) | Connecting Bizenly (complete guide) |
| [docs/BIZENLY_UPGRADE_PLAN.md](docs/BIZENLY_UPGRADE_PLAN.md) | Bizenly upgrade plan and requirement coverage matrix |
| [docs/WAAPI_INTEGRATION.md](docs/WAAPI_INTEGRATION.md) | Connecting WAapi |
| [docs/META_WHATSAPP_SETUP.md](docs/META_WHATSAPP_SETUP.md) | Official Meta WhatsApp Business Calling over SIP |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | Every collection, index and retention rule |
| [sdk/typescript](sdk/typescript/README.md), [sdk/dart](sdk/dart/README.md) | Server-side SDKs for the `/v1` API, webhook verification and the event stream (generated types, no credentials in apps) |
| [CHANGELOG.md](CHANGELOG.md) | Changes per release |

## Repository layout

```text
apps/api/                  NestJS owner admin API (/admin/v1), public API (/v1), privileged agent, console CLI (betazen-sip)
deploy/bz-helper           Root helper the agent may run through sudo (certificates, Nginx)
apps/admin-web/            React admin panel (static, served by Nginx)
e2e/                       Playwright browser tests (local harness or real server)
scripts/build-release.sh   Builds the installable release bundle
scripts/release-assets.sh  Collects and checks the files of one GitHub release
.github/workflows/         ci.yml (tests) and release.yml (publishes the GitHub release)
install.sh                 Server installer (infrastructure + application)
docs/                      Architecture, security, installation, tracker
install-asterisk.sh        Legacy prototype, do not use (see ARCHITECTURE.md §1)
```

## Development

Requirements: Node.js 22.12+ (developed on 24), npm 10+.

```bash
npm install
npm run typecheck
npm test                                   # API unit + HTTP tests on a real mongod 8.0 replica set (downloaded once, cached)
npm run build
npx playwright install chromium
npx playwright test -c e2e/playwright.config.ts   # browser tests against a local same-origin harness
```

The same browser suite also runs in full against a **throw-away copy of the installed release on a real
server** (same systemd sandbox, same Nginx snippets, its own database and users; the owner's data is never
touched). See the header of `scripts/e2e-server.sh`: `up`, run Playwright through an SSH tunnel with
`E2E_DISPOSABLE=1`, then `down`. With `E2E_TLS_BASE_DOMAIN=<a-b-c-d>.sslip.io` it also issues and removes a
Let's Encrypt **staging** certificate through the panel.
