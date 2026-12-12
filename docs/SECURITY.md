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
agent Unix socket. Until the management VPN exists, the admin panel is open on HTTPS with MFA (owner decision
ADR-13). Public ports: 22, 80 (redirect + ACME challenge only), 443. Firewall baseline: blueprint §22.

## 8. Privileged operations (AGT-01..05, ADR-17)

The web application never runs as root and never offers a shell. Anything that needs root goes through
three narrow steps:

1. **API → agent.** The API sends a typed request over `/run/betazen-sip/agent.sock`. The socket is 0660
   in a 2750 directory owned by group `betazen-api`, so only the API user can connect. The agent
   (`betazen-agent`, not root, refuses to start as root) validates the request against a strict schema per
   operation (`domains.activate`, `domains.deactivate`, `tls.status`); unknown operations and extra fields
   are rejected. One job runs at a time.
2. **Agent → helper.** The agent maps a valid request to a fixed argument list and runs
   `sudo -n /usr/lib/betazen-sip/helpers/bz-helper …` with `shell:false`, a minimal environment, a time limit
   per step and an output line cap. `/etc/sudoers.d/betazen-agent` allows only that one root-owned file.
   The installer checks on every run that the agent can run the helper and that any other sudo command
   is refused.
3. **Helper.** The helper validates its arguments again (host names, mode, email), writes only fixed paths,
   runs `nginx -t` before reloading and restores the previous config if the test fails.

Jobs (requested, steps, output, result) are kept in `privileged_jobs`, shown in the panel and written to the
audit log. Requests that change domains or certificates need a recent MFA step-up.

## 8a. Application credentials and webhooks (APP-01, ADR-19)

- **Client secrets** (`bzs_…`) are shown once and stored as HMAC-SHA256 with a key derived from the
  master keyring. Access tokens (`bzt_…`, 1 hour) are stored hashed, and are deleted when a credential is
  revoked, the application is disabled or its scopes change.
- **Tenant identity** comes from the authenticated application and its saved mapping, never from request
  bodies.
- **Public API** runs on its own listener (127.0.0.1:3000) with separate rate limits; the token endpoint
  has a stricter limit. Admin routes are not reachable from it.
- **Webhook secrets** (`whsec_…`) are kept in the encrypted vault. Each delivery is signed:
  `X-BetaZen-Signature: v1=HMAC-SHA256(secret, "<timestamp>.<body>")`; receivers should reject timestamps
  older than 5 minutes.
- **SSRF protection** for webhook URLs: HTTPS only; port 443 or 1024–65535; the host name is resolved and
  any private, loopback, link-local, CGNAT, multicast or reserved address (IPv4, IPv6 and IPv4-mapped) is
  refused; the connection goes to the address that was checked (no DNS rebinding); no redirects; 10 s
  timeout; at most 4 KiB of the response is read.

## 8b. Call runtime, recordings and the kill switch (SEC-16, SEC-17, ADR-20, ADR-22)

- **Fail closed.** In controlled mode, outbound calls go through the runtime. When it is not connected, outbound
  calls are refused (cause 34); internal and inbound calls fall back to a plain dial. The runtime also re-checks
  every outbound call against the database: destination format, the endpoint's allowed prefixes, an enabled trunk,
  and that the presented caller ID is a DID of that trunk. The API never chooses an external destination itself.
- **Limits.** New calls per second per trunk, the maximum active calls, the trunk channel limit in the dialplan,
  and at most 10 legs per bridge.
- **Kill switch.** "Block all outbound calls" works immediately and needs no re-verification, so it can be used
  in an emergency. Unblocking needs step-up. Both are audited.
- **Recording access.** Recordings are never in a public directory. The API reaches them only through ARI.
  Playback and delete need step-up. Playback hands out a 5-minute token bound to the session and the recording,
  the audio response is `no-store` and `nosniff`, at most 2 downloads run at once per session, and every grant
  and access is audited.
- **Consent and retention.** The policy is off, on demand or always. With the announcement turned on, the notice
  is played into the call so it is part of the file, and recording is refused if the announcement sound is
  missing. Recordings are deleted automatically after the retention period, and recording stops below the
  free-disk minimum. Known gap: recordings are not encrypted at rest (Phase 12).
- **Control surface.** Only the owner session can control calls. ARI listens on loopback only.

