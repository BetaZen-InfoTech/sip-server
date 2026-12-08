# BetaZen SIP Controller

Private, self-hosted control plane for Betazen Infotech's SIP infrastructure: one owner, one Ubuntu server,
Asterisk 22, operator trunks (Jio, Airtel, Vi, BSNL) over WireGuard, official Meta WhatsApp Calling, AI/IVR,
and a scoped API for Bizenly, WAapi and other calling apps.

> **Status: v0.2.0, early development.** Done so far:
>
> - The installer sets up the infrastructure and the controller application.
> - The owner admin panel runs over HTTPS with MFA: enrollment, sign-in, live server overview, Setup
>   Center, sessions and the audit log.
> - Telephony features (trunks, routing, calls, WhatsApp, AI) are later phases.
>
> See [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for the exact status of every requirement.

## Documents

| Document | Purpose |
|---|---|
| [BetaZen_SIP_Controller_Master_Blueprint_v2.md](BetaZen_SIP_Controller_Master_Blueprint_v2.md) | Authoritative specification |
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | Build the release bundle, install, first login |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, audit findings, decisions (ADRs) |
| [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) | Requirement matrix and progress tracker |
| [docs/SECURITY.md](docs/SECURITY.md) | Authentication, secrets, audit, exposure rules |
| [CHANGELOG.md](CHANGELOG.md) | Changes per release |

## Repository layout

```text
apps/api/                  NestJS owner admin API (/admin/v1) + console CLI (betazen-sip)
apps/admin-web/            React admin panel (static, served by Nginx)
database/migrations/       Forward-only SQL migrations
e2e/                       Playwright browser tests (local harness or real server)
scripts/build-release.sh   Builds the installable release bundle
install.sh                 Server installer (infrastructure + application)
docs/                      Architecture, security, installation, tracker
install-asterisk.sh        Legacy prototype, do not use (see ARCHITECTURE.md §1)
```

## Development

Requirements: Node.js 22.12+ (developed on 24), npm 10+.

```bash
npm install
npm run typecheck
npm test                                   # API unit + HTTP tests on PGlite (real PostgreSQL SQL, no server needed)
npm run build
npx playwright install chromium
npx playwright test -c e2e/playwright.config.ts   # browser tests against a local same-origin harness
```
