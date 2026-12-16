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
- Master key rotation: add a new key version, make it current, run re-encryption. **Never remove an old version from the key file.**
  Stored HMACs and the backup identity derive from the oldest version, older backups need the version they were made under, and
  encrypted recordings need theirs until their keys are re-wrapped. Nothing in this software removes a version;
  Configuration Center > Secrets lists the versions that are still needed.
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
- **Attended transfer and park (CALL-03, ADR-124).** Targets of a consultation, a retrieval and the ring-back are internal endpoints only, the same policy as the blind transfer: no external number can be reached this way (toll fraud). The commands are owner-only, audited (`calls.transfer_attended`, `calls.transfer_complete`, `calls.transfer_cancel`, `calls.park`, `calls.park_retrieve`) and run in order with the call's own events, so racing commands cannot both win. A parked call cannot be kept for ever: it ends with `park_timeout` after at most one hour (plus one ring-back).
- **Kill switch.** "Block all outbound calls" works immediately and needs no re-verification, so it can be used
  in an emergency. Unblocking needs step-up. Both are audited.
- **Recording access.** Recordings are never in a public directory. The API reaches the plain files of Asterisk only through ARI.
  Playback and delete need step-up. Playback hands out a 5-minute token bound to the session and the recording,
  (once playback has started it stays valid for the length of the recording, so the player can seek),
  the audio response is `no-store` and `nosniff`, at most 2 downloads run at once per session, and every grant
  and access is audited.
- **Consent and retention.** The policy is off, on demand or always. With the announcement turned on, the notice
  is played into the call so it is part of the file, and recording is refused if the announcement sound is
  missing. Recordings are deleted automatically after the retention period, and recording stops below the
  free-disk minimum.
- **Encryption at rest (ADR-123).** A finished recording is encrypted with AES-256-GCM in 64 KiB chunks under a key of its own,
  which is stored in the file wrapped by the master key. Changed, cut, reordered or exchanged files are detected, and such a file is
  refused with the reason. The encrypted files are in `/var/lib/betazen-recordings` (mode 0700, user `betazen-api`). What this does
  **not** cover:
  - **A plain file exists while the call runs**, and until the copy was written, read back and compared (normally seconds after the
    end; longer while Asterisk or the API is down, the disk is full, or a backup with recordings is running). Asterisk writes the
    file and cannot encrypt it.
  - **Deleting a plain file does not erase the medium.** On an SSD, a copy-on-write file system or a provider's virtual disk the old
    blocks can survive a deletion, and overwriting them would not help. Use full-disk encryption at the provider if this matters to you.
  - Recordings from before this release stay plain until the owner starts the conversion on the Recordings tab.
  - The master key is on the same server. Encryption protects a copied file, disk or file backup without the key; it does not protect
    against someone who controls the running server.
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
- **Known limits.** Request, webhook and stream counters can lose up to 10 s on a crash (call counters are exact). Answer/reject, WebRTC and push (Phase 9) are not implemented, so nothing in this section covers them.

## 8d. WebRTC, TURN, devices and push (Phase 9, release 0.7.0)

Status: IMPLEMENTED; automated tests exist for the pieces listed in [TESTING.md](TESTING.md); the live checks listed there have not been run, so nothing here is VERIFIED.

- **TURN is not an open relay (ADR-30).** coturn listens only on the server's public IPv4, denies every peer address (`denied-peer-ip` for all of IPv4 and IPv6, then explicit private, loopback, link-local, CGNAT and multicast ranges) and allows only this server's own public IPv4. An nftables output rule (`meta skuid turnserver`) lets relayed traffic reach only Asterisk's RTP ports; everything else from relay ports is dropped. The relay port range is not opened in ufw. Quotas: 4 allocations per credential, bandwidth cap, 1 hour maximum allocation. coturn is never started without those egress rules (systemd `Requires`).
- **Time-limited TURN credentials.** `username = <expiry>:<tag>`, `credential = base64(HMAC-SHA1(secret, username))`. The shared secret is in `runtime.env` (root:betazen-api 0640, ADR-31) and rotates with `install.sh --rotate-turn-secret`.
- **ARI stays private.** nginx proxies exactly `/rtc/ws` to Asterisk's WebSocket path; the ARI path is never proxied. Port 8088 stays on 127.0.0.1.
- **Join token.** 32 random bytes, stored as SHA-256, single use, bound to the claimed voice account and call, valid for the join timeout. Ten failed joins per account in five minutes cause an immediate refusal (audited once per window). The idempotency store never keeps join tokens or TURN credentials.
- **Claim integrity.** Every state change is one conditional update, so a claim racing a timeout, a cancel or another claim has exactly one winner. Foreign voice accounts, devices of other applications and revoked devices cannot claim.
- **Devices and push.** Push tokens are stored in the SecretVault with an HMAC fingerprint for uniqueness; only the last 6 characters are shown. Revocation deletes the token at once. Push payloads carry ids only. FCM service-account JSON and the APNs `.p8` key are stored in the vault per application, set, replaced and removed only with step-up, and are never returned.
- **Microphone in the panel.** The panel's `Permissions-Policy` allows the microphone for its own origin only; CSP `connect-src` allows `wss://` to its own host. The softphone password is never stored and is cleared on disconnect.
- **Known limits.** Behind WSS, Asterisk sees 127.0.0.1 for every client (ADR-29). Direct push is untested against the real FCM and APNs services. **Phase 13:** the open `/rtc/ws` and the missing TURN quotas are closed, see §10 (WebSocket tickets, desk-phone ACL, TURN quotas, relay limited to the RTP range in force); behind WSS Asterisk now sees 127.0.0.2.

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
- **Known limits.** Transcripts are not encrypted at rest (Phase 12). Cost figures are estimates from owner-entered rates. A provider outage affects only the sessions that use it (fallback or handover). Not tested against real providers until the owner supplies keys. **Phase 13:** circuit breakers for every stage, live-transcript gating and owner-approved disclosure templates are implemented, see §13.

