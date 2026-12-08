# Changelog

All notable changes to this project. Dates are UTC.

## [Unreleased]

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
