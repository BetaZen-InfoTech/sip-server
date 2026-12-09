# Security

How the BetaZen SIP Controller protects the owner account, secrets and the server.
Requirement IDs refer to [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). No system is
hack-proof; this document states what is enforced and how it is tested.

## 1. Owner identity (SEC-01, SEC-02)

- Exactly **one** owner account. The `owner_account.singleton` column is `UNIQUE` and `CHECK (singleton)`,
  so a second row is rejected by the database itself. There is no registration endpoint.
- The owner is created from a **single-use enrollment token** that is printed only on the server's local
  console (root shell). It expires after 60 minutes, and issuing a new one invalidates the previous one.
- Passwords: Argon2id (64 MiB memory, 3 iterations, 1 lane), minimum 14 characters, maximum 256 bytes
  (prevents hashing denial of service), rejected if they contain the email name or have fewer than 6 distinct characters.
- Login always runs one Argon2 verification, even when no owner exists, so response time does not reveal
  whether the email is right. Wrong email and wrong password return the same error.

## 2. Multi-factor login (SEC-03, SEC-04, SEC-06)

Every new login needs the password **and two independent factors** on the same challenge:

| Factor | Normal operation | Before SMTP is verified |
|---|---|---|
| Possession | 6-digit email OTP | Single-use **console login token** printed on the server console |
| Second factor | TOTP (authenticator app) | TOTP |
| Fallback for lost authenticator | Single-use offline recovery code (replaces TOTP only) | same |

**Why the console token exists.** The blueprint requires email OTP on every login, but SMTP is configured
inside the admin panel, after the first login. Until the owner has configured SMTP *and* proved receipt of a
test OTP (setting `security.email_otp_active`), the possession factor is a token that only someone with root
access to the server can obtain. That is a stronger possession proof than email, and the switch to email OTP
is one-way and audited.

Email OTP rules: generated with a CSPRNG, stored only as HMAC-SHA256 keyed with a key derived from the master
key and bound to the challenge ID, expires after 3 minutes, 5 wrong attempts invalidate it, 60-second
resend cooldown, at most 5 sends per challenge.

TOTP rules: RFC 6238 (SHA-1, 30 s, 6 digits, ±1 step drift). The last used time step is stored, so a code
can never be used twice (replay protection), even concurrently.

Recovery codes: 10 codes of 50 bits each, shown once, stored as keyed HMAC, each usable once.

## 3. Brute-force protection (SEC-13)

Failures from the password, OTP, console token, TOTP and recovery-code steps all count against two buckets:

- per source IP: 10 failures in 15 minutes → 15-minute lock
- global owner bucket: 25 failures in 15 minutes → 15-minute lock (stops distributed guessing)

Counters are stored in MongoDB, so restarting the service does not reset them.

## 4. Sessions (SEC-07, SEC-08, SEC-09)

- Session and CSRF tokens are 256-bit random values. The database stores only their SHA-256 hashes, so a
  database leak does not reveal usable sessions.
- Cookie: `HttpOnly; Secure; SameSite=Strict`. Mutating requests also need the CSRF token (synchronizer token).
- 15 minutes idle timeout, 8 hours absolute lifetime. Token rotation never extends the absolute lifetime.
- **Step-up:** critical actions (firewall, VPN, secrets, SSH, restore, updates) require MFA completed within
  the last 5 minutes. A step-up repeats both factors on the existing session.
- Logout and "revoke all sessions" take effect immediately.

## 5. Secrets at rest (SEC-11)

- Values encrypted with AES-256-GCM, random 96-bit nonce, and additional authenticated data
  `betazen-secret:<id>:<version>`: a ciphertext copied into another secret fails to decrypt.
- The master keyring lives in `/etc/betazen-sip/master.key` (JSON, mode 0400). The service refuses to load
  it if group or others can read it. It is never stored in the database or in backups of the database.
- Master key rotation: add a new key version, make it current, run re-encryption, then remove the old key.
- Purpose-specific keys (OTP HMAC, recovery-code HMAC) are derived with HKDF-SHA256.

## 6. Audit log (SEC-12)

- Every authentication step, console token, session change and (later) every privileged job is recorded.
- Entries are append-only for the service: its MongoDB role (`betazenApp`) has only `find` and `insert`
  on `audit_logs` (no update, remove or drop). A test against an authenticated `mongod` proves this.
- Entries are hash-chained (`hash = SHA-256(prev_hash + canonical entry)`) and numbered 1, 2, 3, …; a
  chain-head document remembers the last position and hash. `AuditLog.verifyChain()` detects an entry that
  was edited, inserted, deleted or reordered, and a truncated tail, even by someone with database admin rights.
- Each append updates the chain head inside the same transaction as the action it records, so concurrent
  appends cannot fork the chain, and a rolled-back action leaves no audit entry.
- Detail fields named like passwords, secrets, tokens, OTPs, keys, cookies or credentials are replaced with
  `[REDACTED]` before storage.

## 6a. Database access (INS-04)

- Local MongoDB: bound to 127.0.0.1, authentication and an internal keyfile, replica set `rs0`.
  Unauthenticated access is refused (checked by the installer's health stage).
- Three users: `bz_root` (break-glass, `/etc/betazen-sip/mongodb-root.env`, root only), `betazen_admin`
  (schema owner, `/etc/betazen-sip/mongodb-admin.env`, root only, used only for migrations) and
  `betazen_api` (the service, least-privilege role, no schema changes).
- The schema-owner URI reaches the CLI through an inherited file descriptor, never through argv or the
  environment of another process.
- Remote MongoDB: TLS is required for any non-loopback host (`mongodb+srv://` or `tls=true`); the API
  refuses to start otherwise. Connection strings are never displayed with credentials.

## 7. Network exposure (SEC-10, SEC-20)

Never public: MongoDB 27017 (local install), Redis 6379, ARI 8088, AMI 5038, the API listeners (loopback only), and the
agent Unix socket. The admin vhost is reachable only through the management VPN. Firewall baseline:
blueprint §22.

## 8. Privileged operations

The web application never runs as root and never offers a shell. See ARCHITECTURE.md §3–§5 and ADR-06/ADR-12.

## 9. Tests

| Area | Test file |
|---|---|
| Migrations, single owner, validators, service-role limits, TLS rule | `apps/api/test/database/migrator.spec.ts` |
| v0.2 PostgreSQL import (owner signs in with the same password/TOTP/recovery code) | `apps/api/test/database/legacy-import.spec.ts` |
| TOTP (RFC vectors), Argon2id, redaction | `apps/api/test/security/primitives.spec.ts` |
| Vault tamper/value swap/key rotation, audit chain tamper/truncation/concurrency/rollback, throttle | `apps/api/test/security/storage.spec.ts` |
| Enrollment, login, OTP limits, replay, concurrent TOTP/last-factor races, recovery codes, lockout, sessions, step-up | `apps/api/test/auth/owner-auth.spec.ts` |

Run: `npm test -w @betazen/api`.