## 8f. WhatsApp calling, Meta webhooks and token binding (Phase 11)

- **Meta secrets** (access token, app secret, verify token, SIP password) exist only in the SecretVault. APIs are write-only and need step-up; views carry booleans and dates. Audit details never contain values; revealing the verify token is audited.
- **Graph client**: fixed host `graph.facebook.com`, https only, certificate verification, no redirects, size and time limits, token in the `Authorization` header, `appsecret_proof` on every request, error texts scrubbed of token-like strings, no request or response logging.
- **Webhooks**: HMAC-SHA256 of the raw bytes with the app secret, compared in constant time before parsing; unknown hook keys and bad signatures look the same to the sender; body at most 1 MiB and 1000 updates; duplicates dropped for 8 days; facts older than 7 days ignored; messages other than call-permission replies are discarded unstored; a per-day signature-failure counter and a throttled audit entry. The relay route verifies the same signature.
- **SIP edge**: TCP 5061 and RTP only from owner-confirmed Meta prefixes (`betazen-meta` ufw tag; the list is saved only after the owner confirms its sha256); endpoint identified by header and authenticated by digest both ways; the plain password only in the root:asterisk 0640 generated file and redacted in stored revisions; TLS 1.2+, outbound server certificate verified; the privileged helper validates every new PJSIP key and fixed certificate paths; no re-INVITE features are enabled.
- **Calls**: inbound ownership comes from the connection, never from request bodies or the PSTN DID table; a phone-number-id header mismatch is refused; business-initiated calls need a pre-authorized request, the permission gate again at time of use, the opt-out list, the country rule, the kill switch and capacity/CPS limits; every error fails closed.
- **Token binding**: tokens can be bound to an agency, tenant (workstation) or voice account; the binding is re-validated against the live mapping on every request; a rule table covers every route and bound tokens are refused on unknown routes; denials are audited (throttled); the event stream is filtered.
- **QR WhatsApp sessions** have no calling capability and no unofficial protocol code; Meta routes refuse them explicitly.
- **Privacy**: WhatsApp user numbers are stored only in permission records, requests and call sessions; the owner can delete a permission record; the request audit entry masks the number; deleting a connection deletes its permission data.
- **Status**: IMPLEMENTED with automated tests written; not VERIFIED (no live Meta account). Two review rounds were done on this phase; no external review.

## 8p. Network, VPN, firewall, MikroTik and downloads (Phase 5)

Status: IMPLEMENTED. Targeted specs passed (see "Reported targeted runs" in [TESTING.md](TESTING.md)); nothing here is VERIFIED until the live checks in [TESTING.md](TESTING.md) pass. ADR-67 to ADR-74.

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

Known gaps: multipart off-site upload is not implemented; network and VPN rollback waits for the Network Planner. **Closed in Phase 13 (see §13):** prompts in backups, off-site hold, backup authenticity (HMAC).

## 10. WebSocket tickets and TURN quotas (Phase 13: SEC-21, SEC-22, ADR-59 to ADR-61)

Status: IMPLEMENTED; automated tests are written (`test/security/ws-ticket.spec.ts`, `test/http/ws-auth-listener.spec.ts`, `test/rtc/turn-quotas.spec.ts` and the suite in section 15); the live checks 1 to 5 in [TESTING.md](TESTING.md) have not been run, so nothing here is VERIFIED.

Closes the 0.7.0 limit "anyone on the internet can open `/rtc/ws` and try digest credentials".

- **A ticket before the upgrade.** nginx asks the API (`auth_request`, `127.0.0.1:3002/ws-auth`, loopback only, no body, 2 s limit) before it upgrades `/rtc/ws`. The ticket is `bzw_` plus 32 random bytes, sent as `?bzt=` (browsers cannot set WebSocket headers). It is stored only as a SHA-256 hash, lives 60 s (30 to 300 s, owner setting), works once (atomic consume), and the subject is checked again when it is used: the endpoint must be enabled and WebRTC, and for an application account the application, tenant and voice account must be active. Panel tickets are bound to the owner's address.
- **The ticket stays out of logs.** The access log of that location uses a format without the query string, and nginx removes the query before Asterisk sees the request.
- **Lockout.** Ten refused tickets from one client key (IPv6 reduced to its /64) in 5 minutes lock that key for 15 minutes with 403. The state is in memory (a restart resets it); each lockout is audited once and recorded in `security_bans` (source `ws_auth`, bookkeeping only, no firewall rule). The lock only sheds load: requests without a ticket or with an invalid one are refused (403), but a fresh, valid ticket (256 random bits) still passes from a locked address, so one bad client behind a shared NAT cannot block the others. Expired lockout rows no longer count in the `sip.bans` alert and are deleted a day after they end (TTL index `ttl_ws_auth_until`).
- **Issuance caps.** 600 tickets per application per hour, 300 for the owner (owner settings). Over the cap: 429 `rate_limited`.
- **Desk phones cannot use WSS (ADR-60).** nginx connects to Asterisk from `127.0.0.2`; every endpoint without WebRTC carries the PJSIP ACL `deny = 127.0.0.2/32`. Trunks may not use loopback addresses.
- **Migration mode.** `monitor` mode (at most 7 days) lets requests without a ticket through and counts them, so existing clients can move; an invalid ticket is still refused. After the date the service enforces. The panel shows the mode, the counters and the end date (SIP security > WebSocket access). The Setup Center shows monitor mode as the `security.ws_tickets` warning until the mode is enforce.
- **Revocation.** Disabling an application, a voice account or an endpoint deletes its unused tickets. A WebSocket that is already open is not cut by nginx; the apply that disables the endpoint removes its registration.
- **TURN quotas (ADR-61).** Credentials per application (default 1200 per hour), per voice account (60), for the owner (120) and an optional cap of live grants per application; coturn gets `user-quota`, `max-bps` and `bps-capacity` from the same settings. coturn REST credentials cannot be revoked, so the 1 hour lifetime and the issuance limits bound the exposure.
- **Relay egress.** The nftables rule for the `turnserver` user now allows only the RTP range that is really in force (`runtime.env` `RTP_START`/`RTP_END`, else `rtp.conf`, else 10000 to 20000) and applies a per-relay-port packet-rate meter (about 400 packets per second). Ports 3002 and 9464 are refused as relay ranges.
- **Residual risk.** The relay can still reach any port of the RTP range, including calls of desk phones. This is mitigated by TURN authentication, `strictrtp = yes`, ICE and DTLS on WebRTC legs and the meter; pinning one relay port to one call would need an RTP proxy and is out of scope for a single server.