## 8c. Application API, tenants, events (Phase 8, release 0.6.0)

- **Tenant isolation.** Every `/v1` query filters by the authenticated application. Ids in bodies and queries (`tenantId`, `voiceAccountId`, `outboundDid`) are selectors only; a miss is `404 not_found`, never 403, so other applications' ids do not leak. Ownership is stamped on the call session when it is created, and events are routed only to `session.app_id`. A tenant whose external reference leaves the application mapping answers `403 tenant_not_mapped` on every request (no cache).
- **Scopes.** Each route requires exactly one scope, taken from the same registry that generates the OpenAPI document, so the documented and the enforced scope cannot differ. A test fails if a `/v1` path contains `trunk`, `apply`, `config` or `jobs`: applications never get infrastructure power. Trunk names are never exposed in views. An application that is not active gets tokens with no scopes.
- **Voice accounts.** They are SIP endpoints owned by the application. Creating or changing one never touches Asterisk directly: the owner's apply job (or the owner's opt-in auto-apply, default off, with step-up to enable) deploys it, and the account stays `pending_apply` until then. Quotas, an extension range per application (no overlap), an outbound allow-list (policy prefixes AND the account's prefixes) and the kill switch bound what an application can do. App-initiated password rotations are limited to 10 per account per UTC day.
- **Cross-application calls.** In controlled mode the runtime refuses an internal call from an application's voice account to anything that is not a voice account of the same application, with reason `rejected`. As with the kill switch, this holds only in controlled mode (not in the direct fallback).
- **Idempotency.** `Idempotency-Key` on POSTs; responses are stored with secrets removed (`password: null`, `secretRedacted: true`), so a database copy never contains a SIP password.
- **Rate limits.** A per-application token bucket (in memory, exact for the single API process; resets on a restart) in addition to the per-IP limit and nginx. 429 carries `Retry-After`; every response carries `RateLimit-*` headers.
- **Webhooks.** HMAC-SHA256 over `timestamp.body`, receivers reject timestamps outside 300 s and deduplicate on `eventId`. Rotation has an optional overlap (0-168 h): the new secret signs `X-BetaZen-Signature`, the old one `X-BetaZen-Signature-Previous`; at most two secrets are valid, and the old one is deleted from the vault when the overlap ends. SSRF checks run on every attempt against the current URL (see 8a). `last_error` fields are built from codes, never from response bodies.
- **Outbox.** `event_outbox` is insert/find/remove for the service role (events are immutable; remove is only used when an application is deleted). Replays are audited (`webhook.dispatch_replayed`, `webhook.dead_replayed`).
- **WebSocket.** Authenticated before the upgrade with a bearer token (header or subprotocol, never the URL), scope `events:read`, 5 connections per application and 500 in total, frames over 4 KiB close the connection, the token is re-checked every 30 s (revoke, disable or a scope change closes with 4401), slow consumers are closed (4429). Connect and close are audited.
- **Owner changes** (tenants, voice accounts, policy, number allocation, auto-apply, secret rotation) need a fresh verification (step-up) except disabling, releasing, ending an overlap and replaying; all are audited with actor `owner`, `application` or `system`.
- **Known limits.** Request, webhook and stream counters can lose up to 10 s on a crash (call counters are exact). Recordings are still not encrypted at rest (Phase 12). Answer/reject, WebRTC and push (Phase 9) are not implemented, so nothing in this section covers them.

## 8d. WebRTC, TURN, devices and push (Phase 9, release 0.7.0)

Status: IMPLEMENTED; automated tests exist for the pieces listed in [TESTING.md](TESTING.md); the live checks listed there have not been run, so nothing here is VERIFIED.

- **TURN is not an open relay (ADR-30).** coturn listens only on the server's public IPv4, denies every peer address (`denied-peer-ip` for all of IPv4 and IPv6, then explicit private, loopback, link-local, CGNAT and multicast ranges) and allows only this server's own public IPv4. An nftables output rule (`meta skuid turnserver`) lets relayed traffic reach only Asterisk's RTP ports; everything else from relay ports is dropped. The relay port range is not opened in ufw. Quotas: 4 allocations per credential, bandwidth cap, 1 hour maximum allocation. coturn is never started without those egress rules (systemd `Requires`).
- **Time-limited TURN credentials.** `username = <expiry>:<tag>`, `credential = base64(HMAC-SHA1(secret, username))`. The shared secret is in `runtime.env` (root:betazen-api 0640, ADR-31) and rotates with `install.sh --rotate-turn-secret`.
- **ARI stays private.** nginx proxies exactly `/rtc/ws` to Asterisk's WebSocket path; the ARI path is never proxied. Port 8088 stays on 127.0.0.1.
- **Join token.** 32 random bytes, stored as SHA-256, single use, bound to the claimed voice account and call, valid for the join timeout. Ten failed joins per account in five minutes cause an immediate refusal (audited once per window). The idempotency store never keeps join tokens or TURN credentials.
- **Claim integrity.** Every state change is one conditional update, so a claim racing a timeout, a cancel or another claim has exactly one winner. Foreign voice accounts, devices of other applications and revoked devices cannot claim.
- **Devices and push.** Push tokens are stored in the SecretVault with an HMAC fingerprint for uniqueness; only the last 6 characters are shown. Revocation deletes the token at once. Push payloads carry ids only. FCM service-account JSON and the APNs `.p8` key are stored in the vault per application, set, replaced and removed only with step-up, and are never returned.
- **Microphone in the panel.** The panel's `Permissions-Policy` allows the microphone for its own origin only; CSP `connect-src` allows `wss://` to its own host. The softphone password is never stored and is cleared on disconnect.
- **Known limits.** Behind WSS, Asterisk sees 127.0.0.1 for every client (ADR-29). Direct push is untested against the real FCM and APNs services. Recordings are still not encrypted at rest.
## 8e. IVR, AI calling and translation (Phase 10)

- **Provider keys.** Stored in SecretVault as `ai-provider:<id>`. Entering or removing a key needs step-up and is audited without the value. The API never returns a key and error text is scrubbed of anything shaped like a key. Keys are sent only in request headers to a fixed host per provider kind (HTTPS, certificate verified, no redirects, size caps and timeouts; ADR-39). There is no owner-entered base URL, so a key cannot be pointed at another host. The audio engine worker receives a key in memory when a session starts.
- **Compliance gate.** No call audio is sent to a provider until the owner has acknowledged the versioned data-processing statement (step-up, audited; ADR-41). Every AI agent and translation session plays a spoken disclosure first; it cannot be switched off. Post-call transcription only handles recordings whose consent requirement was met. Transcripts, summaries and segments are marked AI-generated and expire by retention TTL. Reading or deleting a transcript needs step-up and is audited. `/v1` transcript access needs the `transcripts:read` scope and the application's policy. Webhooks carry no transcript text.
- **Toll fraud.** IVR external transfer targets are literal values from a published version, only in owner flows, limited to `ivr.limits.externalPrefixes`, with a caller ID that belongs to the trunk, and publishing or rolling back such a flow needs step-up. A caller's digits never select a destination. The runtime re-checks kill switch, trunk, prefixes, policy, capacity and call rate on every managed dial (`ManagedCall.dial`, `originateManaged`), with a parity test against the normal outbound path. Outbound AI calls need `outbound_ai_allowed` in the application's policy (owner, step-up).
- **Tenant isolation.** IVR flows, agents, DID routes and AI sessions are scoped by `app_id` taken from the token. Another application's id answers 404. Mode commands check that the session belongs to the caller. An application may route only DIDs allocated to it and may use only providers and agents its policy allows.
- **Sensitive input.** DTMF values are never stored or logged; `ivr_node` events carry only the node id and type; `collect` variables live in memory for the call.
- **Prompt injection.** A fixed system preamble the owner cannot edit is prepended to every agent's instructions. The agent has two tools only (hand over, end call), no data, payment or shell access. Caller speech and the knowledge text are treated as untrusted.
- **Media.** Audio exchange is loopback only (127.0.0.1, ports 40000-40999 by default; no firewall rule, no new public port). Packets are accepted only from the expected source and the first SSRC. Payload and queue sizes are capped. Node writes no call audio to disk; the only audio files are owner-supplied or generated IVR prompts.
- **Uploads.** Prompt upload accepts `audio/wav` only, at most 6 MB and 120 s, validates the RIFF structure and re-encodes, so the original bytes never reach Asterisk. The route is CSRF-safe because `audio/wav` is not a CORS-safelisted type and the `X-CSRF-Token` header is checked.
- **Resource limits.** Global, per-agent and per-application concurrency; daily caps; time and turn caps; provider test rate limit (6 per minute); worker restart cap (5 per minute, then new sessions are refused); body limits (256 kB for JSON, 6 MB for audio); an IVR step, visit and time cap against loops.
- **Immutability.** `ivr_versions` and `ai_agent_versions` are insert-only for the service role, so a published version cannot be changed after the fact.
- **Known limits.** Transcripts are not encrypted at rest (Phase 12). Cost figures are estimates from owner-entered rates. A provider outage affects only the sessions that use it (fallback or handover). Not tested against real providers until the owner supplies keys.

## 8p. Network, VPN, firewall, MikroTik and downloads (Phase 5)

Status: IMPLEMENTED. Tests are written and not yet run together; nothing here is VERIFIED until the live checks in [TESTING.md](TESTING.md) pass. ADR-67 to ADR-74.

1. **No new root capability without a fixed helper operation.** The API sends typed JSON specs. They are validated three times: API (zod), agent (zod plus a SHA-256 digest that is in the audited job parameters) and helper (jq and regular expressions). No configuration text from the API reaches root except that canonical spec.
2. **Lock-out prevention.** Before and after every change the helper compares the default route, the SSH listeners and the SSH firewall rules. Deny rules and WireGuard allowed addresses can never cover an SSH client, the requesting address or the gateway. Restricting admin access requires the requester inside the new list, and confirmation must come from an admitted address. The rollback timer runs in systemd on the server and works without the API.
3. **Keys.** Interface private keys live in root-only files, are never read by the API, never written into a configuration file, never in a backup; `wg showconf` is never run and dumps are sanitized (no private or pre-shared keys). Owner-device private keys exist only as a vault entry for 15 minutes and leave exactly once after step-up, over POST with no-store; they are never logged, audited or cached, and the panel keeps the text in memory only until the dialog closes (QR rendered from memory).
4. **Router files and access.** Generated RouterOS files contain no private keys (the router generates its own); the pre-shared-key variant is a one-time secret download. API-SSL is read-only, restricted to VPN-internal hosts, certificate-pinned, with dedicated credentials in the vault, BLOCKED until entered. No remote write exists.
5. **Firewall guards.** Never-public ports (27017, 6379, 8088, 5038, 3000, 3001, 9464) cannot be opened to the internet; ports managed by the SIP, WebRTC or VPN pages cannot be touched from the Firewall page; ufw cannot be disabled from the panel.
6. **SSRF limits.** Route lookup, ping, SIP probe and API-SSL targets are IPv4 unicast; the probe and API-SSL only inside approved carrier or VPN ranges.
7. **Downloads.** Owner session, CSRF, POST only, safe filenames, `Content-Disposition: attachment`, `nosniff`, sandbox CSP, `no-store`, SHA-256 header; audit of create, download and delete without content. Secret-bearing artifacts: fresh step-up, once.
8. **Applications have no access.** No `/v1` route or scope exposes network, VPN, firewall, hardware, MikroTik or artifact data (a test asserts it).
9. **Panel.** Every change shows a preview, needs a confirmation and step-up, and a banner with a countdown until confirmed; carrier values are never prefilled; BLOCKED states are explicit.
10. **Audit actions.** `network.discovery.requested`, `network.allocation.*`, `network.change.*`, `network.settings.updated`, `network.admin_access.staged`, `firewall.rule.*`, `vpn.interface.updated`, `vpn.peer.*`, `vpn.diagnostic.run`, `hardware.*`, `handoff.*`, `mikrotik.*`, `artifact.*`.
11. **Not covered.** IPv6 planning and firewall rules, VRF/namespace isolation for overlapping carriers, remote router writes, automated secondary host IPs. SEC-10 remains an owner decision (ADR-13) until the owner restricts access.

## 9. Tests

| Area | Test file |
|---|---|
| Migrations, single owner, validators, service-role limits, TLS rule | `apps/api/test/database/migrator.spec.ts` |
| v0.2 PostgreSQL import (owner signs in with the same password/TOTP/recovery code) | `apps/api/test/database/legacy-import.spec.ts` |
| TOTP (RFC vectors), Argon2id, redaction | `apps/api/test/security/primitives.spec.ts` |
| Vault tamper/value swap/key rotation, audit chain tamper/truncation/concurrency/rollback, throttle | `apps/api/test/security/storage.spec.ts` |
| Enrollment, login, OTP limits, replay, concurrent TOTP/last-factor races, recovery codes, lockout, sessions, step-up | `apps/api/test/auth/owner-auth.spec.ts` |
| Domain validation, DNS verification (missing, wrong IP, proxied, partial), zone export | `apps/api/test/domains/*.spec.ts` |
| Agent: unknown op / extra field / bad host name rejected, exact helper argv, busy, timeout | `apps/api/test/agent/agent.spec.ts` |
| Credentials (hashed, shown once, revoke), tokens, scopes, webhook signatures, SSRF blocklist, delivery | `apps/api/test/apps/applications.spec.ts` |
| Step-up on critical routes, `/v1` token flow and scope guard, admin routes unreachable from `/v1` | `apps/api/test/http/integrations-api.spec.ts` |

Run: `npm test -w @betazen/api`.
| Phase 8 events, outbox, worker, signing, WebSocket | `apps/api/test/events/*.spec.ts`, `apps/api/test/http/events-admin-api.spec.ts` |
| Phase 8 tenants, policy, rate limits, usage, `/v1`, OpenAPI, idempotency | `apps/api/test/apps/tenancy.spec.ts`, `rate-limit.spec.ts`, `usage.spec.ts`, `apps/api/test/http/public-v1.spec.ts`, `tenancy-admin-api.spec.ts`, `apps/api/test/public-api/*.spec.ts` |

## Phase 12: monitoring, billing, backup, recovery, updates, compliance

Controls added in release 0.7.x (status IMPLEMENTED; reviewers can use this as a checklist, nothing is VERIFIED yet).

1. **Metrics listener.** Binds `127.0.0.1` only, is not proxied by Nginx, refuses non-loopback peers and any request carrying `X-Forwarded-For`, `Forwarded` or `X-Real-IP`, and exposes no phone numbers, caller addresses or tenant names.
2. **Alert email.** TLS is mandatory with certificate verification; the SMTP password is in the vault and write-only; the test email is rate-limited; mail text never contains phone numbers, credentials, audio or tokens.
3. **Billing.** Decimal strings in, integer micro-units stored; the usage ledger is insert-only at the database role level; deterministic ids make retries idempotent; cards cannot be back-dated; usage statements are frozen with a checksum; usage records keep only a number prefix and a keyed hash. Over `/v1` an application reads its own price side only.
4. **Backups.** age (X25519) to a server key and an owner key; recipients are public; identities travel only in job payloads (stdin) and short-lived `/run` files; root-only secrets are never in a backup (ADR-48); restore allow-lists files, checks tar listings and re-validates Asterisk files; restore needs step-up, a typed confirmation and takes a mandatory pre-restore snapshot with automatic rollback.
5. **Privileged helper.** Every new argument is validated again; internal operations refuse `sudo` callers; database credentials reach `mongodump`/`mongorestore` through 0600 files, never argv; S3 credentials go to `curl` on stdin.
6. **Updates.** The signing key is pinned from the server console only, never from the panel; Ed25519 is verified by the API and again by the helper; artifact and installer hashes and the tar listing are checked; downgrades are refused; a backup is taken first; calls are drained; health is checked and a failed upgrade rolls back.
7. **Off-site storage.** https only, SSRF guard (private endpoints only with an explicit owner opt-in), no redirects, credentials in the vault; only ciphertext leaves the server.
8. **Compliance.** The opt-out list fails closed in the call runtime; erasure and export need step-up and a typed phrase; the export download token is one-time, bound to the session and valid 10 minutes; what cannot be erased is stated in the panel.
9. **Panel.** Every owner mutation is audited (details never contain passphrases, identities or S3 secrets); marked actions need a fresh MFA verification; confirmations are typed phrases rendered inline; BLOCKED states are shown as such and never as success.
10. The API unit is unchanged (`ProtectSystem=strict`): it only reads the new directories.

Known gaps: recordings are not encrypted at rest; multipart off-site upload is not implemented; network and VPN rollback waits for the Network Planner.
