# BetaZen SIP Controller: Architecture

Source of truth: `BetaZen_SIP_Controller_Master_Blueprint_v2.md` (sections 29–43 override earlier wording).
This document records the architecture as built, the decisions taken where the blueprint is ambiguous or
self-contradictory, and the security boundaries. Status of each requirement lives in
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

## 1. Phase 1 audit of the existing project (2026-12-09)

| Item found | Assessment | Action |
|---|---|---|
| `BetaZen_SIP_Controller_Master_Blueprint_v2.md` | Authoritative spec, 43 sections. | Kept. Read in full. |
| `install-asterisk.sh` | Earlier one-shot prototype. Installs Ubuntu's Asterisk **20.6** (blueprint requires 22 LTS), binds SIP to `0.0.0.0:5060`, opens 5060/udp to the world, runs an unconditional `apt upgrade` and enables ufw **without detecting existing workloads**. When it was run on a shared server it restarted that server's Docker stack and blocked its WebRTC ports. | Kept unchanged as a historical prototype, but **not used**. It is superseded by `install.sh` (Phase 4), whose preflight must detect existing services, ports and containers and refuse to continue on a conflict (blueprint §8 stage 1, §36). |
| Source code, migrations, tests | None. | Project initialized from scratch. |

Security issues inherited: none in code. The prototype script's behavior is recorded above so the installer does not repeat it.

## 2. Target environment

- One Ubuntu 24.04 LTS server (current test server: 8 vCPU, 31 GB RAM, 400 GB disk, IPv4 + IPv6, KVM).
- The blueprint's production target is 16 vCPU / 64 GB. Capacity limits are enforced from measurement (§4, §41.14), not advertised.
- No Kubernetes, no second SIP node, no cluster dependencies. `nodeId = primary-node` everywhere for forward compatibility (§27).

## 3. Process layout on the server

```text
                 ┌────────────────────── Nginx (TLS) ──────────────────────┐
 internet ──443──┤ sip-api / rtc / sip-events  → 127.0.0.1:3000 (public API)│
 VPN only ──443──┤ sip-admin                   → 127.0.0.1:3001 (admin API) │
                 └──────────────────────────────────────────────────────────┘
   apps/api (NestJS, user betazen-api)
     ├─ PublicAppModule  :3000  /v1/*        (application clients, scoped tokens)
     └─ AdminAppModule   :3001  /admin/v1/*  (single owner, MFA sessions)
          │ durable job (privileged_jobs collection, output recorded)
          ▼
   betazen-agent (apps/api/dist/agent/main.js, user betazen-agent)
          │   ← Unix socket /run/betazen-sip/agent.sock (0660, group betazen-api)
          │ typed allowlisted operations only (apps/api/src/agent/ops.ts)
          ▼ sudo → one root-owned helper: /usr/lib/betazen-sip/helpers/bz-helper (deploy/bz-helper)
   Asterisk 22 (systemd) · WireGuard · nftables/ufw · certbot · coturn · MongoDB · Redis

   apps/call-runtime (ARI state machine, loopback ARI 8088)
   apps/ai-media (Python FastAPI, 127.0.0.1:8000)
```

### WebRTC and the incoming-call path (release 0.7.0, ADR-29 to ADR-34)

```text
 browser / mobile app
   | wss://<sip-api host or server IP>/rtc/ws        (TLS by nginx, existing certificate)
   v
 nginx :443  location = /rtc/ws  ->  http://127.0.0.1:8088/ws   (Asterisk WebSocket transport; /ari is never proxied)

 media (DTLS-SRTP, ICE):
   client --UDP/TCP 3478 or TLS 5349--> coturn (listens on the public IPv4 only)
        relay ports (NOT open in ufw), peers limited to this server's public IPv4;
        nftables: relay source ports may only send to udp 10000-20000 (Asterisk RTP)
        --> Asterisk RTP (ICE host candidate = the public IPv4 only)

 incoming call (voice account in "claim" mode):
   caller --> Stasis (CallRuntime) --> ring session --> webhook call.ringing --> application backend --> push
   device accepts --> backend POST /v1/calls/{id}/answer --> MediaSession (join token + TURN credentials)
   device INVITE sip:bzjoin@<domain> over WSS, header X-BZ-Join --> bridged into the ORIGINAL call session
```

### Why two HTTP listeners in one API process