## 11. SIP fraud protection (Phase 13: SEC-23 to SEC-25, ADR-62)

Status: IMPLEMENTED; tests written (`test/security/fraud-guard.spec.ts`, `test/telephony/fraud-runtime.spec.ts`, `render-hardening.spec.ts`, `test/agent/helper-sipguard.spec.ts`); spend caps are **BLOCKED for live use** until the owner enters cost rate cards; the trunk-side behaviour needs a carrier.

- **Admission check in the runtime.** Every outbound path (SIP phones, `/v1` originate, IVR and AI dials) asks the fraud guard first and **fails closed**: an error in the guard refuses the call (`guard_error`). Concurrency per endpoint and per application is evaluated synchronously next to the capacity reservation, so two simultaneous calls cannot both pass a limit of one.
- **Destination classes.** Blocked prefixes always win (seeded: +870, +881, +882, +883, +979, +808, the E.164 non-geographic and premium-rate ranges). Calls outside the home country are refused unless allow-listed; an upgrade seeds the allow-list from the prefixes that phones and applications could already call. The per-endpoint prefix check that existed before still runs first.
- **Rates.** Per endpoint: 1 call per second and 4 concurrent calls by default; per trunk: 20 new inbound calls per second; owner overrides per endpoint, application and trunk.
- **Spend caps.** Daily (UTC), globally, per application and per endpoint, from rated usage in billing (`usage_records`, snapshot every 30 s plus the estimate of admitted calls). A destination without a cost rule is refused while a cap is set (owner can change that). The `SpendWatcher` can end live calls of a subject that went over its cap (one `fraud_events` row and one audit entry per cut). Without an active cost card for the trunk the panel refuses to switch caps on (BLOCKED, `spend_needs_cost_card`).
- **Refusals are recorded without the number.** `fraud_events` keeps the reason, path, application, endpoint, trunk, a 6-character number prefix and an HMAC; 90 days. The collection is insert-only for the service role.
- **Direct dialplan mode.** With the call runtime off, only the dialplan concurrent-call limit (`bz-eplimit`) and the removal of blocked prefixes apply; premium blocking in the middle of a prefix, call rate and spend caps are **not** enforced and the panel says so.
- **Failed registrations.** fail2ban jail `betazen-asterisk` on `/var/log/asterisk/security.log`, SIP ports 5060 and 5061 only (the panel and SSH are never affected). Defaults: 5 failures in 10 minutes, 60 minutes ban. Loopback, every enabled trunk's addresses and the owner's ignore list are never banned. The privileged helper has three fixed operations (`sipguard-apply`, `sipguard-status`, `sipguard-ban`); the owner bans, unbans and edits settings from the panel with step-up.
- **Known limits.** Trunk-side limits need a live carrier. The ban list in the panel mirrors fail2ban at most every 5 minutes. A carrier that registers from an address the panel does not know must be added to the ignore list before load tests.

## 12. Application suspension and orphan endpoints (Phase 13: SEC-26, ADR-63)

Status: IMPLEMENTED; tests written (`test/apps/app-suspension.spec.ts`, `test/security/orphan-sweeper.spec.ts`).

- Disabling an application sets `enabled: false` on its SIP endpoints with `suspended_by: 'app_disabled'`, deletes its unused WebSocket tickets and ends its live calls (`app_disabled`). Enabling restores exactly the endpoints that were suspended this way and whose voice account is still enabled. The change reaches Asterisk with the next apply (automatic when auto-apply is on, otherwise the pending-apply banner shows).
- The hourly **orphan sweeper** finds endpoints that belong to a missing application or that no voice account references. It disables and flags them (audit `sip.endpoint.orphan_disabled`, alert event) and **never deletes**. Deleting an orphan is an owner action with step-up and the typed phrase `DELETE ORPHAN`. Voice accounts whose endpoint is missing are reported only.

## 13. Backups and AI hardening (Phase 13: SEC-27, SEC-28, ADR-64, ADR-65)

