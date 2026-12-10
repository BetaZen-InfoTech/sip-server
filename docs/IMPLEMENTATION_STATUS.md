# Implementation Status and Requirement Tracker

Persistent tracker required by the Master Development Instruction §15. Every requirement from
`BetaZen_SIP_Controller_Master_Blueprint_v2.md` has an ID, so code, tests and commits can refer to it.

**Statuses:** NOT STARTED · IN PROGRESS · IMPLEMENTED (code exists) · TESTED (automated tests pass) ·
VERIFIED (tested against the real acceptance criteria on a real server/provider) · BLOCKED (needs an
external input that is listed).

A row is never marked VERIFIED from unit tests alone. "Ext / blockers" lists what only the owner or a
third party can provide.

Last updated: 2026-12-09 (v0.4.0: domains and DNS verification, Let's Encrypt through the privileged agent, applications with OAuth client credentials, signed webhooks, `/v1` basics, integration guides; deployed and checked on the real server. v0.4.1: fixes found by running the full browser suite inside the real service sandbox: Domains page 500, blank panel on job logs; installer self-test in the sandbox. v0.4.2: DNS records listed before saving, CAA check, certificate readiness from the authoritative name servers, IP change resets DNS verdicts. v0.5.0: Phase 6 SIP core: endpoints, trunks, DIDs, Asterisk configuration apply with rollback, SIP/RTP firewall. v0.5.1: whole-product audit (48 confirmed findings, 40 fixed), browser suite on Chrome, Firefox, Safari, Android and iPhone screen sizes, live SIP test on the real server).

## Phase summary

| Phase | Scope | Status |
|---|---|---|
| 1 | Audit, architecture, requirement matrix, tracker | IMPLEMENTED |
| 2 | Foundation, database, security architecture | IN PROGRESS |
| 3 | Frontend and backend core | IN PROGRESS (admin API + panel, privileged agent, job runner) |
| 4 | Online installer and server management | IN PROGRESS (installer 0.4.0: infrastructure, MongoDB, application, agent, ACME webroot) |
| 5 | DNS, SSL, networking, VPN, hardware wizard | IN PROGRESS (domains, DNS verification, Let's Encrypt done; VPN and hardware pending) |
| 6 | SIP infrastructure, operator management | IN PROGRESS (endpoints, trunks, DIDs, Asterisk apply with rollback, SIP firewall; live trunk test blocked on a carrier) |
| 7 | Call control, DID, channels, recording, conference | TESTED (unit, HTTP and browser tests; live run 31 of 31 on the dev server in 0.5.3). Open: attended transfer, park, queues, recordings not encrypted at rest |
| 8 | API gateway, application integration, webhooks | IMPLEMENTED in release 0.6.0 (tenants, voice accounts, DID allocation, policy/quotas, `/v1` calls, OpenAPI, idempotency, rate limits, usage, outbox + worker + dead letters + replay, rotation overlap, WebSocket events, SDKs, panel tabs and API reference). Automated tests written; the integration run and the live checks on the dev server decide TESTED/VERIFIED. Real Bizenly/WAapi backends and Meta stay BLOCKED |
| 9 | WebRTC and mobile incoming calls | IN PROGRESS in release 0.7.0: WebRTC media (coturn, WSS), ring sessions with an atomic claim, devices, optional direct push, panel pages, Flutter sample and guide are IMPLEMENTED; automated tests written; nothing is TESTED or VERIFIED until the full run and the live checks (TESTING.md). Live push and real-device calls are BLOCKED on the owner's Firebase and Apple credentials and phones |
| 10 | IVR, AI calling, voice translation | IN PROGRESS (branch `phase10`, base release 0.6.1): the panel (IVR, AI providers, AI agents, Translation, AI sessions & usage, call controls, application AI policy, guide), the design and the documentation are written, and the panel type-checks and builds. The API, runtime hooks, media engine and migration `0008_ai_ivr` are built by other builders and are marked IN PROGRESS until the integration run. Nothing is VERIFIED: it needs the live checks in TESTING.md with real provider keys. See [AI_INTEGRATION.md](AI_INTEGRATION.md) |
| 11 | Bizenly, WAapi, official Meta | IN PROGRESS (application kinds and guides; live adapters pending) |
| 12 | Monitoring, billing, backup, recovery | NOT STARTED |
| 13 | Security hardening, testing, performance | NOT STARTED |
| 14 | Documentation, production readiness | NOT STARTED |

## Requirement matrix

### FND — Foundation

| ID | Requirement (§) | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| FND-01 | Monorepo layout per §9/§42 | 2 | IN PROGRESS | `package.json` workspaces `apps/api`, `apps/admin-web`; `e2e/`, `scripts/` | — | — | `packages/*`, `apps/agent` pending |
| FND-02 | Phase 1 audit + architecture decisions | 1 | IMPLEMENTED | `docs/ARCHITECTURE.md` | n/a | n/a | — |
| FND-03 | Requirement tracker (this file) | 1 | IMPLEMENTED | `docs/IMPLEMENTATION_STATUS.md` | n/a | n/a | — |
| FND-04 | `.env.example` without secrets (§25) | 2 | NOT STARTED | | | | — |
| FND-05 | Pinned versions + lockfile (§5) | 2 | IMPLEMENTED | `package-lock.json` | — | — | — |
| FND-06 | Structured logging with secret redaction + rotation (§5, §23) | 2 | NOT STARTED | | | | — |
| FND-07 | CI: lint, typecheck, unit/integration tests | 2 | NOT STARTED | | | | GitHub Actions on `BetaZen-InfoTech/sip-server` |
| FND-08 | `nodeId=primary-node` everywhere (§27) | 2 | NOT STARTED | | | | — |

### DB — Database (§21, §40)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| DB-01 | Migration runner (ordered, idempotent, lease-locked, refuses newer DB; service only checks schema in production) | 2 | TESTED | `apps/api/src/database/migrator.ts`, `migrations.ts`, `mongo.ts` | `test/database/migrator.spec.ts` (real mongod replica set) | concurrent runners, failed migration not recorded | ADR-16 (MongoDB) |
| DB-02 | Security/owner collections: owner_account, admin_sessions, auth/otp challenges, recovery_codes, audit_logs, secrets, server_settings | 2 | TESTED | `apps/api/src/database/migrations.ts` (0001) | migrator + auth + storage specs | $jsonSchema validators, unique singleton owner, service role find+insert only on audit_logs | — |
| DB-03 | Setup/ops tables §40 (setup_steps, privileged_jobs, job_events, generated_artifacts, config versions/drift, diagnostic_runs, release_manifests, runbook_versions, recovery_checks) | 2–5 | NOT STARTED | | | | — |
| DB-04 | Network/hardware tables §40 (hardware_devices/ports, cable_links, network_interfaces, ip_allocations, vlan_profiles, route_plans, vpn_peers, dns_zones/records, certificate_deployments) | 5 | NOT STARTED | | | | — |
| DB-05 | Telephony tables §21 (operators, trunks, did_numbers, did_assignments, channel_pools/reservations, sip_endpoints) | 6 | IN PROGRESS | migration `0003_sip_core`: `sip_endpoints`, `sip_trunks`, `did_numbers`, `config_versions` | migration + service specs | least-privilege role covers new collections | assignments, channel pools |
| DB-06 | Call tables §21 (call_sessions, call_events, recordings, cdr_records; legs are embedded in the session; bridges, conferences and consent are fields of these) | 7 | TESTED | migration `0005_calls`: `call_sessions`, `call_events` (insert-only for the service role, 180-day TTL), `recordings`, `cdr_records`, seeded `calls.*`, `recording.policy`, `cdr.cursor` settings | migrator spec (idempotent, role limits); Live (0.5.3): sessions, events and CDR rows written by the real runtime. | validators + unique indexes (`a_channel_id`, recording name, CDR id = sha256 of the line) | `recording_tracks`, `conferences` as separate tables are not created (deferred) |
| DB-07 | App/tenant tables §21 (applications, api_clients, api_scopes, tenants, voice_accounts, tenant_mappings, meta_accounts, webhook_endpoints, event_outbox, webhook_deliveries, devices) | 8 | IMPLEMENTED | migration `0002` (applications, app_credentials, app_access_tokens, webhook_endpoints, webhook_deliveries) and `0006_app_integration` (tenants, voice_accounts, did_allocations, app_policies, call_requests, usage_daily, idempotency_keys, event_outbox, webhook_dispatches); `docs/DATABASE_SCHEMA.md` | migrator spec (0006 idempotent, service role cannot update `event_outbox`) | `$jsonSchema` validators; secrets hashed or in the vault; `event_outbox` insert-only for the service role | `devices` (Phase 9), `meta_accounts` (Phase 11) |
| DB-08 | AI tables §21 (ivr_flows/versions, ai_providers, ai_agents, ai_sessions, translation_sessions, transcripts, segments, summaries) | 10 | IN PROGRESS | migration `0008_ai_ivr` (16 collections, insert-only versions, TTL retention); `docs/DATABASE_SCHEMA.md` | `test/database/migration-0008.spec.ts` (written by the migration builder, run pending) | validators, insert-only role for `ivr_versions`, `ai_agent_versions` | Integration run decides IMPLEMENTED/TESTED |
| DB-09 | Billing tables §21 (rate_cards, usage_records, usage_ledger) with decimal money, idempotent ledger | 12 | NOT STARTED | | | | No fabricated provider rates |
| DB-10 | `docs/DATABASE_SCHEMA.md` generated/maintained | 2+ | IMPLEMENTED | `docs/DATABASE_SCHEMA.md` (every collection of 0001-0006 with fields, indexes, TTLs, role limits), written by hand from the migrations | — | — | Not generated; must be updated with each migration |

### SEC — Security (§22, Instruction §11)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| SEC-01 | Single owner account, no public registration | 2 | TESTED | `0001` singleton constraint; `owner-auth.service.ts` | migrator + auth specs | reviewed | — |
| SEC-02 | Argon2id password hashing, strength policy | 2 | TESTED | `src/security/password.ts` | `primitives.spec.ts` | Argon2id m=64MiB t=3 | — |
| SEC-03 | Email OTP: CSPRNG, keyed hash, single use, 3 min, 5 attempts, 60 s resend cooldown | 2 | TESTED | `owner-auth.service.ts` (OTP logic) | `owner-auth.spec.ts` | HMAC-hashed, 3 min, 5 attempts, 60 s cooldown | SMTP credentials (owner) |
| SEC-04 | TOTP enrollment + verification (RFC 6238), replay protection | 2 | TESTED | `src/security/totp.ts` | RFC 6238 vectors + replay | replay-protected | — |
| SEC-05 | WebAuthn security key as second factor | 13 | NOT STARTED | | | | Requires TLS hostname |
| SEC-06 | Offline recovery codes; no email-only reset | 2 | TESTED | `owner-auth.service.ts` | `owner-auth.spec.ts` | HMAC-hashed, single use | — |
| SEC-07 | Sessions: hashed opaque token, HttpOnly/Secure/SameSite, 15 min idle / 8 h max, rotation, revocation | 2 | VERIFIED | `owner-auth.service.ts`, `auth.controller.ts` (`__Host-` cookies) | service + HTTP + browser (HttpOnly/SameSite=Strict asserted) | background polling does not extend idle time | — |
| SEC-08 | CSRF protection + CSP + security headers | 3 | VERIFIED | `owner-session.guard.ts` (CSRF token), `http-support.ts` (JSON-only mutations, headers), Nginx CSP snippet | HTTP tests (missing/wrong token → 403, form post → 415) + browser run under the production CSP with zero violations + external header check on the server | CSRF token hash per session; SameSite=Strict; JSON-only | — |
| SEC-09 | Step-up re-auth (recent MFA) for critical actions | 3 | TESTED | `@RequireStepUp` guard, `StepUp.tsx` dialog; session rotated on step-up | HTTP + local browser test | 5 min window | Remote browser test needs a way to age the session (covered locally) |
| SEC-10 | Admin VPN-only (Nginx vhost + firewall) | 5 | BLOCKED | — | — | **Owner decision ADR-13:** admin panel open on HTTPS (server IP) + MFA until the VPN exists | Revisit when the management VPN is set up |
| SEC-11 | Encrypted secret store (AES-256-GCM, master key, key versions, rotation) | 2 | TESTED | `src/security/secret-vault.ts` | tamper, value swap, key rotation | AES-256-GCM + AAD(id, version) | — |
| SEC-12 | Append-only audit log of owner + agent actions | 2 | TESTED | `src/security/audit-log.ts`, `src/database/roles.ts` | chain tamper/truncation/concurrency/rollback; role test on authenticated mongod | hash chain + chain head + DB role without update/remove | — |
| SEC-13 | Login brute-force protection + rate limiting | 2 | VERIFIED | `login-throttle.ts`, API `RateLimiter`, Nginx `limit_req` | storage + HTTP (lock after 10 failures, 429 + Retry-After) + browser | per-IP + global + per-endpoint | — |
| SEC-14 | Security alerts by email (new login, failed MFA, config change) | 3 | NOT STARTED | | | | SMTP |
| SEC-15 | SSH hardening workflow: key-only, root login off after verified alternate access | 4 | NOT STARTED | | | | Owner SSH public key |
| SEC-16 | SIP fraud protection: destination allowlist, CPS/concurrency limits, emergency outbound kill switch | 7 | TESTED | runtime re-check of destination, prefixes and trunk; kill switch (block without step-up, unblock with step-up) on the Calls Settings tab | runtime + API specs; browser E2E (block, unblock step-up); Live (0.5.3): outbound not allowed by the database refused with 403, stored and audited; 503 while the runtime is down. | fail closed: outbound refused when the runtime is down (ADR-20) | Spend limits need billing (Phase 12) |
| SEC-17 | Recording access control, consent, retention | 7 | IMPLEMENTED | recording policy (off / on demand / always, announcement, retention days, free-disk minimum), playback and delete with step-up, hourly retention sweeper | recording specs; browser E2E (policy) | audit of every grant, playback and delete (ADR-22) | Owner decides the policy; no encryption at rest yet |
| SEC-18 | Encrypted backups | 12 | NOT STARTED | | | | Off-site storage target |
| SEC-19 | Security test suite: CSRF, SSRF, injection, traversal, secret leakage, replay, privilege escalation (§41.15) | 13 | NOT STARTED | | | | — |
| SEC-20 | Private ports never public: 5432, 6379, 8088, 5038, agent socket (binding + firewall + diagnostic check) | 4 | VERIFIED | `install.sh` health() incl. API port 3001 | loopback binding check + external scan after app deploy: only 22/80/443 reachable | 3001/5432/6379/8088/5060/5038 closed externally | — |

### AGT — Privileged system agent (§37)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| AGT-01 | Agent process as non-root user on Unix socket, authenticated caller | 3 | VERIFIED | `src/agent/agent-server.ts`, `src/agent/main.ts`, unit `betazen-agent.service` | `test/agent/agent.spec.ts` + real server: socket `betazen-api` 0660, jobs from the API user only | runs as `betazen-agent`, refuses root; socket 0660 in a 2750 dir, group `betazen-api` (only the API can connect) | — |
| AGT-02 | Typed operation allowlist (discover_network, render_pjsip, validate_config, reload_asterisk, apply_vpn, issue_certificate, backup_database, rotate_secret, update_service, rollback_config …) | 3+ | IN PROGRESS | `src/agent/ops.ts`: strict zod schemas for `domains.activate`, `domains.deactivate`, `tls.status` | agent spec (unknown op, extra field, bad FQDN all rejected) | params validated before anything runs | More ops per phase (pjsip, vpn, backup) |
| AGT-03 | No shell: argument arrays, fixed executable paths, timeouts, output limits, atomic writes, symlink/path-traversal protection | 3 | VERIFIED | `agent-server.ts` (`spawn` with `shell:false`, fixed helper path, restricted env, step timeout, line cap); `deploy/bz-helper` (fixed paths, `nginx -t` + rollback) | agent spec with a fake helper (argv exact, timeout, busy) + real server: activate, tls.status, deactivate jobs | no caller-controlled paths | — |
| AGT-04 | Root-owned helper scripts reached via sudoers allowlist | 4 | VERIFIED | `deploy/bz-helper` → `/usr/lib/betazen-sip/helpers/bz-helper` (root 0755); `/etc/sudoers.d/betazen-agent` (one command, `visudo -c`) | installer health on the real server: agent runs the helper, `sudo /usr/bin/id` refused; sudo log shows only `bz-helper` | — | — |
| AGT-05 | Durable job queue + live redacted progress (SSE + polling fallback) | 3 | TESTED | `src/jobs/job.service.ts` (`privileged_jobs`, one active job via partial unique index, output capped, interrupted jobs recovered on start), `pages/Jobs.tsx` (polling) | job + HTTP specs, browser E2E | job requested/finished audited | SSE stream later (polling works) |

### INS — Installer, release, updates (§8, §36)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| INS-01 | Preflight: OS/arch/root/disk/RAM/CPU/time/network/public IP; **detect existing services, ports, containers, cPanel and refuse on conflict** | 4 | TESTED | `install.sh` preflight | clean path on real Ubuntu 24.04 server | refuses existing workloads | Conflict-refusal path not yet exercised on a busy server |
| INS-02 | Deployment lock, install journal, timestamped backups of touched configs | 4 | TESTED | `install.sh` (flock, journal, stage markers, config backups) | interrupted/re-run on real server | — | — |
| INS-03 | Pinned packages; Asterisk 22 LTS source build with checksum + module verification | 4 | TESTED | `install.sh` s60 (Asterisk 22.12.0, pinned SHA-256) | built + modules verified on real server | checksum pinned | GPG signature check: Asterisk release key fingerprint to be confirmed |
| INS-04 | MongoDB (local: loopback, auth, keyfile, replica set, 3 users / remote: URI via file or hidden prompt, TLS, 7.0+ replica set) + Redis on loopback, generated secrets, least-privilege service role, migrations; one-time v0.2 PostgreSQL import | 4 | TESTED | `install.sh` s40_mongodb/s50/s110, `cli.ts` db-check/migrate/db-provision-user/import-legacy-pg | role + import specs; server deployment pending | key fingerprint pinned, secrets via fd only | Server upgrade to 0.3.0 pending (needs root SSH) |
| INS-05 | App bundle deploy, systemd units, Nginx, health checks | 4 | VERIFIED | `install.sh` s100 (Node 24.23.0, pinned SHA-256), s110 (release dir, `npm ci --omit=dev --ignore-scripts`, atomic `current` switch, auto-rollback on failed health), s115 (agent, helper, sudoers, renewal hook), s120 (self-signed cert for the IP), s130 (Nginx HTTPS, ACME webroot on port 80, `/v1` → 127.0.0.1:3000); `scripts/build-release.sh` (MANIFEST of SHA-256 per file) | 5 deploys + browser E2E on the real server | hardened units; manifest verified in preflight | — |
| INS-06 | Staged firewall that preserves SSH; never flush existing rules blindly | 4 | TESTED | `install.sh` s15 (ufw) | external scan: only 22/tcp open | SSH allowed before enable | — |
| INS-07 | Owner bootstrap: one-time local-console enrollment token, no default password | 4 | VERIFIED | `betazen-sip enroll-token` / `login-token` / `owner reset --confirm` (root wrapper drops to `betazen-api`) | browser enrollment on the real server via console token | tokens shown on the console only, never over HTTP | — |
| INS-08 | Flags: `--version --check --resume --dry-run --upgrade --rollback --repair`, noninteractive config file | 4 | IN PROGRESS | `install.sh` (`--check --dry-run --version`) | check/dry-run on real server | — | --upgrade/--rollback/--repair pending |
| INS-09 | Uninstall with explicit confirmation; preserves data by default | 4 | NOT STARTED | | | | — |
| INS-10 | `/var/log/betazen-sip/install.log` root-only, secrets redacted | 4 | TESTED | `install.sh` logging | generated secrets absent from install.log | root-only 0600 | — |
| INS-11 | Signed release pipeline (manifest, hashes, detached GPG signature, pinned key fingerprint) | 4 | NOT STARTED | | | | Release hosting URL; signing key held by owner |
| INS-12 | Update Center: signed manifest, backup, drain calls, migrate, health check, rollback | 12 | NOT STARTED | | | | — |
| INS-13 | Installer tested twice on clean VPS, interrupted resume, upgrade, rollback (§25.1) | 4 | IN PROGRESS | `install.sh` | 1 clean install + re-runs + 3 in-place app upgrades on real server | — | Second clean install, failed-upgrade rollback drill |

### UI — Admin frontend (§10, §29, §38, Instruction §12)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| UI-01 | App shell: React + Vite + TS + Tailwind, responsive, accessible, owner-only routing | 3 | TESTED | `apps/admin-web` | browser E2E (local + real server) | strict CSP, no inline script | — |
| UI-02 | Login → email OTP → TOTP flow; enrollment flow from bootstrap token | 3 | VERIFIED | `auth/Enrollment.tsx` (local QR), `auth/Login.tsx`, `auth/ChallengeSteps.tsx` | browser E2E on the real server: enrollment, console-code + TOTP login, recovery-code login, reuse refused | — | Email OTP path activates with SMTP |
| UI-03 | Shared table (search, filters, pagination), forms with validation, confirmation dialogs, status badges, empty/error/loading states | 3 | NOT STARTED | | | | — |
| UI-04 | Dashboard: real host + telephony metrics only (no mock data) | 3 | VERIFIED | `pages/Overview.tsx`, `system-info.ts` (os, /proc/meminfo, statfs, systemctl, ARI) | browser E2E on the real server | unknown values shown as unknown | Telephony metrics grow with trunks/calls |
| UI-05 | Setup Center (§30 state machine, readiness report export) | 3–5 | IN PROGRESS | `pages/Setup.tsx`, `setup-status.ts` (evidence-based checks) | HTTP + browser E2E | never marks done without evidence | State machine + report export pending |
| UI-06 | Server / Server Discovery pages | 4 | NOT STARTED | | | | — |
| UI-07 | SSH/root page (key fingerprints, rotation, access logs) | 4 | NOT STARTED | | | | — |
| UI-08 | Software / Update Center | 12 | NOT STARTED | | | | — |
| UI-09 | Network Planner, Network & VPN, VPN Manager | 5 | NOT STARTED | | | | — |
| UI-10 | Hardware Connection Center + MikroTik Manager | 5 | NOT STARTED | | | | — |
| UI-11 | DNS Center + SSL Center | 5 | TESTED | `pages/Domains.tsx` (records, zone export, provider help, verification detail, certificate activation) | browser E2E | step-up for domain changes and activation | Provider API mode (DNS-03) |
| UI-12 | Firewall page (preview, staged apply, timed rollback) | 5 | NOT STARTED | | | | — |
| UI-13 | Configuration Center (structured editor, diff, history, apply, rollback) | 5–6 | NOT STARTED | | | | — |
| UI-14 | Command Center (approved jobs, live redacted output) | 3 | IN PROGRESS | `pages/Jobs.tsx` (job list, live log) | browser E2E | only allowlisted operations exist | More operations per phase |
| UI-15 | Downloads Center (artifacts, checksums, expiry) | 5 | NOT STARTED | | | | — |
| UI-16 | Operators, SIP trunks, DID inventory, Channels, SIP endpoints, Routing | 6 | TESTED | `pages/Sip.tsx` (endpoints, trunks, DIDs, client networks, preview, apply, versions, live status) | browser E2E "SIP: endpoints, trunk, DID, preview and apply" | step-up prompts | Per-trunk active/maximum channels are on the Calls page (UI-17); routing screens later |
| UI-17 | Live calls, call detail, Recordings, CDR (Conferences, CEL later) | 7 | IMPLEMENTED | `pages/Calls.tsx` (Live with 2 s polling, History, call detail, Recordings, CDR, Settings) | browser E2E "Calls: ..." and the every-page test | step-up for playback, delete, settings, unblock | Run in the browser suite by the integrator; live data needs Asterisk |
| UI-18 | IVR, AI providers, AI agents, Translation, AI sessions & usage | 10 | IMPLEMENTED | `pages/Ivr.tsx` + `pages/ivr/*` (flow list, node editor with live checks, diagram, prompts matrix with WAV upload and speech generation, versions, simulator, numbers, runs, limits), `pages/AiProviders.tsx` + `pages/ai/*` (acknowledgment, providers, write-only key, tests, self-test, settings), `pages/AiAgents.tsx`, `pages/Translation.tsx`, `pages/AiSessions.tsx` (sessions, transcripts, delay bars, usage), `pages/voice/CallAiControls.tsx` (Calls page), `pages/applications/AiPolicyTab.tsx`, `pages/guides/AiIvrGuide.tsx` | `tsc` and `vite build` pass. Browser tests written in `e2e/admin-panel.spec.ts` (IVR journey, providers BLOCKED and key step-up, agent BLOCKED, empty states, every-page test); **not run**, they need the merged API | step-up on key set/remove, provider delete, publish/rollback, settings, transcript read/delete, AI policy; confirmations on destructive actions; keys never rendered | Browser run after the merge. Needs the API routes of docs/API_DOCUMENTATION.md |
| UI-19 | Applications, Integration Center, Webhooks, Push, API explorer | 8–9 | IMPLEMENTED | `pages/Applications.tsx` (tabs: Overview, Tenants, Voice accounts, Numbers, Policy & quotas, Push, Webhooks, Deliveries, Usage), `pages/applications/*.tsx`, `pages/ApiReference.tsx` (read-only explorer from `/admin/v1/api-docs/openapi.json`, no try-it by design), `pages/Guides.tsx`; SIP page marks application endpoints, Calls page shows application and tenant | browser E2E written (`e2e/admin-panel.spec.ts`: policy, tenant, voice account, number allocation, rotation overlap, dead letter and replay, usage, API reference); not yet run against this build | secrets shown once; step-up on create, rotate, enable, delete, allocate and policy save | Push (Phase 9) |
| UI-20 | Meta Calling, WebRTC pages | 9–11 | IN PROGRESS | WebRTC & Devices page (Status with real probes, settings, apply with confirmation and step-up; Devices; Ring sessions; test softphone with SIP.js); Meta WhatsApp application kind + step-by-step guide | browser E2E written (`e2e/admin-panel.spec.ts`: honest not-installed state, validation, apply confirmation and step-up, empty lists; remote-only softphone test); not yet run | step-up on apply; softphone password never stored | Live Meta adapter (Phase 11); softphone audio needs a server with WebRTC installed |
| UI-21 | Billing, Email & OTP, Security, Backup, Recovery, Audit & logs, Diagnostics | 3–12 | IN PROGRESS | `pages/Security.tsx` (recovery codes), `pages/Audit.tsx` (filters, integrity check), `pages/Sessions.tsx` | browser E2E | — | Billing, Email, Backup, Diagnostics pending |
| UI-22 | Help & Runbooks: rendered, searchable, sanitized, contextual links | 3+ | IN PROGRESS | `pages/Guides.tsx` (API, webhooks, Bizenly, WAapi, Meta, DNS & SSL) | browser E2E | static content, no HTML injection | Search, full runbooks |

### SET / NET / HW / MTK / VPN / DNS / SSL / CFG — Infrastructure (§6, §7, §30–§35, §37)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| SET-01 | Wizard state machine, 14 steps, resumable, evidence per step, independent pending modules | 3–5 | NOT STARTED | | | | — |
| NET-01 | Discovery via typed agent ops (`ip -j address/route/rule`, sockets, WireGuard state) | 4 | NOT STARTED | | | | — |
| NET-02 | Distinguish interface IP / provider public IP / NAT egress / advertised SIP+media / VPN / operator IPs | 5 | NOT STARTED | | | | — |
| NET-03 | CIDR planner: overlap detection (VPS, office, operator, Docker, VPN), transactional allocation, unique constraints | 5 | NOT STARTED | | | | — |
| NET-04 | Never touch default route, SSH interface, cloud-init; preview + timed rollback | 5 | NOT STARTED | | | | — |
| NET-05 | Overlapping carrier networks → block activation unless VRF/namespace plan | 5 | NOT STARTED | | | | Operator CIDRs |
| HW-01 | Device inventory, port map, cable links, printable port-label sheet + wiring diagram | 5 | NOT STARTED | | | | Physical cabling by owner |
| HW-02 | Per-operator handoff wizard; carrier-supplied fields marked, never invented | 5 | NOT STARTED | | | | Operator handoff sheets |
| MTK-01 | RouterOS v7 `.rsc` generator from typed fields: CRS326 VLANs, CCR2004 VLAN/routing, WireGuard peer, firewall, rollback | 5 | NOT STARTED | `provisioning/templates/routeros` | | | Exact models + RouterOS version |
| MTK-02 | SwOS detection → manual instructions only | 5 | NOT STARTED | | | | — |
| MTK-03 | Optional RouterOS API-SSL management over management VPN only | 5 | NOT STARTED | | | | Dedicated router credentials |
| VPN-01 | Owner management VPN + office carrier VPN profiles | 5 | NOT STARTED | | | | — |
| VPN-02 | Key handling: server keys local, peer-local private keys preferred, secret-bearing downloads once with step-up | 5 | NOT STARTED | | | | — |
| VPN-03 | Diagnostics: handshake age, bytes, route lookup, SIP OPTIONS, RTP test; revoke/rotate peer | 5 | NOT STARTED | | | | CCR2004 on site |
| DNS-01 | Generate the 8 DNS-only A records; AAAA only with verified IPv6 | 5 | TESTED | `src/domains/domain-roles.ts`, `domain.service.ts` (records, BIND/CSV/JSON zone export), `public-ip.ts` | `test/domains/*` | records only for enabled roles; no AAAA offered | — |
| DNS-02 | Verify authoritative + recursive answers, detect proxy/stale/missing | 5 | TESTED | `src/domains/dns-check.ts` (4 public resolvers + authoritative NS; Cloudflare-proxy detection; AAAA warning) | unit with fake DNS + opt-in live test (`BZ_LIVE_DNS=1`) | read-only queries | — |
| DNS-03 | Manual mode + Cloudflare API adapter + optional PowerDNS adapter (scoped tokens) | 5 | IN PROGRESS | manual mode with provider instructions and zone export | — | — | Cloudflare/PowerDNS adapters need a scoped token from the owner |
| SSL-01 | ACME issuance (DNS-01 preferred), SAN check, deploy to Nginx/Asterisk/coturn, safe reload | 5 | VERIFIED | `bz-helper tls-issue` (certbot HTTP-01 webroot, ECDSA, staging/production, local challenge probe) + `web-apply` (`nginx -t`, rollback, reload, SNI check); ADR-18 | real server: Let's Encrypt staging certificate for 2 hostnames issued, served with SNI, checked externally, then removed with `domains.deactivate` | HTTP-01 chosen because no DNS token exists (ADR-18); HSTS only in production | Asterisk/coturn deploy with Phase 6/9 |
| SSL-02 | Renewal scheduler, expiry alerts, real TLS handshake tests per service | 5 | IN PROGRESS | `certbot.timer` + deploy hook reloads Nginx; `tls-status` shows expiry in the panel | — | — | Expiry alert email (SMTP) |
| CFG-01 | Versioned templates for all 15 Asterisk config files (§12) | 6 | IN PROGRESS | `asterisk-render.ts` generates `betazen/pjsip.conf` + `betazen/extensions.conf`; `config_versions` (redacted copy + hashes) | render spec (deterministic, redacted) | no plaintext passwords stored | remaining files (rtp, http, ari, queues …) |
| CFG-02 | Validate → diff → atomic replace → reload → health check → rollback on failure | 5–6 | VERIFIED | `bz-helper asterisk-apply` (sha256, line allowlist, atomic replace, reload/restart, endpoint+context check, Asterisk log check, restore) | `helper-validator.spec.ts`, agent spec + live run on the real server (Asterisk 22.12): valid apply, tampered file refused, `SHELL` injection refused, Asterisk parse error rolled back | root helper refuses anything the renderer does not emit | — |
| CFG-03 | Drift detection and import of unmanaged files | 6 | NOT STARTED | | | | — |

### SIP / CALL — Telephony (§11–§14)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| SIP-01 | Operator profiles Jio/Airtel/Vi/BSNL/Meta/generic | 6 | IN PROGRESS | `src/telephony/sip-model.ts` (`OPERATORS`: notes only, no invented carrier values) | render + API specs | no fabricated operator settings | Meta profile (Phase 11); real handoff sheets |
| SIP-02 | Trunk management: peer, transport, auth, codecs, RTP, qualify/health, inbound/outbound rules | 6 | TESTED | `sip.service.ts`, `sip.controller.ts`, `asterisk-render.ts` (identify_by=ip or registration, UDP/TCP, codecs, DTMF, number format, channel limit), `pages/Sip.tsx` | `test/telephony/*`, `test/http/sip-api.spec.ts`, browser E2E | carrier password in vault only; step-up on trunk changes | Real trunk test (SIP-09) |
| SIP-03 | DID inventory: import, assign, release, ownership, caller ID restrictions, E.164 normalization | 6 | IN PROGRESS | `did_numbers` (E.164 id), route to endpoint, caller ID only from a DID of the endpoint's trunk; `did_allocations` gives a DID to one application (and optionally one tenant), with route and caller-ID constraints enforced in `SipService`; panel Numbers tab | API + service specs | no caller-ID spoofing; an application's endpoint can route only to its own DIDs | Bulk import |
| SIP-04 | Channel pools, CPS, atomic reservations, reconciliation after restart | 6–7 | IMPLEMENTED | per-trunk `maxChannels` in the dialplan (`bz-limit`, GROUP_COUNT); runtime CPS per trunk and `maxActiveCalls`; reconciliation of sessions after an API or Asterisk restart (`call-runtime.ts`); per-trunk active/maximum table in `pages/Calls.tsx` | runtime specs; browser E2E (empty state only, no Asterisk in the harness) | fail-closed limits (ADR-20) | Live test with real Asterisk (coordinator); no durable channel reservations yet |
| SIP-05 | SIP endpoint credentials: generate, rotate, revoke, registration status | 6 | TESTED | `sip.service.ts` (24-char random, shown once, vault), `password_digest` in pjsip, ARI `/endpoints` status | API spec (shown once, never in DB/audit), ARI stub; live: REGISTER 200 with the right password, 401 with a wrong one, echo call with RTP | MD5 digest only in config; step-up on create, rotate and outbound changes | REGISTER from a real phone through the panel flow |
| SIP-06 | Routing: DID mapping, time rules, fallback, permitted destinations; unknown DIDs rejected | 6 | IN PROGRESS | `bz-in-<trunk>` (DID → endpoint or Hangup 21), `bz-ep-<user>` (prefix allowlist, FILTER) | render spec (unknown DID has no extension, injection table) | fixed-length patterns only | Time rules, fallback |
| SIP-07 | ARI call runtime (Stasis app `bz-calls`, state machine §13) | 7 | TESTED | `apps/api/src/telephony/{ari-client,call-model,call-runtime}.ts`, runs inside the API process (ADR-20) | state machine and runtime specs against an ARI stub; Live on the dev server (0.5.3): Stasis routing, bridge with RTP both ways, survives an API restart mid-call, fail-closed outbound with the runtime stopped, direct fallback for internal calls. | ARI loopback only; outbound refused when the runtime is down | Not VERIFIED until the live test on Asterisk 22 passes |
| SIP-08 | CDR + runtime events to reconstruct legs (CEL deferred) | 7 | TESTED | `cdr-ingest.ts` (cdr_custom CSV tailer, idempotent), `call_events`, CDR tab and status card in `pages/Calls.tsx` | ingest specs (quotes, partial line, rotation, malformed lines); browser E2E (status shows not configured); Live (0.5.3): CDR row written by cdr_custom, ingested and linked to its session. | strict 20-field parser, line cap | CEL is not enabled; live test needed |
| SIP-09 | One authorized test trunk: inbound/outbound two-way audio (§25.2) | 6 | BLOCKED | | | | Operator trunk or test SIP provider |
| SIP-10 | Optional Kamailio/RTPengine gateway profile | 6 | NOT STARTED | `telephony/kamailio` | | | Only if required |
| CALL-01 | Originate/reject/cancel/hangup | 7 | IMPLEMENTED | `calls.controller.ts`, `call-runtime.ts`; Live tab: place a call, hang up, drop a leg | runtime + API specs | originate goes through `bz-ep-<user>`; external destination needs step-up | Answer from the panel is not provided (phones answer); live test |
| CALL-02 | Hold/resume (music on hold), mute/unmute, DTMF | 7 | IMPLEMENTED | `call-runtime.ts`; Live tab control panel | runtime specs | DTMF digits validated | Play/TTS prompts deferred; live test |
| CALL-03 | Blind transfer to an internal endpoint (attended transfer, park, queue, ring group deferred) | 7 | IMPLEMENTED | `call-runtime.ts`; Live tab control panel | runtime specs | external transfer targets are refused (toll fraud) | Attended transfer, park, queues (Phase 10); live test |
| CALL-04 | Merge sessions, add and remove participants (at most 10 legs per bridge) | 7 | IMPLEMENTED | `call-runtime.ts`; Live tab control panel | runtime specs | internal participants only | Conference rooms and per-participant controls beyond mute/drop deferred; live test |
| CALL-05 | Mixed recording start/pause/resume/stop; consent announcement; retention; scoped playback; disk watermark | 7 | IMPLEMENTED | `recording.service.ts`, recordings routes in `calls.controller.ts`; Recordings tab and policy form in `pages/Calls.tsx` | recording specs; browser E2E (policy step-up, persistence) | step-up playback through a 5-minute token, audited, no-store; no recording without the announcement prompt | Per-direction tracks and encryption at rest deferred (Phase 12); live test |
| CALL-06 | Listen/whisper/barge with consent policy | 7 | NOT STARTED | | | | — |
| CALL-07 | Caller ID: no arbitrary spoofing | 7 | IMPLEMENTED | dialplan (`bz-ep`) plus a second check in the runtime: the presented number must be a DID of the trunk used | runtime specs (out rejections) | defense in depth | live test with a carrier is BLOCKED (SIP-09) |

### AI — IVR, AI agents, translation (§15)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| AI-01 | Versioned IVR graph with validation (timeouts, retries, loop limits, fallback), pinned version per call | 10 | IN PROGRESS | `src/voice/ivr-model.ts`, `ivr-validator.ts`, `ivr-engine.ts`, `ivr-runner.ts`, `ivr.service.ts`; panel: IVR page | `test/voice/ivr-graph.spec.ts`, `ivr-engine.spec.ts`, `ivr-versions.spec.ts`, `ivr-runner.spec.ts` (written, run pending) | pure engine, step/visit/time limits, fallback once, versions insert-only, digits never stored | Live IVR checks (TESTING.md). Not built: speech input, API tool, queue, conference, voicemail, callback, WhatsApp/SMS nodes |
| AI-02 | Multilingual prompts, language selection/detection | 10 | IN PROGRESS | prompt matrix per language, language node, `prompt.service.ts`; agent languages and disclosure per language | `test/voice/prompts.spec.ts` (written, run pending) | content-addressed files, WAV validation and re-encode | Generated prompts need a text-to-speech key (BLOCKED) |
| AI-03 | Media path: ARI External Media, loopback RTP, Node worker, STT, LLM/tools, TTS (blueprint's Python adapter replaced, ADR-35) | 10 | IN PROGRESS | **Deviation (ADR-35/30):** Node worker thread in betazen-api with loopback RTP, not a Python adapter: `src/ai/media/*`; `ai/media/self-test.ts` | `test/ai/rtp.spec.ts`, `pacer.spec.ts`, `vad.spec.ts`, `media-selftest.spec.ts` (written, run pending) | loopback only, SSRC lock, no new port | Live self-test and capacity measurement; AI provider keys |
| AI-04 | Provider adapters (OpenAI, Gemini, Azure, Google, Deepgram, ElevenLabs …) with capability checks, fallback, budgets | 10 | IN PROGRESS | `src/ai/providers/*` (OpenAI, Deepgram, ElevenLabs, Gemini, Google Translate), `provider.service.ts`, `usage.service.ts`, `policy.service.ts`; panel: AI providers | `test/ai/providers.spec.ts`, `provider-service.spec.ts`, `usage-budgets.spec.ts` (written, run pending) | fixed hosts, write-only keys, circuit breaker, budgets in provider units | **BLOCKED: provider API keys.** Gemini Live, Azure OpenAI, Google Cloud speech not built |
| AI-05 | Barge-in, VAD, jitter, resampling, latency monitoring | 10 | IN PROGRESS | `src/ai/media/vad.ts`, `pacer.ts`, `dsp.ts`; `src/ai/runtime/*` (barge-in); delay bars in the panel | `test/ai/dsp.spec.ts`, `vad.spec.ts`, `pacer.spec.ts`, `agent-session.spec.ts` (written, run pending) | queue caps, event-loop lag monitoring | Delay targets are measured live, not assumed |
| AI-06 | Human-to-human bidirectional translation with isolated directional audio | 10 | IN PROGRESS | `src/ai/modes/translation.mode.ts`, `runtime/translation-session.ts` (bridge-topology isolation, ADR-38); panel: Translation | `test/ai/translation.spec.ts` (written, run pending) | directions isolated by bridges, echo guard, disclosure first | **BLOCKED: provider API keys.** Separate translated audio tracks not built |
| AI-07 | AI→human handover, mid-call mode switching | 10 | IN PROGRESS | `src/voice/orchestrator.ts` (mode transitions, handover), `ai/modes/ai-agent.mode.ts`; `mode_conflict` on hold, transfer, merge; panel: call controls | `test/voice/runtime-hooks.spec.ts`, `ivr-runner.spec.ts`, `test/ai/agent-session.spec.ts` (written, run pending) | external handover targets need step-up at publish | Push ringing of app devices after the Phase 9 merge |
| AI-08 | Transcription, summaries marked as AI-generated | 10 | IN PROGRESS | `src/ai/transcripts.service.ts`, `jobs.service.ts`; panel: AI sessions & usage (AI-generated badges, summary label) | `test/ai/transcripts-jobs.spec.ts` (written, run pending) | retention TTL, step-up to read or delete, consent gate, no text in webhooks | **BLOCKED: provider API keys.** Encryption at rest (Phase 12) |
| AI-09 | Outbound AI calls requested by an application (`POST /v1/calls` with `mode: ai_agent`) | 10 | IN PROGRESS | `call-requests.service.ts` hook, `runtime.originateManaged`; panel: Applications, AI tab | `test/http/public-v1-ai.spec.ts` (written, run pending) | needs `outbound_ai_allowed` (owner, step-up), allowed agent, budgets, kill switch | Provider keys; local telemarketing rules (owner) |
| AI-10 | Post-call transcription and AI summaries of recordings | 10 | IN PROGRESS | `ai/jobs.service.ts`; settings in AI providers | `test/ai/transcripts-jobs.spec.ts` (written, run pending) | only consented recordings, after the acknowledgment | **BLOCKED: provider API keys** |
| AI-11 | AI provider registry, keys, tests, acknowledgment, per-application policy | 10 | IN PROGRESS | `ai/provider.service.ts`, `settings.service.ts`; panel: AI providers, Applications AI tab | `test/ai/provider-service.spec.ts`, `test/http/ai-api.spec.ts` (written, run pending) | write-only keys, step-up | **BLOCKED: provider API keys, owner acknowledgment** |

### APP / API / HOOK / RTC — Applications (§16, §18–§20, §39)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| APP-01 | Application registration, OAuth2 client credentials, scopes, rotation, revocation | 8 | TESTED | `src/apps/application.service.ts`, `applications.controller.ts`, `/v1/auth/token`; ADR-19 | `test/apps/applications.spec.ts`, `test/http/integrations-api.spec.ts` | secret HMAC-hashed, shown once; tokens 1 h, hashed, revoked on disable/scope change | — |
| APP-02 | Tenant identity from authenticated mapping only; Bizenly agency/workstation/voice-account enforcement | 8 | IMPLEMENTED | `src/apps/catalog.ts` (validated mapping per kind); `src/apps/tenancy.service.ts` (tenants whose reference must be in the mapping, checked on every request; voice accounts; DID allocation; call ownership resolver); every `/v1` query filters by the authenticated `app_id`, foreign ids answer 404 | `test/apps/tenancy.spec.ts`, `test/http/public-v1.spec.ts` (isolation) | ids in bodies are selectors only; cross-application internal calls refused in controlled mode | Run result pending integration; real Bizenly/WAapi backends BLOCKED (no credentials) |
| APP-03 | Quotas, rate limits, app-specific usage/billing | 8 | IMPLEMENTED | `src/apps/policy.service.ts` (per-application policy), `rate-limit.ts` (in-memory token bucket, ADR-25), `usage.service.ts` (`usage_daily`: counts only); panel tabs Policy & quotas and Usage | `test/apps/rate-limit.spec.ts`, `usage.spec.ts`, `public-v1.spec.ts` | defaults allow nothing; limits reset on a restart (documented) | Billing amounts (Phase 12) |
| API-01 | `/v1` public REST per §19 with OpenAPI 3.1 generated from code | 8 | IMPLEMENTED | `src/public-api/` (`contract.ts` route registry and zod schemas, `openapi.ts`, `v1.controller.ts`, `idempotency.ts`): tenants, voice accounts, DIDs, calls (list, originate 202, hangup), usage, channels, OpenAPI, WebSocket events; `docs/API_DOCUMENTATION.md` | `test/http/public-v1.spec.ts`, `test/public-api/openapi.spec.ts`, `idempotency.spec.ts` | scope per route from one registry; idempotency keys never store secrets | Run result pending integration. Not in 0.6: answer/reject, WebRTC, devices (Phase 9), AI/IVR modes (Phase 10: routes in IN PROGRESS, see API_DOCUMENTATION.md), Meta provisioning (Phase 11), recordings and CDR over `/v1` (Phase 12) |
| API-02 | `/admin/v1` owner API per §40 on separate listener | 3+ | IN PROGRESS | `src/http/*` on 127.0.0.1:3001 behind Nginx | `test/http/admin-api.spec.ts` (15) | session + CSRF + step-up guards | More endpoints per phase |
| API-03 | Idempotency keys, error envelope, request IDs, pagination | 3 | IN PROGRESS | `http-support.ts` (error envelope, X-Request-Id), audit pagination | HTTP tests | internal errors never sent to clients | Idempotency keys arrive with `/v1` |
| API-04 | SDK + examples (TS, Flutter) generated from the contract | 8 | IMPLEMENTED | `sdk/typescript` (`@betazen/sip-sdk`, no dependencies), `sdk/dart` (`betazen_sip`), types generated from the OpenAPI document (`scripts/gen-sdk.sh`, drift test) | `sdk/typescript/test`, `sdk/dart/test` (see TESTING.md for what was actually run) | server-side only; READMEs say never to ship the client secret in an app | Mobile session API (Phase 9) |
| HOOK-01 | Event envelope + HMAC-SHA256 signing, replay window, key rotation | 8 | IMPLEMENTED | envelope v1 and signature v1 unchanged (ADR-24); `X-BetaZen-Attempt`; rotation overlap with `X-BetaZen-Signature-Previous` (0-168 h, default 24), end-overlap route; SDK `verifyWebhook` | `test/events/signing.spec.ts`, SDK vector tests | 300 s replay window; previous secret deleted from the vault after the overlap | Run result pending integration |
| HOOK-02 | Transactional outbox, BullMQ delivery, backoff, DLQ, manual replay | 8 | IMPLEMENTED | MongoDB outbox written in the call-event transaction, in-process leased worker, 15 attempts with equal-jitter backoff, dead letters, single and bulk replay, panel Deliveries tab (ADR-23; BullMQ is not used) | `test/events/outbox.spec.ts`, `webhook-worker.spec.ts`, `backoff.spec.ts`, `call-event-router.spec.ts` | replays reuse the event id; audited | Run result pending integration; live retry/dead-letter check on the dev server open |
| HOOK-03 | SSRF protection on every delivery (DNS + IP checks, no unsafe redirects) | 8 | IMPLEMENTED | `src/apps/safe-https.ts` re-checks the current URL and every resolved address on every attempt; address pinned; no redirects; 410 and blocked stop retrying | `test/events/webhook-worker.spec.ts` (URL changed to a private address, name resolving to a private address, 3xx) | — | Run result pending integration |
| HOOK-04 | Authenticated, scoped WebSocket events with resume cursor | 8 | IMPLEMENTED | `GET /v1/events` (`ws`), scope `events:read`, cursor resume, heartbeat, backpressure, token re-check, nginx upgrade location (ADR-27) | `test/events/event-stream.spec.ts` | token in a header or subprotocol, never in the URL; 5 connections per application | Run result pending integration; through-nginx check on the dev server open |
| RTC-01 | WebRTC: WSS signaling, ICE/STUN/TURN (coturn, bounded relay range), DTLS-SRTP | 9 | IMPLEMENTED | installer stages `s118_webrtc`, `s145_turn_tls`; `bz-helper turn-apply`/`turn-status`; generated PJSIP WebSocket transport and `webrtc = yes` endpoints; `src/rtc/*` (credentials, probes); `POST /v1/webrtc/session`; panel page WebRTC & Devices (Status, Softphone) | unit and HTTP specs written (credential vector, probes against a local TURN stand-in, render, helper validators); not yet run live | TURN never relays to private, loopback or link-local addresses (`denied-peer-ip`) and only to this server's RTP ports (nftables); relay range not public; time-limited credentials; ADR-29 to ADR-31 | Live checks in TESTING.md (open-relay attempts, WSS 101, SDP candidates, browser audio); `turn.<domain>` DNS for TLS; 1:1 NAT servers unsupported; Opus transcoding not available (PCMA/PCMU) |
| RTC-02 | Incoming call lifecycle §18: one session, atomic first-answer claim, cancellation, timeouts, fallback | 9 | IMPLEMENTED | `src/rtc/ring.service.ts`, `call-runtime.ts` (ring, join, reconnect), `/v1/calls/:id/answer`, `/reject`, `/rejoin`, `/ring`; events `call.claimed`, `call.ring_cancelled`, `call.reconnecting`, `call.reconnected`; panel Ring sessions tab and the Incoming calls policy | runtime specs against the ARI stub written (race, replay, timeouts, fallback, rejoin); not yet run live | single-use hashed join token, atomic claim, tenant checks (ADR-32) | Live ring flow (TESTING.md item 7) before TESTED/VERIFIED |
| RTC-03 | Device registration, token rotation, logout revocation; no secrets in push payloads | 9 | IMPLEMENTED | `src/rtc/device.service.ts`, `/v1/devices/*`, panel Devices tab (search, filters, revoke with confirmation) | device and `/v1` specs written; not yet run live | push tokens in the vault, fingerprint for uniqueness, last 6 characters shown, deleted on revoke | Live check on the dev server |
| RTC-04 | Flutter FCM/CallStyle + APNs PushKit/CallKit integration guide + sample | 9 | BLOCKED (live push); guide and sample IMPLEMENTED | `docs/MOBILE_CALLING_INTEGRATION.md`; `examples/flutter_calling` (push parsing, MediaSession, call controller, `sip_ua` join, CallKit wiring, Android and iOS settings); optional direct push (`src/rtc/push/*`, panel Push tab) | sample: `flutter analyze` 0 issues and `flutter test` (pure-Dart logic) pass on the build machine; direct push against local FCM and APNs stand-ins only | payloads carry ids only; credentials in the vault | BLOCKED: Firebase project and service account, Apple team and `.p8` key, a physical Android phone and an iPhone, macOS with Xcode. The sample was not run on a device, the iOS part was not compiled, no real push was sent. See the sample README for the Android APK build result |

### META / INT — Integrations (§17, §39)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| META-01 | Official Meta Calling adapter with states pending/verified/configured/tested/active/error | 11 | NOT STARTED | | | | Eligible WABA, phone number ID, Meta access |
| META-02 | Separate official Meta Calling from QR (whatsapp-web.js) sessions | 11 | IN PROGRESS | separate application kinds and mapping (`waapi` connection type vs `meta_whatsapp`); `docs/META_WHATSAPP_SETUP.md` | service spec | — | Adapter (Phase 11) |
| META-03 | SIP TLS/SRTP per verified current Meta docs | 11 | BLOCKED | | | | Must verify current Meta Calling docs + account |
| INT-01 | Bizenly integration guide + SDK usage | 11 | IN PROGRESS | `docs/BIZENLY_INTEGRATION.md`, in-panel guide, Bizenly application kind | — | — | Bizenly webhook contract |
| INT-02 | WAapi integration guide + SDK usage | 11 | IN PROGRESS | `docs/WAAPI_INTEGRATION.md`, in-panel guide, WAapi application kind (QR vs official Cloud API kept apart) | — | — | WAapi contract |

### OPS / BIL — Operations and billing (§21, §23, §24)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| OPS-01 | Metrics (Prometheus): host, Asterisk, SIP codes, RTP quality, AI, queues, TLS expiry, backup age | 12 | NOT STARTED | | | | — |
| OPS-02 | Email alerts | 12 | NOT STARTED | | | | SMTP |
| OPS-03 | Encrypted off-site backups, restore drills, RPO/RTO | 12 | NOT STARTED | | | | Off-site storage |
| OPS-04 | Diagnostics Center: network, SIP, media, API, DNS, cert, storage, security tests | 5–12 | NOT STARTED | | | | — |
| OPS-05 | Recovery Center: restore, network rollback, owner recovery | 12 | NOT STARTED | | | | — |
| OPS-06 | Load test with SIPp; enforce measured limits (§41.14) | 13 | NOT STARTED | `tests/load` | | | Test trunk |
| BIL-01 | Rate cards, usage records, idempotent ledger per leg, decimal money, reconciliation | 12 | NOT STARTED | | | | Real rate cards |
| CMP-01 | Compliance controls: recording/AI disclosure, opt-out, retention, deletion | 12 | NOT STARTED | | | | Legal/provider review (owner) |

### DOC — Documentation (Instruction §13, §38)

| ID | Requirement | Ph | Status | Source | Tests | Security | Ext / blockers |
|---|---|---|---|---|---|---|---|
| DOC-01 | 25 required documents (README … CHANGELOG) | 1–14 | IN PROGRESS | `docs/` | n/a | | — |
| DOC-02 | Runbooks in `docs/runbooks/` for every wizard (purpose, prerequisites, where it runs, expected output, errors, rollback) | 3–14 | NOT STARTED | | | | — |
| DOC-03 | Feature-to-test traceability matrix | 13 | NOT STARTED | | | | — |

## Release-blocking acceptance scenarios (§41)

| # | Scenario | Status |
|---|---|---|
| 1 | Fresh VPS verified bootstrap + secure enrollment, no manual file edits | NOT STARTED |
| 2 | IP planner: real interfaces, overlap rejection, SSH preserved | NOT STARTED |
| 3 | Hardware wizard files for confirmed MikroTik models | NOT STARTED |
| 4 | Router import verified by observed connectivity | NOT STARTED |
| 5 | VPN peer download/import/handshake/revoke | NOT STARTED |
| 6 | DNS wizard detection + ACME issue/renew/reload | IN PROGRESS (staging issue + reload verified on the real server; renewal timer active; production run with the owner's domain pending) |
| 7 | Config apply: validate, preview, audit, rollback | NOT STARTED |
| 8 | Untrusted app cannot reach admin/other tenants/agent/ARI/AMI/root | NOT STARTED |
| 9 | Email OTP + MFA on new login; step-up for critical changes | NOT STARTED |
| 10 | Real inbound/outbound call with two-way audio; webhook retry no duplicate; first-answer race | BLOCKED (test trunk) |
| 11 | Recording, conference, IVR, AI, translation integration tests | IN PROGRESS (recording and conference live-tested in 0.5.3; IVR, AI and translation tests written, not run; AI needs provider keys, BLOCKED) |
| 12 | Installer upgrade + restore on disposable environment; unsigned rejected | NOT STARTED |
| 13 | In-product runbooks cover every supported operation | NOT STARTED |
| 14 | Single-server load test with measured limits | BLOCKED (test trunk) |
| 15 | Security review: CSRF, SSRF, injection, traversal, leakage, replay, fraud, escalation | NOT STARTED |

## Owner inputs still required (§26)

Owner SSH public key · confirmed domain + DNS provider access · SMTP sender/credentials · owner email ·
operator handoff sheets + written VPN approval · Meta eligible account · AI provider keys · Bizenly/WAapi
API + webhook contracts · mobile push credentials · recording consent/retention policy · approved
capacity and budget · release hosting location + signing key custody.