The admin API and the public application API are separate Nest application roots, each with its own
port and module tree. Admin controllers are **not mounted** on the public listener at all, so a routing
or guard mistake cannot expose `/admin/v1` to application clients (§19, §40, acceptance §41.8). Nginx
proxies only `sip-admin` to `:3001`, and that vhost is restricted to the management VPN.

## 4. Decisions

| ID | Decision | Reason |
|---|---|---|
| ADR-01 | Monorepo with **npm workspaces**. | pnpm is not installed on the build host. npm needs no extra bootstrap, which matters for the installer. |
| ADR-02 | Frontend lives in `apps/admin-web/src/features/<feature>`. | §9 says `apps/admin-web` but §42 says `web-admin/src/features`. Both are satisfied by keeping §9's app path and §42's feature folders. |
| ADR-03 | **Asterisk 22 LTS built from the official source tarball**, pinned version + checksum. | Ubuntu 24.04 ships Asterisk 20.6 (verified on a real 24.04 host). §5 says "do not assume Ubuntu default Asterisk package is version 22". |
| ADR-04 | *Superseded by ADR-16.* (Was: plain SQL migrations for PostgreSQL, PGlite in tests.) | — |
| ADR-05 | API tests use Jest + ts-jest. Frontend tests use Vitest. | NestJS DI depends on `emitDecoratorMetadata`, which esbuild-based runners do not emit. |
| ADR-06 | Privileged agent runs as **non-root** `betazen-agent`. Root actions go through `sudo` to a fixed allowlist of root-owned helper scripts with validated arguments. | §22: "Do not run Node/Python as root"; "minimal sudo/systemd privileges". |
| ADR-07 | Owner sessions are opaque random tokens in HttpOnly + Secure + SameSite=Strict cookies, stored only as SHA-256 hashes. 15-minute idle timeout, 8-hour absolute limit. CSRF uses a synchronizer token. | §22. Revocation is immediate, and a database leak does not leak usable sessions. |
| ADR-08 | MFA = email OTP **and** TOTP on every new login. WebAuthn is added as an alternative second factor in Phase 13. | §22: "email OTP every new admin login plus independent TOTP or WebAuthn". TOTP is delivered first because it has no browser/domain prerequisites during bootstrap. |
| ADR-09 | Secrets are encrypted with AES-256-GCM using a 32-byte master key at `/etc/betazen-sip/master.key` (0400). Each stored version keeps its key version, nonce, ciphertext and tag; the AAD binds a ciphertext to its secret id and version, so a value copied to another secret fails to decrypt. | §22, §40: "Secret values stored separately encrypted". Key version enables rotation. |
| ADR-10 | Kamailio and RTPengine are **not installed by default**. Templates are kept under `telephony/kamailio` and `telephony/rtpengine` for the optional gateway profile. | §5: optional, "only when needed". |
| ADR-11 | Desired configuration (`config_versions`) and observed runtime state (`configuration_drift`, `diagnostic_runs`) are stored separately. | §37, §40. |
| ADR-12 | Every privileged change is a durable `privileged_jobs` row. The agent re-validates operation, parameters and revision independently of the API. | §37: the agent must not trust the API blindly. |
| ADR-13 | **Owner decision (2026-12-09), a deviation from §22 "admin VPN-only":** until the management VPN and a domain exist, the admin panel is the default HTTPS site on the server IP and is reachable from the internet. It uses a self-signed certificate (fingerprint printed on the console). Compensating controls: no public registration; console-token enrollment; password + possession factor (console code, later email OTP) + TOTP on every login; per-IP and global lockout; Nginx + API rate limits; `__Host-` SameSite=Strict cookies; CSRF token; JSON-only mutations; strict CSP; hash-chained audit. Plain HTTP only redirects. | The owner asked for the panel to open by default on the IP and chose "HTTPS on IP, open + MFA". SEC-10 stays BLOCKED until the VPN exists. |
| ADR-14 | **NestJS 11** (not 12) and CommonJS output for the API. | NestJS 12 is ESM-only and breaks Jest/ts-jest (CJS). Revisit when the test runner moves to ESM. |
| ADR-16 | **Owner decision (2026-12-09): MongoDB is the system of record** (replaces PostgreSQL). MongoDB 8.0 from the official repository (signing key pinned by fingerprint). The installer either installs it **locally** (loopback only, authentication, keyfile, single-node replica set `rs0`) or connects to a **remote** MongoDB (7.0+, replica set or sharded, TLS required off-loopback; URI from a file, env or hidden prompt, never argv). Multi-document transactions are used for every flow that must commit atomically. Schema = versioned, idempotent TypeScript migrations (`apps/api/src/database/migrations.ts`): collections with `$jsonSchema` validators and unique indexes (singleton owner, token hashes). Three database users on a local install: `bz_root` (break-glass, root-only file), `betazen_admin` (dbOwner, used only by the installer/CLI for migrations), `betazen_api` (role `betazenApp`: find/insert/update/remove on named collections, **find+insert only on `audit_logs`**, find only on `schema_migrations`, no DDL). The service checks the schema is current at start-up and never migrates itself in production. Tests run on a real `mongod` 8.0 replica set (mongodb-memory-server), including an authenticated instance that proves the role limits. A v0.2 PostgreSQL installation is imported once by the installer (owner, MFA, vault, recovery codes, audit chain verified before writing); PostgreSQL is then stopped, not purged. | The owner asked for MongoDB, with both a local install option and a remote connection option. |
| ADR-17 | **Privileged agent v1** (v0.4.0): a Node process (`apps/api/src/agent`) shipped in the API release, running as `betazen-agent`, one job at a time. The request names an operation from `ops.ts` (`domains.activate`, `domains.deactivate`, `tls.status`); the agent re-parses the parameters with the same strict zod schemas and maps them to fixed argv for `bz-helper` (`tls-issue`, `web-apply`, `web-reset`, `tls-status`), which validates them a third time. Output is streamed line by line into the job record. Only one unfinished job can exist (partial unique index on `active_lock`); jobs left running by an API restart are marked failed at start-up. The agent unit is deliberately not sandboxed with `NoNewPrivileges`/`ProtectSystem`, because its sudo child must write `/etc/nginx` and `/etc/letsencrypt`. | §37/ADR-06/ADR-12 made concrete. The smallest operation set that delivers the domain and certificate wizard; new operations are added to the catalogue and helper together. |
| ADR-18 | **TLS for hostnames uses Let's Encrypt HTTP-01 (webroot `/var/www/betazen-acme`)**, with separate staging and production lineages (`betazen-domains-staging`, `betazen-domains`), `--keep-until-expiring`, ECDSA P-256, and renewal through `certbot.timer` with an nginx reload hook. Issuance requires the hostname's DNS to be verified first. The helper checks the challenge path locally before contacting Let's Encrypt, and checks the served certificate with SNI after the reload. HSTS is sent only with a production certificate. | §7 prefers DNS-01, but DNS-01 needs a DNS provider token, which the owner has not supplied. HTTP-01 works with any provider. DNS-01 arrives with the Cloudflare/PowerDNS adapters (DNS-03). |
| ADR-19 | **Application credentials**: `client_id` `bzc_…`; the `client_secret` `bzs_…` is shown once and stored only as HMAC-SHA256 under a key derived from the master keyring, so a database copy cannot be used to brute-force secrets offline. Tokens are `bzt_…`, last one hour, are stored hashed, and are deleted on revoke, disable or scope change. **Webhooks**: the signing secret is kept in the encrypted vault; `X-BetaZen-Signature: v1=HMAC-SHA256(secret, "<ts>.<raw body>")`. Outbound delivery accepts https only, resolves the name itself, refuses any non-public address and connects to the address it checked (no DNS rebinding), follows no redirects, and times out after 10 s. | §16, §20. |
| ADR-15 | Frontend end-to-end tests use **Playwright** against a harness that serves the built SPA with the production CSP. The same suite runs against the real server (`E2E_BASE_URL`). Console tokens are fetched with `betazen-sip` over SSH. | Tests the real browser under the real CSP, rather than component tests in jsdom (updates ADR-05 for the frontend). |
| ADR-20 | **Call runtime inside the API process, with outbound failing closed.** `CallRuntime` connects to Asterisk's ARI on loopback (Stasis app `bz-calls`) from the betazen-api process, only when `BETAZEN_CALL_RUNTIME=on`, so a second process cannot take over the app. The setting `calls.runtime_mode` is `controlled` (default; the dialplan sends calls to Stasis) or `direct` (the generated Asterisk configuration is byte-identical to Phase 6, the owner's escape hatch). Inbound and internal calls fall back to a direct `Dial()` when Stasis is unavailable; outbound calls are refused (cause 34) when the runtime is down, when the kill switch is set, or when the CPS or active-call limit is reached. External dial strings come only from arguments written by the validated dialplan and are re-checked against the database. | A runtime that is down must never become a toll-fraud path. Running in the API process avoids a new service, and the escape hatch keeps calls working if the runtime is unwanted. |
| ADR-21 | **CDR through `cdr_custom` CSV, ingested by tailing.** Asterisk writes a versioned 20-field CSV (`/var/lib/betazen-cdr/betazen.csv`); the API tails it every 15 s, keeps `{inode, offset}` in settings, skips a partial last line and caps line length. Each row is stored with `_id` = sha256 of the raw line, so re-ingestion is idempotent, and is linked to a call session by channel id. Rotation is handled by finishing the rotated file first. | No AMI or database backend is needed on the Asterisk side, no data is lost across API restarts, and ingestion cannot create duplicates. |
| ADR-22 | **Recordings stay in Asterisk's own spool and are reached only through ARI.** Mixed bridge recordings are written to `/var/spool/asterisk/recording` (owned by asterisk, mode 0750). The API never reads that directory: playback is proxied through ARI, deletion uses ARI, and sha256 and size are computed from the ARI stream. Playback needs step-up and returns a short-lived URL (`/admin/v1/recordings/:id/audio?t=...`) whose token is bound to the session and the recording (5 minutes); the response is `no-store`, `audio/wav`, `nosniff`, and at most 2 downloads run at once per session. A recording that requires the consent announcement is refused when the announcement sound is missing. | There is no public or shared directory to leak, and every access is audited. Encryption at rest is a known gap (Phase 12). |
| ADR-23 | **Transactional outbox in MongoDB, delivered by an in-process worker with leases** (release 0.6.0; replaces the "PostgreSQL outbox + BullMQ" plan). `CallRuntime.logEvent` writes the `call_events` row and the `event_outbox` and `webhook_dispatches` rows in one Mongo transaction; a duplicate key aborts all of it, so each runtime event is published once. The per-application sequence is the counter `webhook_seq:<appId>`, incremented in that transaction, so sequences are gap-free and in commit order. The worker claims dispatches with `findOneAndUpdate` leases (60 s), counts the attempt at claim, fences completion on the lease owner, and retries 15 times with equal-jitter backoff (10 s base, 1 h cap, `Retry-After` honoured). | ADR-16 made Mongo the system of record and BullMQ is not installed. With one server and one API process, database leases are restart-safe and add no dependency. |
| ADR-24 | **Envelope v1 and signature v1 are kept** (`eventId, event, timestamp, schemaVersion, sequence, applicationId, tenantId, data`; `v1=HMAC-SHA256(secret, ts.body)`). Secret rotation overlap: `X-BetaZen-Signature` always carries the newest secret, and `X-BetaZen-Signature-Previous` carries the old one until the overlap ends (0 to 168 h). | Receivers built on v0.4 keep working. Two values in one header would break receivers that compare the whole header. |
| ADR-25 | **Per-application rate limits are an in-memory token bucket; usage is durable.** Counters for requests, webhooks and WebSocket events are buffered at most 10 s and flushed with `$inc` upserts; call counters are written in the transaction of the final call event (exactly once). Redis is not used. The limiter sits behind an interface so it can be replaced. | One API process serves `/v1` (ADR-20), so in-memory limits are exact. Buckets reset on a restart, which is documented. |
| ADR-26 | **A voice account is a SIP endpoint owned by an application.** `voice_accounts` links a tenant to a `sip_endpoints` row that has `app_id`. Asterisk changes still go through the owner's apply job: an account is `pending_apply` until an applied revision contains it. Auto-apply is an owner opt-in (default off, 30 s debounce). Ownership is stamped on the call session when it is created (`app_id`, `tenant_id`, `voice_account_id`) and every `/v1` query filters by it; an originate pre-assigns the session id (`bz-o-<uuid>`) so `POST /v1/calls` returns the final `callId`. | Applications never get infrastructure power, nothing is reported as working before Asterisk has it, and tenant isolation is one indexed equality check that cannot come from a request body. |
| ADR-27 | **WebSocket `/v1/events` on the public listener** with the `ws` library (moved to runtime dependencies; already in the lockfile, no dependencies of its own). Auth before the upgrade (`Authorization: Bearer` or subprotocol `bz.bearer.<token>`), a resume cursor on `sequence`, reads from the database (never from memory), backpressure and close codes 4400/4401/4409/4429, token re-check every 30 s. nginx forwards the upgrade at `/v1/events`. | Node has no WebSocket server; RFC 6455 by hand is riskier. |
| ADR-28 | **OpenAPI 3.1 is generated from the zod schemas the controllers parse with**, through one route registry that also supplies the enforced scope. The TypeScript and Dart SDK types are generated from that document, and a drift test fails when they are stale. The document is served at `/v1/openapi.json` and to the panel at `/admin/v1/api-docs/openapi.json`. | The contract cannot diverge from the implementation. |
| ADR-29 | **WebSocket signalling through nginx 443**: `location = /rtc/ws` proxies to Asterisk's loopback HTTP server `/ws` (PJSIP `transport-ws`). No port 8089. ARI on the same loopback port is never proxied. Asterisk sees 127.0.0.1 as the client address for WSS, so fail2ban cannot ban by IP there; nginx `limit_req`/`limit_conn` and strong random voice-account passwords bound abuse. | One public TLS port, one certificate, no new exposed service. |
| ADR-30 | **Media: ICE host candidate = the public IPv4 only; the RTP range stays closed to the internet.** coturn on the same host relays only to the server's own public IPv4, and nftables (`meta skuid turnserver`) limits relay traffic to Asterisk's RTP ports. coturn refuses every private, loopback, link-local, CGNAT and multicast peer (`denied-peer-ip`). The relay port range is never opened in ufw. TURN REST credentials (HMAC-SHA1, `use-auth-secret`), default lifetime 4 h because coturn re-validates on Refresh. Servers whose public IPv4 is not on an interface (1:1 NAT) are unsupported in 0.7 and keep WebRTC off. | TURN cannot become an open relay or a path to internal services. |
| ADR-31 | **The TURN shared secret lives in `runtime.env`** (root:betazen-api 0640), like the ARI password, not in the SecretVault: coturn, a root-started system service, needs it in plaintext in its own configuration. Rotation: `install.sh --rotate-turn-secret`. | The secret has to be readable by a process that cannot open the vault. |
| ADR-32 | **Incoming calls use a pull-to-join claim.** One call session; ring row `_id` = callId; an atomic claim; a one-time `X-BZ-Join` token (SHA-256 at rest) presented in an INVITE to `bzjoin` that is authenticated as the claimed voice account. No SIP-level fan-out, works for WebRTC and SIP softphones, selected per voice account (`incomingMode: claim`). | One original session for CDR, recording and events; exactly one winner; push delivery is never assumed (timeouts and fallback). |
| ADR-33 | **Push: the application backend pushes by default** (`call.ringing` with `ring`). Optional direct FCM HTTP v1 / APNs VoIP with owner-provided per-application credentials in the vault; payloads carry ids only; no VoIP push for cancellation. | Applications own their employee routing and push credentials; the optional path needs credentials only the owner has (BLOCKED live). |
| ADR-34 | **The panel softphone uses SIP.js** (MIT, no runtime dependencies), loaded on demand, pinned to 0.21.2. CSP `connect-src 'self' wss://$host`; `Permissions-Policy microphone=(self)`. | Mature parser and dialog layer, supports extra headers; other pages do not ship it. |