Status: IMPLEMENTED; targeted specs passed (see [TESTING.md](TESTING.md)); live checks 9 and the AI items need provider keys and storage.

- **Backup authenticity.** The sidecar carries an HMAC (key derived from the master keyring) over its fields. Import and restore verify it; an archive that does not verify (for example one brought from another server during disaster recovery) needs an explicit, step-up-protected decision with a typed phrase. A fetched sidecar with a changed `sha256` is refused.
- **Holds.** A backup that is not yet off-site is held: prune skips it and deletion needs `force`. Release the hold after downloading, or by entering off-site storage.
- **IVR prompts are in every backup** (`prompts` component, restore scope `prompts` is add-only, name-validated and hash-checked).
- **AI.** A shared circuit breaker for STT, LLM and realtime stages is fed by the media worker; an open primary is skipped at session start and the worker switches to the fallback after two consecutive failures. Live transcripts are stored only in the automatic mode with consent and the application's permission. AI agents of applications may speak only owner-approved disclosure templates (the shipped template is a draft; the owner approves it; this is not legal advice). The APNs topic must be `<bundleId>.voip` at registration and when sending.
- **BLOCKED without owner input:** breaker behaviour against real providers (keys), off-site hold release (S3-compatible storage), APNs checks against Apple (a `.p8` key and an iOS build), alert email (SMTP).

## 14. Service sandboxing, TLS and file permissions (Phase 13: SEC-29)

Status: IMPLEMENTED in `install.sh` stage `s155_hardening` and the nginx common snippet; live checks 10 and 11 pending.

- Extra **systemd drop-ins** (`/etc/systemd/system/<unit>.d/20-betazen-hardening.conf`, never an edit of the base unit) for `betazen-api`, `betazen-agent`, `asterisk`, `coturn` and `mongod`. A unit that fails to restart with its drop-in gets the drop-in removed again and a warning; Asterisk with active calls is not restarted (the drop-in applies at its next restart). The agent only gets directives that cannot break privileged operations.
- nginx: modern TLS protocols and cipher list, no server version, and the WebSocket and API limits of section 10.
- File-mode assertions run in the installer health check (key files, `runtime.env`, backup directories).
- Check the result with `systemd-analyze security <unit>`; record the scores in [TESTING.md](TESTING.md).

## 15. Security test suite, npm audit and residual risks (Phase 13: SEC-19, SEC-30, ADR-66)

Status: IMPLEMENTED; **TESTED only when a recorded full run passes** (see [TESTING.md](TESTING.md), section Recorded runs, which is pending). Nothing here is VERIFIED.

| What | Where | What it proves |
|---|---|---|
| Authorisation matrix | `apps/api/test/security/authz-matrix.spec.ts` | Every admin route registered by Nest is owner-guarded (cookie, CSRF on mutations, step-up on critical routes) or on a short allow-list; every `/v1` route needs a token and its scope; application B cannot reach application A's tenant, voice account, call, device, IVR flow or agent (404). A new unguarded route fails the suite. |
| CSRF, headers, CSP parity | `csrf-headers.spec.ts` | Form and plain-text POSTs get 415, a cross-origin request without the token gets 403, security headers and `no-store`, and the CSP in `install.sh` equals the one the browser tests run under. |
| Rate limits and lockout | `rate-limits.spec.ts` | Login lockout per address and global (fake clock), second-factor attempt cap, auth and general limiters, `/v1` token limiter and per-application budget, WebSocket ticket lockout. |
| Webhook replay | `webhook-replay.spec.ts` | 300 s window, constant-time check against current and previous secret, deduplication on the event id, owner replay audited. |
| Schema fuzzing | `fuzz-schemas.spec.ts` | Seeded (printed) mutations of every `/v1` route and admin mutation and of every exported zod input schema: never 5xx, always the error envelope, never an echo of more than 200 characters, no prototype pollution. |
| Secret-leak scan | `secret-leak.spec.ts` | Every one-time secret the scenario creates (client secret, token, SIP password, webhook secret, recovery codes, TOTP secret, TURN credential, WS ticket, AI key, push keys, backup passphrase) is absent from every collection, from later responses and from captured logs, in raw, base64 and URL-encoded forms. |
| Dependency audit | `scripts/security/npm-audit.sh`, `docs/security/npm-audit-exceptions.json` | High or critical production advisories fail unless listed with a reason and an expiry date. **Not run in this phase** (needs registry access); run it at integration and record the result. |

Residual risks that remain after Phase 13 (transcripts are encrypted since ADR-113 and finished recordings since ADR-123; a plain recording exists while the call runs, see §8b): the admin panel is not yet restricted to VPN access (SEC-10); WebAuthn (SEC-05), the SSH hardening workflow (SEC-15) and new-login email alerts (SEC-14) are not built; Origin is not checked on the admin API (CSRF protection is SameSite=Strict plus the token); the WebSocket ticket lockout and the 15-minute ban state are in memory; load limits are targets until measured on the dev server.

Further residual risks (WebSocket SIP): a ticket authorises only the upgrade, not a SIP identity; one WebSocket can then try REGISTER/INVITE digests for any `webrtc=yes` endpoint for up to 3600 s. Asterisk sees these requests from 127.0.0.2, which fail2ban ignores, so failed digests over WSS are not counted. This is bounded today because endpoint passwords are always generated (long, random); owner-chosen SIP passwords for `webrtc=yes` endpoints must not be introduced. nginx writes `error_log` lines with the full request line, so this location sends its error log to `/dev/null` (level crit) and logs limit refusals at `notice`; ticket URLs therefore stay out of `error.log`, at the cost of fewer diagnostics for this one path.


