# BetaZen SIP Controller

Private, self-hosted control plane for Betazen Infotech's SIP infrastructure: one owner, one Ubuntu server,
Asterisk 22, operator trunks (Jio, Airtel, Vi, BSNL) over WireGuard, official Meta WhatsApp Calling, AI/IVR,
and a scoped API for Bizenly, WAapi and other calling apps.

> **Status: early development.** Phase 1 (audit, architecture, requirement tracker) is complete, and the
> Phase 2 security core is implemented and tested. Nothing is installable yet. See
> [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for the exact status of every requirement.

## Documents

| Document | Purpose |
|---|---|
| [BetaZen_SIP_Controller_Master_Blueprint_v2.md](BetaZen_SIP_Controller_Master_Blueprint_v2.md) | Authoritative specification |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, audit findings, decisions (ADRs) |
| [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) | Requirement matrix and progress tracker |
| [docs/SECURITY.md](docs/SECURITY.md) | Authentication, secrets, audit, exposure rules |
| [CHANGELOG.md](CHANGELOG.md) | Changes per release |

## Repository layout

```text
apps/api/                  NestJS API: owner admin API + application API (in progress)
database/migrations/       Forward-only SQL migrations
docs/                      Architecture, security, tracker, runbooks
install-asterisk.sh        Legacy prototype, do not use (see ARCHITECTURE.md §1)
```

## Development

Requirements: Node.js 22.12+ (developed on 24), npm 10+.

```bash
npm install
npm run typecheck
npm test            # API tests run real PostgreSQL SQL through PGlite; no local database needed
```
