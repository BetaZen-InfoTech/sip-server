# Changelog

All notable changes to this project. Dates are UTC.

## [0.2.0] - 2026-12-09

### Added
- Owner admin API (`/admin/v1`, NestJS 11, 127.0.0.1:3001):
  - enrollment from a console token (the enrollment opens the first session);
  - login with password + console code / email OTP + TOTP or recovery code;
  - session info, logout, step-up and recovery-code regeneration (step-up required);
  - live system overview (host, disk, services, Asterisk ARI, PostgreSQL, TLS);
  - evidence-based Setup Center;
  - audit log list/filter/verify, and session list/revoke.
- HTTP layer: `__Host-` HttpOnly SameSite=Strict session cookie, CSRF token, JSON-only mutations, 32 KB body
  limit, a single error envelope with request IDs, per-IP rate limits, security headers, and background polling
  that does not extend the idle timeout.
- Local console CLI `betazen-sip` (`status`, `enroll-token`, `login-token`, `migrate`, `verify-audit`,
  `owner reset --confirm`). It runs as `betazen-api` through a root-only wrapper.
- Admin panel (`apps/admin-web`, React 19 + Vite + Tailwind 4):
  - enrollment with a locally rendered QR code and recovery codes;
  - MFA sign-in and a step-up dialog;
  - Overview, Setup Center, Sessions, Audit log and Security pages;
  - no mock data, no inline scripts.
- Installer 0.2.0:
  - pinned Node.js 24.23.0 runtime;
  - release bundle with a per-file SHA-256 manifest checked in preflight;
  - immutable release directories, migrations before switch, atomic `current` switch, automatic rollback on
    a failed health check;
  - hardened `betazen-api.service`;
  - self-signed certificate for the server IP;
  - Nginx HTTPS admin site with CSP and rate limits, 80→443, ufw 80/443 (ADR-13);
  - health checks through HTTPS.
- `scripts/build-release.sh`; Playwright E2E suite (`e2e/`) for local runs and against the real server.
- Tests: 72 API tests (unit + HTTP), 5 browser E2E tests.

### Fixed
- Accessibility: field hints were inside `<label>`, so the hint was announced as part of the field name.
- Installer: `http2 on;` needs nginx ≥ 1.25.1 (Ubuntu 24.04 ships 1.24); switched to `listen … ssl http2`.
- Installer: Node 24 names its thread `MainThread`, so the re-run preflight flagged the controller's own port.
  Own processes are now recognised by executable path.
- Setup Center: the installer's self-signed certificate was reported as trusted (`checkIssued` needs
  `keyCertSign`). It is now detected with a subject/issuer match and a self-signature check.
- Setup Center: when a root-only sshd drop-in exists, SSH settings are reported as "cannot be verified"
  instead of showing a possibly wrong value.
- API: 404 responses no longer echo the framework message with the request path.

## [0.1.0] - 2026-12-09

### Added
- Phase 1: architecture assessment and decisions (`docs/ARCHITECTURE.md`), requirement matrix and tracker
  (`docs/IMPLEMENTATION_STATUS.md`).
- Monorepo foundation (npm workspaces, TypeScript 5.9 strict, LF line endings enforced).
- Migration runner with immutable checksums, database-newer-than-code refusal and per-migration transactions.
- Migration `0001_security_foundation`: single owner, console tokens, MFA challenges, email OTP, recovery
  codes, sessions, encrypted secrets, hash-chained append-only audit log, login throttling, settings.
- Security core: Argon2id passwords, RFC 6238 TOTP with replay protection, AES-256-GCM secret vault with
  master-key rotation, audit log with redaction and chain verification, login throttling.
- Owner authentication service: console enrollment, password + possession factor + TOTP/recovery code,
  sessions with idle/absolute timeouts, rotation, revocation, CSRF check and step-up.
- 49 automated tests.
- `install.sh` v0.1.0 (infrastructure layer): preflight that refuses servers with existing workloads,
  resumable stages with lock and journal, Asterisk 22.12.0 source build with pinned SHA-256 and module
  checks, PostgreSQL 16 and Redis on loopback with generated secrets, hardened Asterisk config (no public
  SIP, ARI loopback with credentials, AMI off), Nginx catch-all, WireGuard server keys, fail2ban, ufw, and a
  health check that performs real logins. Installed and verified on a clean Ubuntu 24.04 test server.
- `docs/INSTALLATION.md`, `docs/SECURITY.md`.

### Fixed
- Installer: firewall now goes up right after package installation (Nginx served its public welcome page
  during the build) and the Nginx default site is removed immediately.
- Installer: Redis URL uses the explicit `default` user; `redis://:<pw>@` made clients send `AUTH "" <pw>`.

### Changed
- `install-asterisk.sh` marked as a legacy prototype (superseded by the upcoming `install.sh`).