## 16. Phase 15: setup, server and SSH, email OTP, WebAuthn, alerts, configuration, diagnostics, supervision

Status: IMPLEMENTED (code and tests written). Nothing here is VERIFIED: it needs the live checks in [TESTING.md](TESTING.md). The summary of controls: no new public port; 16 new agent operations with strict schemas, fixed arguments and a second validation in the helper; every privileged mutation asks the owner to confirm it is them (step-up); typed phrases for the dangerous ones; lockout prevention for SSH and email OTP.

### 16.1 Email OTP activation and fallback

Activation needs SMTP configured and verified by a real test email, then a six-digit code mailed to the owner and entered back in the panel (stored only as a keyed hash, 10 minutes, 5 attempts, 60 s resend cooldown). After activation every new sign-in and step-up uses the email code plus the authenticator app, a recovery code or a security key. Email alone is never enough. If the email cannot be sent at sign-in the challenge switches to the console token (root access is stronger possession), an audit entry `auth.otp.fallback_console` and a security alert record are written, and the Security page shows the last fallback. Turning it off needs the typed phrase `TURN OFF EMAIL OTP`, or `betazen-sip email-otp off --confirm` on the console. Recovery codes and `betazen-sip owner reset --confirm` are unchanged.

### 16.2 WebAuthn security keys

An additional second factor; TOTP stays mandatory and cannot be removed. Available only when the request host equals the active production admin hostname (a browser-trusted certificate gives the secure context); on an IP address or a staging certificate it is BLOCKED by design. Challenges are 32 random bytes, stored hashed, single use and bound to the purpose and challenge. Origin, RP ID hash, user presence and the signature are verified; a signature counter that does not increase is refused, audited and alerted. Attestation is `none`: attestation statements are not verified, so any authenticator is accepted (residual risk). At most 10 keys. Removing a key needs step-up.

### 16.3 Security alerts

A poller reads the audit log from a stored cursor (the history present at migration time is never mailed). Mails: new sign-in, failed verification (one digest per 15 minutes), recovery code used, counter regression, and a digest of security-relevant configuration changes per minute. Mails never contain codes, tokens, passwords, call content or phone numbers. Without SMTP the record is `blocked_smtp` and the panel says so. At most 30 mails per hour; the rest are `suppressed`. The service role cannot delete alert records.

### 16.4 SSH hardening and rollback

The helper, not the API, checks sshd's own log for an accepted key login of the chosen user and fingerprint before it writes `/etc/ssh/sshd_config.d/00-betazen-hardening.conf` (password and keyboard-interactive login off, public key on, root login `prohibit-password` or `no`). `sshd -t` and `sshd -T` (also for the chosen user) must show the intended values, otherwise the previous state is restored. A transient systemd timer restores the previous state after 2 to 15 minutes unless the owner proves a new key login after the change and confirms. Rolling back now needs no step-up (protective). The controller never changes ports, `ListenAddress`, `AllowUsers`, `Match` blocks or `sshd_config` itself. Keys: only ed25519, ECDSA, security-key types and RSA of at least 3072 bits; no option prefixes; keys travel on stdin; `authorized_keys` is written atomically with mode 0600 and refused if the directory or file is a symlink or foreign-owned; the last key cannot be removed while password login is off. Residual risk: the proof depends on sshd logging to the journal or `auth.log`.

### 16.5 Server operations allowlist and reboot

Services: asterisk, nginx, coturn, fail2ban, redis-server, betazen-api and systemd-timesyncd, each with a fixed list of actions; nginx is tested with `nginx -t` first and cannot be stopped; the API restart is scheduled so the job can finish; MongoDB and the agent cannot be controlled from the panel. Stopping or restarting Asterisk, and rebooting, with calls connected needs a typed phrase. Reboot is delayed (60 to 600 s) and cancelable. Unit names and actions are checked in the API schema and again in bash.

### 16.6 Configuration drift and secret files

Managed files have fixed ids that map to fixed paths; no caller-controlled path exists. Files holding secrets (for example the coturn configuration) are never shown: only hashes, sizes and line counts. Previews of other files redact lines that look like secrets. Baseline restore validates the file (`nginx -t`, `sshd -t`, `visudo -cf` and similar) and puts the drifted content back if validation fails. Residual risk: the timer scans hourly, so a change between scans is seen at the next scan.

### 16.7 Diagnostics

Tests run in the API process with fixed targets only: loopback, the Let's Encrypt API host and the hostnames saved in the panel. There is no owner-supplied URL, so no request forgery surface. A privileged fact comes from a snapshot; a snapshot older than 24 hours gives a warning rather than a guessed pass. Reports contain no secrets. Residual risk: the outbound check contacts Let's Encrypt.

### 16.8 Supervision consent and isolation

Off by default; enabling needs an acknowledgement of a fixed text (version `supervision-v1`). Only owner endpoints can supervise; application calls are refused unless allowed; IVR, AI and translation calls are refused. With the notice policy `prompt` a prompt with stored audio must exist or supervision refuses to start (fail closed); it is played to the call on start and on escalation. One supervision per call, at most three at once, four hours at most, step-up on start and on every mode change, stop needs none. Supervision events are never published to applications. Residual risk: the notice relies on the content of the owner's prompt.

### 16.9 Logging redaction, uninstall, residual risks