## 5. Security boundaries (summary)

1. **Internet → public API**: scoped OAuth2 client-credential tokens. Tenant identity is derived from the authenticated client mapping, never from the request body (§16).
2. **VPN → admin API**: single owner, Argon2id password, email OTP + TOTP, step-up re-auth for critical actions.
3. **Admin API → agent**: Unix socket; only the `betazen-api` group can connect (0660 socket in a setgid 2750 directory). Typed operations from a fixed catalogue, strict schemas, no shell (ADR-17). A per-job HMAC between API and agent is planned with the Configuration Center (AGT-01).
4. **Agent → root**: sudoers allows exactly one command for exactly one user (`betazen-agent` → `bz-helper`). The helper re-validates every argument. The installer health check proves both that the helper runs and that `sudo /usr/bin/id` is refused.
5. **Never public**: MongoDB 27017 (local install), Redis 6379, ARI 8088, AMI 5038, agent socket. These are enforced by binding addresses **and** firewall, and checked by the diagnostics center.

Details: [SECURITY.md](SECURITY.md).

## 6. Data

MongoDB is the system of record (owner, sessions, vault, audit, and later billing, CDR, jobs, outbox), see ADR-16. Every multi-document change runs in a transaction, and every "check then consume" step (tokens, OTPs, TOTP steps, recovery codes, sign-in challenges) is a single conditional update, so concurrent requests cannot both succeed. The audit chain head is a document updated inside each append transaction, which serializes appends. Redis is installed but not used by the API in 0.6: webhook delivery uses the MongoDB outbox (ADR-23) and per-application rate limits are held in memory (ADR-25). It stays available for a future multi-process deployment. All timestamps are stored in UTC. Schema: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).
