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

### Changed
- `install-asterisk.sh` marked as a legacy prototype (superseded by the upcoming `install.sh`).