Process logs are JSON lines; keys that look secret are removed and token, key, URL-credential and one-time-code patterns are removed from text. Uninstall exists only on the console, keeps data by default and never removes SSH hardening or SSH firewall rules; deleting data needs a second typed phrase and a backup less than 24 hours old. Residual risks, all documented above: attestation not verified, SSH proof depends on sshd logging, drift scan is hourly, diagnostics contact Let's Encrypt, supervision notice depends on the prompt.

### 16.10 Further controls in release 0.8.0

- A token whose credential is revoked, or whose scopes are narrowed, stops working at once.
- Both SDK webhook verifiers reject an empty secret (`no_secret`).
- Erasure deletes AI transcripts, segments and summaries of the erased calls.
- The Meta webhook answers 503 while the connection has no app secret (Meta retries); the `/v1` relay answers 409 `meta_not_ready`. Neither counts as a signature failure.
- `/v1` Meta provisioning refuses a tenant outside the token's binding.

## 17. Bizenly deep integration (release 0.9.0, ADR-125 to ADR-140)

Status: IMPLEMENTED, with the automated tests listed in [TESTING.md](TESTING.md). The security of the integration has **not** been verified against a real Bizenly backend or a real deployment; the live checks are listed there. The owner-only administration, mandatory Email OTP, independent MFA, step-up and the VPN-restricted admin access of sections 1 to 16 are unchanged and apply to every owner route of the integration.

### 17.1 What Bizenly can and cannot reach

- Bizenly authenticates server to server with OAuth 2.0 client credentials. Its application credential belongs in Bizenly's backend. A bound token (workstation, agency, tenant or voice account) is for per-workstation reads and for what a device needs; management writes need the unbound backend token. A voice-account-bound token is refused on 17 workstation-wide Bizenly reads (SIP endpoints, WhatsApp accounts, usage, usage report, operations, DIDs, workstations, channel usage). Idempotency replays are per binding: the binding is part of the request hash, so a token with another binding gets `422 idempotency_key_reused` and never another binding's stored response.
- It never receives: root or SSH access, operator or trunk credentials, trunk ids, hosts or CIDRs (the DID view carries only the operator enum and a one-way `trunkRef`, the first 16 hex digits of a SHA-256 of the trunk id), the vault, AI provider secrets, or any data of another application.
- A workstation id, agency id or tenant id in a request is never proof of ownership. It is checked against the owner's mapping and against the token binding on every request. A resource of another application is `404`, never `403`, so existence is not revealed. A bound token outside its binding gets `403 binding_mismatch`, audited and throttled.
- The owner decides what Bizenly may do itself (entitlements, section 17.5). Defaults deny everything. Bizenly can read its entitlements but never change them.

### 17.2 IP allow-list, token lifetime, rotation (spec 4 and 31)

| Control | Behaviour |
|---|---|
| IP allow-list | per application, up to 50 IPv4 or IPv6 CIDR entries, normalised (host bits cleared, IPv4-mapped IPv6 addresses treated as IPv4), empty list means no restriction. Enforced at token issue, on every bearer request and on the event stream (`403 ip_not_allowed`); a refusal is audited as `api.ip_denied` at most once a minute per key. Changed by the owner with step-up. Applications behind a changing address should keep the list empty rather than lock themselves out |
| Token lifetime | 300 to 86400 seconds per application, default 3600; a changed lifetime applies to new tokens, and lowering it also caps every token already issued at the new lifetime |
| Credential rotation | owner action with step-up: a new credential now, the old one revoked after `overlapHours` (0 to 168, default 24; 0 revokes at once). Secrets are shown once. The client secret is HMAC-hashed at rest as before |
| Revocation and suspension | disabling the application revokes its tokens (`POST setup/suspend`) and stops the IVR- and AI-routed numbers of the application from starting flows; a suspended workstation disables its voice accounts, devices and WhatsApp routing without deleting anything. A suspension or archive made by the owner (or the system) is recorded (`suspended_by`) and cannot be undone by the application (`403 suspended_by_owner`); the owner's tenant enable or disable moves the workstation row too |
| Rate limits | 1200 requests a minute per client address on `/v1`, 30 a minute on token issue, plus the existing per-application limits |

### 17.3 API request log

`integration_api_logs` records one row per authenticated request of a known application, including 403 and 429 answers: method, operation id, path template, status, duration, tenant, workstation, client address, request id, error code and token id. **It never stores bodies, query strings, headers or raw URLs.** Rows expire after 14 days. Writing is fire and forget through a bounded queue: under database trouble rows are dropped, a request never fails because of the log. The owner reads it on the API Logs page.

### 17.4 Webhooks registered by the application

- Needs the owner's `webhookSelfService` entitlement (`403 self_service_disabled`) and the URL's host in `webhookAllowedHosts` (`422 webhook_host_not_allowed`). The URL must also pass the existing SSRF check (https only, no private, loopback, link-local or metadata addresses, no redirects) and the endpoint cap (`429 quota_exceeded`).
- The signing secret is returned once, never stored for replay: that route is not idempotent and the secret is absent from list responses, the idempotency store and the audit.
- HMAC-SHA256 signatures, timestamp validation and replay protection are unchanged ([WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md)).

### 17.5 Entitlements and capacity as security controls

- Reserving, assigning, transferring, releasing and replacing DIDs and allocating channels are refused unless the owner enabled self-service and the request is inside the caps (`entitlement_exceeded`, `self_service_disabled`, `capacity_exceeded`). Every check that matters is inside the database transaction, so two concurrent requests cannot both take the last number or the last channel.
- A dedicated DID can be assigned to one workstation only; the allocation id is the number, so the database rejects a second holder.
- The channel gate is authoritative at call admission: a workstation cannot exceed its allocation, its per-DID concurrency or its direction limits, and no allocation can raise physical trunk limits, which stay enforced below it. In direct runtime mode inbound capacity cannot be enforced (reported as `controlled_mode_only`).
- Cross-workstation internal calls need `allowCrossWorkstationInternalCalls`; a new Bizenly application starts with `false`.
- The conference-leg limit (`429 concurrency_limit`, quota `conference_legs`), the AI and translation session limits and the monthly AI budget (`ai_budget_exceeded`) are enforced live, and a refused or failed call gives its channel back. A reserve or assign of a number that another application holds, or that is not visible, answers `404`, so a number's holder is not revealed.
- The release button of the Bizenly panel runs the release workflow; an owner release supersedes an open job, and every workflow step re-checks inside its transaction that the allocation is still the job's, so a stale job cannot act on the next holder's number.

### 17.6 DID release, quarantine and history isolation

A released DID stops taking calls the moment the job is created (`release_pending` is refused at the routing gate), its IVR, AI and business-hours routes are deleted, the presented number of the tenant's endpoints is cleared, pending ring sessions and call requests for it are cancelled, and it sits in quarantine for `quarantineDays` before it can be assigned again, and only if it is enabled and the provider status is `active`. Call records and recordings stay stamped with the original application and workstation, and every query that serves an application filters by its id, so the next holder never sees the previous holder's history or recordings. Releasing never cancels the operator subscription. The history rule also holds after a second hand-over: a number that went from workstation A to B never shows A's recordings to B, and A keeps reading them.

**Recordings.** The recording routes need a bound token when the application requires binding (no unbound exception). A recording that policy made mandatory (started by policy, or owner policy mode `always`) cannot be paused or stopped by an application: `409 conflict`, audited as `recording.<action>` denied with reason `mandatory_by_policy`. Playback streams for an application are limited per token and per grant, and a stream ends after 30 minutes. The installer's nginx `location /v1/` writes its access log without the query string, so the `?t=` token of a recording URL is not logged.

### 17.7 SIP endpoint credentials

The SIP password is returned only by the create and rotate response. Tests check that it does not appear in audit rows, the event outbox, the change feed, the idempotency store or the stored documents. Revocation disables the account, replaces the password with a value nobody receives and revokes the devices. Browser and mobile sessions use short-lived WebRTC tickets and TURN credentials from the common routes, never trunk or master credentials.

### 17.8 Documentation portal access

- `GET /docs/bizenly` and its pages are served by the public API outside the `v1` prefix: GET and HEAD only, contract content only (routes, scopes, error codes, events, rate limits, prose), no account data, no secrets, placeholders for credentials in examples and in the package.
- A strict Content-Security-Policy with a fresh nonce on every response, no external assets, no inline handlers. nginx adds only the HSTS header there (a second, stricter CSP would break the nonce script).
- `docsAccess: basic` (owner setting, step-up): HTTP Basic with the fixed user `bizenly-docs` and a generated password shown once; only a scrypt hash (`scrypt$N$r$p$salt$hash`) is stored. The user name is compared in constant time, 10 failures from one client lock that client for 15 minutes (an IPv6 /64 counts as one client; the failure table is capped at 5000 entries), the password is verified with asynchronous scrypt so a flood cannot block the event loop (a verified header is cached by its hash for at most 10 seconds), and a basic mode without a stored hash answers 401 (fail closed). Responses are `private, no-store` in basic mode and `public, max-age=300` in public mode.
- The mode is global to the portal: if any Bizenly application is set to `basic`, every visitor needs the password, and the hash of any such application is accepted. Use Basic over TLS only (the site is TLS-only).
- Package downloads, the prompt and the documentation pages in the panel need the owner session and are audited (`bizenly.package.downloaded`, `bizenly.prompt.generated`).

### 17.9 Other controls

- Call metadata (`module`, `entityType`, `entityId`, `initiatedBy`, `correlationId` and up to 10 custom keys, string values of at most 128 characters) is untrusted data: stored and echoed, never used for ownership, permissions or routing.
- Owner CSV export of DIDs prefixes cells that start with `=`, `+`, `-` or `@`.
- Every write of the integration is audited with the actor type (`application`, `owner` or `system`); step-up is required for entitlements, workstation create, reactivate and decommission, DID assign, release, transfer, replace, force-available and retire, provider status, sharing, documentation access, and application security changes.
- Webhooks registered by an application are re-checked for the life of the endpoint: when the owner removes the host or switches self-service off, the `webhooks.policy` scheduler job disables them within a minute, and `test` and `redeliver` answer `403 webhook_host_not_allowed`. `POST sync/resync` needs `workstations:manage`.
- No secret is in the code, the logs, the generated documentation or the package.

### 17.10 Residual risks and limits

- The documentation portal mode is global, not per application.
- The Live Calls and WhatsApp SIP pages of the Bizenly panel list only the application's own data, but their control actions still call the owner-wide routes (`/admin/v1/calls/:id/*`, `/meta/connections/:id`), which check no application. This is acceptable only because the panel is owner-only; the WhatsApp page also still receives the server-wide Meta overview in the browser.
- Policy refusals in DID health are recognised from stored end reasons and hangup texts; a new unlisted refusal text would still be counted as an operator failure.
- The cross-workstation pool check of channels is exact within the one API process (single-server design); each workstation's own limit is guarded in the database.
- API log rows can be dropped under database failure; the audit log is the record of writes.
- DID health recovery after a successful call can take up to 5 minutes (the evaluation tick).
- A DID replacement whose routing copy fails definitively gives the unused new number back, but only while it is still that workstation's and carries no call (no dedicated test). Once the routing was copied the workstation runs on the new number, so a later failure (the old number could not be released) never takes it away: the operation fails with both numbers assigned and a person decides. An infrastructure error leaves the operation `waiting` for the scheduler to retry.
- Nothing in this section has been exercised against a real Bizenly deployment; run the security specs of [TESTING.md](TESTING.md) and the live checks before relying on it.

## 18. Release trust and the one-command install (release 0.9.1, INS-14, ADR-141)

`curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash` downloads a release and runs its installer as root. This section states what protects that and what it does not.

**Signed release.** The manifest `release-manifest.json` carries the archive size and SHA-256, `installerSha256` and `bundleManifestSha256`; its Ed25519 signature is `release-manifest.json.sig`. The installer takes the public key from the release, requires its fingerprint (SHA-256 of the DER form) to equal the expected one, verifies the signature, then checks the archive size and SHA-256, the SHA-256 of `install.sh` and of `release/MANIFEST`, and refuses an archive with paths outside `betazen-sip-<version>/`, `..`, links or special files. The expected fingerprint is, in this order: `--key-sha256`; the key the server already pins (`/etc/betazen-sip/release-signing.pub`); `RELEASE_KEY_SHA256` built into `install.sh`, which is `572c63a5982eccdab1fd3c8c1d4fe33071c9958c484841dc2cf88f1640ab522a` (public key: `release-signing.pub` in the repository root). The key is pinned on a first install, and the bundled installer verifies the chain once more. A server that pins a key refuses an unsigned release and a release signed by another key. `--key-sha256` lets the owner type the fingerprint by hand from a source other than this repository; with a pinned key it must equal the pin.

**Unsigned release (the state until the secret exists).** The workflow signs only when the repository secret `RELEASE_SIGNING_KEY` is set; **until the owner adds it, every release is unsigned**. An unsigned release is accepted on a server that pins no key, after a warning, and is then checked by SHA-256 only. The manifest and the archive come from the same place, so this is only as trustworthy as GitHub and the HTTPS connection to it: whoever can change a release on GitHub (for example with a stolen repository token) can have a root script run on a new server. `--require-signature` and `--key-sha256` refuse it. Once a signed release pinned a key on a server, unsigned releases are refused there.

**The first line is trusted transport.** In `curl ... | sudo bash` the script that does the verifying is itself fetched over HTTPS from `raw.githubusercontent.com` and runs before any check. Nothing in the repository can make that step safe, and the built-in fingerprint is part of the same script. To reduce the trust: download the file, read it (`curl -fsSLo install.sh <url>; less install.sh; sudo bash install.sh`), and, for a signed release, compare the fingerprint with a value you hold from another source and pass it as `--key-sha256`.

**The private key** (Ed25519, PEM) was generated on the owner's workstation and is kept outside the repository. It must exist only on that workstation (keep an offline copy) and, once added, as the GitHub Actions secret `RELEASE_SIGNING_KEY`. Anyone who can change the workflow on `main` or read the secret can sign. Protect the repository (branch protection, two-factor authentication). The workflow writes the key to a mode 0600 file in the runner's temporary directory and deletes it after signing. Rotation, and what a server that pinned the old key must do: [DEPLOYMENT.md](DEPLOYMENT.md) section 13. The panel can never set or change the pinned key (section 8 and Phase 12 control 6).

**Other controls of the online mode.** It needs root. The bundle goes to `/root/betazen-sip-<version>` (mode 0700); an existing directory is replaced only if this installer created it (`.bootstrap-verified`), a symbolic link is refused. Redirects are limited to HTTPS (five at most) and each download has a maximum size. An installation is never replaced by an older release. A second installer run, or a detached run in progress, blocks a new one. Nothing from the download is executed before verification.

**How the workflow protects the key.** The release workflow has two jobs. `build` runs `npm ci` and the build with a read-only token and no secret; `publish` starts from a fresh checkout, runs no npm, and is the only job that sees `RELEASE_SIGNING_KEY`, so code that arrives through a dependency never runs next to the key. `publish` runs in the GitHub environment `release`: keep the secret there and limit that environment to the `main` branch, otherwise anybody with write access can read a repository secret from a workflow on a branch of their own. A manual start of the workflow is accepted from `main` only. What a compromised dependency can still do is change what gets built, and therefore what gets signed: signing proves the release came from this workflow, not that its dependencies were clean (the lockfile and `npm ci --ignore-scripts` on the server limit that).

**Further checks in the online mode.** The newest release is refused when it is older than `ONLINE_MIN_RELEASE` in `install.sh` (an old, validly signed release cannot be handed to new servers as "the newest"). `RELEASE_KEY` in a `--config` file counts as the expected key and makes a signature mandatory. The bundle is unpacked and checked in a staging directory and moved into place only after every check. One online run at a time (`/run/betazen-sip-online.lock`).

**Limits.** Releases from GitHub are not reproducible builds; a signature proves who signed, not that the code is free of defects. The Update Center does not read GitHub Releases yet, so the pinned-key check there applies to a mirror. Nothing here has been run on a real server; the checks are covered by `online-install.spec.ts` and `scripts/test-online-install.sh` against a fake release, and the signed path has never run against a real release: the first one, `v0.9.1`, is unsigned (see [TESTING.md](TESTING.md)).
