# Database schema

MongoDB 8 (replica set, ADR-16). Every collection has a `$jsonSchema` validator created by a migration (`apps/api/src/database/migrations.ts`), and the list of collections lives in `COLLECTIONS` (`src/database/mongo.ts`). The service role (`roles.ts`) gets read/write on every collection except those listed under "Role limits" below.

This page documents the schema up to migration `0018_bizenly_integration` (migrations 0001 to 0008 in numbered sections, 0009 to 0018 in the sections after the retention summary and in the order 0009, 0010, 0011, 0013, 0012, 0014, 0015, 0016, 0017, 0018; the section titles name the migration). Migrations are idempotent (`ensureCollection` plus `createIndex`), never modify owner data, and run as `betazen_admin`, not as the service user. Fields marked "optional" are not in the validator's `required` list.

Conventions: ids are strings (UUID) unless stated; times are BSON dates in UTC; secrets are never stored in plaintext: they are HMAC hashes (`*_hash`) or encrypted vault entries referenced by `secret_id`.

## Role limits

| Collection | Service role may | Why |
|---|---|---|
| `audit_logs` | find, insert | tamper-evident hash chain, append only |
| `call_events` | find, insert | append-only call log, retention by TTL |
| `event_outbox` | find, insert, remove | published events are immutable; `remove` only when an application is deleted |
| `schema_migrations` | find | only the admin role migrates |

The role has no `changeStream` privilege (the design does not use change streams).

## 0001 security foundation

| Collection | Purpose and key fields | Indexes / TTL |
|---|---|---|
| `server_settings` | Owner settings, one document per key (`_id` = key such as `calls.outbound_blocked`, `apps.auto_apply`); `value`, `updated_at`, `updated_by` | none beyond `_id` |
| `owner_account` | The single owner: `singleton`, `email`, `password_hash` (Argon2id), TOTP secret reference, `status`, `created_at` | unique `singleton` (`one_owner`) |
| `console_tokens` | One-time console codes: `purpose`, `token_hash`, `expires_at`, `used_at` | unique `token_hash`; `purpose, used_at, expires_at`; TTL 1 day after `expires_at` (0004) |
| `secrets` | Encrypted vault: `name`, `purpose`, `current_version`, `versions[]` (`key_version`, `nonce`, `ciphertext`, `auth_tag`) | unique `name` |
| `auth_challenges` | Sign-in and step-up challenges: `token_hash`, `owner_id`, `purpose`, `possession_method`, `expires_at` | unique `token_hash`; TTL 1 day after `expires_at` |
| `otp_challenges` | Email codes: `auth_challenge_id`, `code_hash`, `attempts`, `max_attempts`, `expires_at`, `sent_at` | `auth_challenge_id, created_at`; TTL 1 day after `expires_at` |
| `recovery_codes` | `owner_id`, `code_hash`, `used_at` | unique `code_hash`; `owner_id, used_at` |
| `admin_sessions` | `token_hash`, `csrf_token_hash`, `owner_id`, `last_seen_at`, `idle_timeout_sec`, `absolute_expires_at`, `mfa_verified_at`, `revoked_at` | unique `token_hash`; `owner_id, revoked_at, last_seen_at` |
| `login_throttle` | Brute-force counters: `failures`, `window_start` | TTL 1 day after `window_start` |
| `audit_logs` | `occurred_at`, `actor_type` (owner, application, system), `action`, `result`, `details`, `prev_hash`, `hash` | unique `hash`; `occurred_at`; `action, _id` |
| `counters` | Named counters (`_id` = name). Includes `webhook_seq:<appId>` (per-application event sequence) and call sequence counters | none |

## 0002 domains, jobs, applications

| Collection | Purpose and key fields | Indexes / TTL |
|---|---|---|
| `domain_hosts` | `role`, `fqdn`, `enabled`, `updated_at` | unique `fqdn` |
| `dns_checks` | `checked_at`, `results` | `checked_at`; TTL 90 days |
| `privileged_jobs` | Jobs for the privileged agent: `op`, `params`, `status`, `requested_by`, `active_lock` | `created_at`; `status`; unique partial `active_lock` (`one_active_job`) |
| `applications` | `name`, `kind` (bizenly, waapi, meta_whatsapp, custom), `status`, `scopes`, `mapping`, `created_at` | unique `name` |
| `app_credentials` | `app_id`, `client_id`, `secret_hash` (HMAC), `label`, `revoked_at`, `last_used_at` | unique `client_id`; `app_id` |
| `app_access_tokens` | `token_hash`, `app_id`, `credential_id`, `scopes`, `expires_at` | unique `token_hash`; TTL on `expires_at` (1 day grace) |
| `webhook_endpoints` | `app_id`, `url`, `events`, `secret_id`, `enabled`, `last_delivery_at`, `last_status`. 0.6 optional: `previous_secret_id`, `previous_secret_expires_at`, `consecutive_failures` | `app_id` |
| `webhook_deliveries` | One row per delivery **attempt** (log): `endpoint_id`, `event`, `status`, `http_status`, `error`, `duration_ms`. 0.6 optional: `dispatch_id`, `attempt`, `signed_with` | `endpoint_id, created_at`; TTL 30 days (`ttl_30d`); partial `dispatch_id` (0006) |

## 0003 SIP core

| Collection | Purpose and key fields | Indexes |
|---|---|---|
| `sip_endpoints` | Phones: `username`, `extension`, `display_name`, `codecs`, `max_contacts`, `enabled`, `secret_id`, `outbound_trunk_id`, `outbound_did`, `allowed_prefixes`. 0.6 optional: `app_id` (owner application; missing or null = owner endpoint) | unique `username`; unique `extension`; partial `app_id` (0006) |
| `sip_trunks` | Operator trunks: `name`, `operator`, `auth_mode`, `host`, `port`, `transport`, `match_cidrs`, `codecs`, `number_format`, `max_channels`, `enabled`, password in the vault | unique `name` |
| `did_numbers` | `_id` = E.164 number, `trunk_id`, `route_endpoint_id`, `label`, `enabled` | `trunk_id` |
| `config_versions` | Rendered Asterisk configuration revisions: `kind`, `revision`, `sha256`, `files`, `status`, `created_by`. 0.6 optional: `render_started_at` | unique `kind, revision` |

## 0004 TTL cleanup

Adds the TTL indexes listed above (`auth_challenges`, `otp_challenges`, `console_tokens`, `login_throttle`, `dns_checks`). No new collection.

## 0005 calls

| Collection | Purpose and key fields | Indexes / TTL |
|---|---|---|
| `call_sessions` | One document per call: `state`, `direction`, `from`, `to`, `did`, `a_channel_id`, `legs[]`, timestamps, `end_reason`, `talk_seconds`, `version` (optimistic concurrency). 0.6 optional ownership stamp: `app_id`, `tenant_id`, `voice_account_id`, `app_metadata` | unique `a_channel_id`; `legs.channel_id`; `state, created_at`; `created_at`; partial `app_id, created_at` and `app_id, state` (0006) |
| `call_events` | Append-only: `session_id`, `seq`, `type`, `leg_id`, `at`, `data` | unique `session_id, seq`; TTL 180 days on `at` |
| `recordings` | `session_id`, `name`, `format`, `state`, `consent`, `retention_until`, `started_at`; optional `enc` (0017) | unique `name`; `session_id`; `state, retention_until`; `started_at`; `enc.state, started_at` (0017) |
| `cdr_records` | Asterisk CDR rows: `uniqueid`, `linkedid`, `start`, `end`, `session_id`, `ingested_at` | `start`; `linkedid`; `uniqueid`; `session_id` |

## 0006 application integration (Phase 8)

| Collection | Purpose and key fields | Indexes / TTL |
|---|---|---|
| `tenants` | An application's business unit: `app_id`, `name` (2-80), `external_ref` (workstation, WAapi account or phone number ID), `agency_id`, `status` (active, disabled) | unique `app_id, external_ref`; `app_id, created_at` |
| `voice_accounts` | Links a tenant to an owned SIP endpoint: `app_id`, `tenant_id`, `endpoint_id`, `external_ref`, `display_name`, `desired_enabled`, `state` (pending_apply, active, disabled), `credentials_pending`, `changed_at`, `rotations`, `created_by` | unique `endpoint_id`; `app_id, tenant_id, created_at`; unique partial `app_id, external_ref`; `state, changed_at` |
| `did_allocations` | `_id` = E.164 number (equals `did_numbers._id`), `app_id`, `tenant_id` (null = any tenant), `note`, `allocated_at`, `allocated_by` | `app_id, tenant_id` |
| `app_policies` | `_id` = application id: `max_voice_accounts`, `max_concurrent_calls`, `calls_per_minute`, `requests_per_minute`, `allow_outbound`, `allowed_prefixes`, `extension_range`, `updated_by`. A missing document means the safe defaults | none |
| `call_requests` | Pending `POST /v1/calls` originations: `_id` = the final call id, `app_id`, `voice_account_id`, `endpoint_id`, `destination`, `state` (originating, linked, failed, canceled), `expires_at` | `app_id, state`; `state, expires_at`; TTL 30 days on `created_at` |
| `usage_daily` | One row per application and UTC day (`_id` = `<appId>:<YYYY-MM-DD>`): API, call, webhook and WebSocket counters (counts only, no money) | `app_id, day`; `day` |
| `idempotency_keys` | `_id` = SHA-256 of `appId:key`, `request_hash`, `state`, `status`, `response` (secrets redacted) | TTL 24 hours on `created_at` |
| `event_outbox` | Immutable published events: `_id` = `evt_<uuid>`, `app_id`, `tenant_id`, `sequence` (gap-free per application), `type`, `occurred_at`, `body` (the exact JSON envelope, at most 64 KiB), `synthetic`, `dedupe_key`, `session_id` | unique `app_id, sequence`; unique partial `app_id, dedupe_key` (`dedupe`); partial `session_id`; TTL 30 days on `created_at` |
| `webhook_dispatches` | One row per event and subscribed endpoint: `event_id`, `app_id`, `endpoint_id`, `state` (pending, in_flight, retrying, delivered, dead, canceled), `attempts`, `max_attempts`, `next_attempt_at`, `lease_owner`, `lease_until`, `last_http_status`, `last_error`, `dead_reason`, `replays`, `expires_at` | unique `event_id, endpoint_id`; `state, next_attempt_at`; `state, lease_until`; `app_id, state, created_at`; `endpoint_id, created_at`; TTL on `expires_at` (set to finish time + 30 days) |

The migration also inserts the setting `apps.auto_apply` (`{ enabled: false }`) with `$setOnInsert`, so an existing value is never overwritten.

## 0007 WebRTC ring sessions and devices (Phase 9)

| Collection | Purpose and key fields | Indexes / TTL |
|---|---|---|
| `ring_sessions` | `_id` = call session id: `app_id`, `tenant_id`, `target_voice_account_id`, `from`, `did`, `state` (ringing, claimed, connected, reconnecting, completed, missed, cancelled, fallback, failed), `end_cause`, `policy` snapshot, `offered_at`, `expires_at`, `claim`, `join` (`token_hash` only, `expires_at`, `used`), `connected_at`, `reconnect_deadline`, `reconnects`, `push` counters, `version` | `app_id, created_at`; `state, expires_at`; unique partial `join.token_hash`; TTL 30 days on `created_at` |
| `devices` | `app_id`, `tenant_id`, `voice_account_id`, `installation_id`, `platform`, `push_kind`, `push_env`, `push_topic`, `push_secret_id` (vault reference, never the token), `push_fingerprint` (HMAC), `push_suffix`, push result fields, `state` (active, revoked), `last_seen_at` | unique `app_id, installation_id`; `app_id, voice_account_id, state`; unique partial `app_id, push_fingerprint` for active devices; TTL 30 days after `revoked_at` for revoked devices |

The migration also inserts the setting `rtc.settings` (`{ enabled: true, credentialTtlSeconds: 14400, forceRelay: false }`) with `$setOnInsert`, so an owner's value is never overwritten. `voice_accounts.incoming_mode` and the endpoint field `webrtc` are optional; an absent value means `sip` and `false`.

## 0008 IVR, AI and translation (Phase 10, migration `0008_ai_ivr`)

Ids are UUID strings and timestamps are BSON dates. Validators list the required fields and enums; they do not set `additionalProperties: false`. Settings are inserted with `$setOnInsert`, so an owner's values are never overwritten. Because versions are insert-only, flows and agents are archived, never deleted.

| Collection | Purpose and key fields | Indexes / TTL |
|---|---|---|
| `ivr_flows` | `name`, `app_id`, `tenant_id`, `languages`, `default_language`, `draft`, `draft_rev`, `published_version`, `archived_at` | unique `app_id, name`; `archived_at, updated_at` |
| `ivr_versions` | Immutable published graph: `flow_id`, `version`, `graph`, `prompts` (key, language, sha256), `graph_sha256`, `has_external_transfer`, `node_count`, `note`. **Service role: find, insert only** | unique `flow_id, version` |
| `voice_prompts` | `owner_kind` (ivr_flow, ai_agent), `owner_id`, `key`, `lang`, `text`, `source` (upload, tts), `sha256`, `duration_ms`, `tts` | unique `owner_kind, owner_id, key, lang`; `sha256` |
| `did_routes` | `_id` = E.164 number, `target` (ivr flow or ai agent), `app_id`, `updated_by` | `target.flow_id`; `target.agent_id`; `app_id` |
| `ivr_runs` | `_id` = call session id, `flow_id`, `version` (0 = draft test), `outcome`, `path` (node ids only), `steps` | `flow_id, started_at`; TTL 180 days on `started_at` |
| `ai_providers` | `name`, `kind`, `enabled`, `secret_id` (vault reference, never the key), `capabilities`, `models`, `status`, `allowed_app_ids`, `rates`, `last_test` | unique `name` |
| `ai_agents` | `kind` (voice_agent, translator), `name`, `app_id`, `tenant_id`, `draft`, `draft_rev`, `published_version`, `archived_at` | unique `app_id, kind, name` |
| `ai_agent_versions` | Immutable: `agent_id`, `version`, `config`, `prompts`, `provider_ids`. **Service role: find, insert only** | unique `agent_id, version`; `provider_ids` |
| `ai_sessions`, `translation_sessions` | One per AI or translation use of a call: `call_session_id`, `agent_id`, `version`, `state`, `pipeline`, `metrics`, `usage`, `handover`, `languages` | `call_session_id`; `agent_id, started_at`; `app_id, started_at`; `state`; TTL 365 days on `started_at` |
| `transcripts` | `call_session_id`, `source`, `state`, `ai_generated` (always true), `languages`, `expires_at` | `call_session_id`; `app_id, created_at`; TTL on `expires_at` |
| `transcript_segments` | `transcript_id`, `seq`, `speaker`, `text`, `kind`, `ai_generated`, timing, `translation`. Service role: find, insert, remove | unique `transcript_id, seq`; TTL on `expires_at` |
| `summaries` | `transcript_id`, `text`, `language`, `ai_generated` (always true), `label`, `provider_id`, `model` | unique `transcript_id`; TTL on `expires_at` |
| `ai_usage_daily` | `_id` = `<day>\|<scope>` (owner, app, agent, provider, and a detail row), counters in provider units: sessions, audio in/out ms, tokens, speech characters, transcription ms, translated characters. Not expired (billing input) | `day`; `app_id, day`; `agent_id, day`; `provider_id, day` |
| `ai_jobs` | Post-call work: `kind` (transcribe_recording, summarize), `state`, `attempts`, lease fields, `last_error` | `state, next_attempt_at`; `state, lease_until`; `call_session_id`; TTL 30 days on `created_at` |
| `app_ai_policies` | `_id` = application id: `enabled`, `allowed_provider_ids`, `allowed_agent_ids`, `outbound_ai_allowed`, `max_concurrent`, daily caps, `transcripts_access` | none |

Partial indexes on `call_sessions`: `mode, state` (where `mode` is a string) and `aux_channels` (where it is an array). New optional fields on `call_sessions`: `controller`, `mode`, `mode_ref`, `aux_channels`, `aux_bridges`. CALL-03 (0.8.1, no migration): `consult` (`agent_leg`, `held_leg`, `target_leg`, `target_endpoint`, `answered`, `started_at`) while an attended transfer is open, and `park` (`parker_leg`, `parker_role`, `parker_endpoint`, `held_leg`, `parked_at`, `expires_at`, `pending_leg`, `pending_kind`, `ringback_tried`) while the call is parked; both are null otherwise and are cleared when the call ends. The end reason `park_timeout` is new.

Settings inserted if missing: `ivr.limits`, `ai.enabled` (false), `ai.limits`, `ai.compliance` (not acknowledged), `ai.media`, `ai.transcription` (off).

Retention: `ivr_runs` 180 days; `ai_sessions` and `translation_sessions` 365 days; `ai_jobs` 30 days; transcripts, segments and summaries by the owner's transcript retention (never longer than the recording retention); `ai_usage_daily` kept.

## Retention summary

| Data | Kept |
|---|---|
| Event outbox and finished dispatches | 30 days |
| Webhook attempt log, call requests | 30 days |
| Call events | 180 days |
| DNS checks | 90 days |
| Idempotency keys | 24 hours |
| Usage counters (`usage_daily`) | not expired |
| Audit log | not expired (tamper-evident chain) |

## Check the live schema

`betazen-sip` (CLI) and the installer run `assertSchemaCurrent` after migrating. To list what a server has: `mongosh` as `betazen_admin`, then `db.getCollectionInfos()` and `db.<name>.getIndexes()`.

## Migration 0009_ops_billing (Phase 12)

Monitoring, alerts, billing, backups, updates, recovery and compliance. Idempotent; seeds use `$setOnInsert` and never overwrite owner data. Times are UTC. Money is an integer number of micro-units (1e-6 of the currency unit).

| Collection | Purpose | Key constraints and indexes |
|---|---|---|
| `metric_samples` | one snapshot per minute (`m:<epoch-minute>`, `g` = gauge map, absent = not measured) | TTL 14 days on `at` |
| `alert_rules` | built-in rules; owner edits thresholds only | `_id` = rule id; warn/crit nullable |
| `alert_events` | alert history | partial unique `{dedupe_key}` where `state:'firing'` (one open alert); TTL 180 days after resolution |
| `call_quality` | RTP quality per call leg | `_id` = `<session>:<channel>`; TTL 30 days |
| `rate_cards` | versioned cost (per trunk) and price (per application) cards, rules embedded | unique `{kind,name,version}`; partial unique `{kind,scope_key}` where active |
| `usage_records` | one per call leg, DID day, recording day, or CDR-only row; status provisional/final/unrated/excluded; only number prefix and keyed hash | `_id` patterns `leg:`, `cdr:`, `did:`, `rec:`, `ext:` |
| `usage_ledger` | **insert-only** charges, reversals, adjustments | `_id` `<usageId>#<side>#r<rev>` (and `#x` for a reversal); service role: find and insert only |
| `invoices` | usage statements (not tax invoices), frozen with a checksum | unique `number`; partial unique `{app_id,period,currency}` where issued |
| `billing_reconciliations` | operator statement versus computed cost | `_id` `<period>:<trunk>` |
| `backup_jobs`, `restore_runs` | backup index and restore/drill runs | partial unique `active_lock` on restore runs |
| `release_manifests`, `update_runs` | verified manifests and upgrade/rollback runs | partial unique `active_lock` on update runs |
| `recovery_checks` | readiness checks and owner attestations | `_id` = check id |
| `opt_outs` | do-not-call list (E.164) | TTL on `expires_at` when set |
| `compliance_requests` | erasure and export requests (subject stored as keyed hash and masked number) | |
| `retention_runs` | retention job history | TTL 365 days; service role cannot remove |

New settings rows: `monitoring.settings`, `alerts.settings`, `billing.settings`, `billing.cursor`, `backup.settings`, `update.settings`, `compliance.settings`, `ops.maintenance`. Optional rows created by the owner: `smtp.config`, `backup.owner_key`, `backup.offsite` (secrets live in the vault, never in settings).

Indexes added to existing collections: `call_sessions` `rating_cursor` (partial on `ended_at`), `cdr_records` `rating_cursor`, `recordings` `{state, started_at}`.

Retention (fixed): metric samples 14 days, call quality 30 days, resolved alerts 180 days, retention runs 365 days; call events 180 days and the event outbox 30 days are unchanged. Owner-set retention (call sessions, CDR, usage records) is in Compliance; the ledger is never deleted.

## Migration 0010_meta_apps (Phase 11)

Idempotent; seeds use `$setOnInsert`; backfills only set missing fields. All `_id` values are strings, dates are UTC.

| Collection | Purpose | Indexes |
|---|---|---|
| `meta_connections` | One WhatsApp number: ids (`waba_id`, `phone_number_id`, `business_number`), `sip` profile, vault secret ids (`secrets`, never values), `hook_key`, `trunk_id`/`trunk_name`, `state`, `blockers`, `capabilities`, `evidence`, `route`, `outbound_enabled` | unique `phone_number_id`, `business_number`, `hook_key`, `trunk_name`; `{app_id, created_at}` |
| `meta_call_permissions` | Per connection and WhatsApp user: status, expiry, source, unanswered counter (`_id` = `connection:digits`) | `{connection_id, updated_at}`, `{app_id, updated_at}` |
| `meta_permission_requests` | Sent permission requests (rate limit and audit) | `{connection_id, wa_id, created_at}`, TTL 35 days |
| `meta_webhook_events` | Dedupe and evidence only, no payloads (`_id` = sha256 of the event key) | `{connection_id, received_at}`, TTL 8 days; service role: find, insert |
| `meta_call_links` | WACID to session link, Meta event and status | partial `{session_id}`, `{connection_id, created_at}`, TTL 90 days |
| `meta_outbound_requests` | Pre-authorized business-initiated calls (`_id` = session id, expires after 120 s) | `{app_id, created_at}`, `{state, expires_at}`, TTL 30 days |
| `app_profiles` | Bizenly/WAapi behaviour per application (`_id` = application id). No seed: a missing document means the defaults | none beyond `_id` |

Changes to existing collections: `sip_trunks` validator now allows `operator: 'meta'`, `auth_mode: 'meta'`, `transport: 'tls'` and an optional `meta` sub-document; `tenants` and `voice_accounts` gain `agency_id` and `workstation_id` (backfilled from the tenant's external reference for Bizenly; index `{app_id, workstation_id}` and `{app_id, agency_id}`); `app_access_tokens` gain an optional `binding`; `call_sessions` gain optional `channel` and `wa`. Settings: `meta.ip_ranges` (confirmed list) and `meta.ip_ranges.proposal` (last RADB fetch, not used until confirmed).

## Migration 0011_hardening (Phase 13: telephony and WebRTC)

Idempotent: validators are re-applied, indexes re-created with the same definition, seeds use `$setOnInsert` only.

| Collection | Purpose | Indexes |
|---|---|---|
| `rtc_ws_tickets` | Single-use WebSocket tickets. `_id` is the SHA-256 of the ticket, the ticket itself is never stored. Fields: `subject_kind` (`voice_account`, `owner_endpoint`), `subject_id`, `endpoint_username`, `app_id`, `bound_ip`, `issued_at`, `expires_at`, `used_at`, `used_ip` | TTL `ttl_1h` on `expires_at`; `{app_id, issued_at}`; `{subject_id, used_at}` |
| `turn_grants` | One row per TURN credential issued (quota accounting, no secret). `app_id` is null for the owner's panel softphone | `{app_id, issued_at: -1}`; `{subject_id, issued_at: -1}`; TTL `ttl_1d` on `expires_at` (1 day) |
| `fraud_limits` | Per-subject overrides. `_id` is `endpoint:<username>`, `app:<uuid>` or `trunk:<name>`; `cps`, `max_concurrent`, `daily_spend_micros`, `inbound_cps` (null = default) | `{kind}` |
| `fraud_events` | Refusals, cut calls and alerts. Stores the first digits and an HMAC of the number, never the full number | `{at:-1}`; `{reason, at}`; `{app_id, at}`; TTL 90 days |
| `security_bans` | Address bans (`fail2ban`, `manual`, `ws_auth`) with state and reason | `{ip, state}`; `{banned_at:-1}`; partial TTL `ttl_released_180d` on `released_at` |
| `ai_disclosure_templates` | AI disclosure texts (shared with the AI hardening work) | `{state, name}`; unique `{name, version}` |

Existing collections changed: `sip_endpoints` documents gain optional `suspended_by` (`app_disabled`, `orphan`), `suspended_at` and `orphan {detected_at, reason}`. `usage_records` gains the index `bz_spend_day` `{kind, occurred_at}` for the daily spend total. The `backup_jobs` and `restore_runs` validators accept `prompts` in their component and scope lists.

New settings rows: `rtc.ws_ticket` (mode `enforce`, 60 s lifetime), `rtc.quotas`, `security.sipguard` (5 failures in 10 minutes, ban 60 minutes), `ai.disclosure`, `fraud.policy`. The fraud policy seed keeps every international prefix already allowed on an endpoint or an application policy: with any, international is `allow_listed` with exactly those prefixes, otherwise `block`. An upgrade therefore never refuses a destination that worked before. One draft disclosure template is created when none exists.

Role limits: the service role may only read and insert `fraud_events` (no update or delete; expiry is by TTL) and read, insert and remove `turn_grants` (a grant that fails its quota check is removed again; no update).

## 0013 setup and operations (Phase 15)

Migration `0013_setup_ops`: idempotent; every collection has a `$jsonSchema` validator. Timestamps are UTC dates.

| Collection | Purpose | Notes |
|---|---|---|
| `setup_steps` | last probe result, evidence, attestations and history per wizard step (`_id` = step id) | index on `status` |
| `discovery_snapshots` | privileged server discovery results | TTL 30 days |
| `ssh_operations` | login verifications, hardening runs, key requests | partial unique index `one_active_hardening` (only one run applying or pending); TTL 365 days |
| `webauthn_credentials` | registered security keys (public key, counter, name) | unique `credential_id` |
| `webauthn_challenges` | single-use challenges, stored hashed | TTL 1 hour after expiry |
| `security_alerts` | security alert mail records | service role cannot remove; unique `dedupe_key`; TTL 180 days |
| `configuration_drift` | one row per managed file (`_id` = file id): state, hashes, baseline, history | |
| `diagnostic_runs` | diagnostics runs and results | partial unique `one_running_diagnostics`; TTL 90 days |
| `supervision_sessions` | listen, whisper and barge sessions | partial unique `one_supervision_per_call`; TTL 365 days |

New settings rows: `setup.wizard`, `security.alerts`, `security.alerts.cursor` (starts at the newest audit entry so history is never mailed), `calls.supervision`. Runtime-only rows: `security.email_otp_activation`, `security.email_otp_meta`, `server.reboot`.

Not created, by design (blueprint §40 names, mapping in ADR-119; `generated_artifacts` is created by migration 0012): `job_events` (job output is embedded in `privileged_jobs`, ADR-17), `runbook_versions` (runbooks are versioned with the release, ADR-75), `configuration_versions` (these are the existing `config_versions`), `release_manifests` and `recovery_checks` (migration 0009).

## Migration 0012_network_hw (Phase 5)

Ten collections, all strict validators, created and altered idempotently (`apps/api/src/database/migration-0012.ts`); seeds use `$setOnInsert` only. The service role needs no change.

| Collection | Holds | Important indexes |
|---|---|---|
| `network_discoveries` | classified server network snapshot | `{at:-1}`; TTL 30 days |
| `ip_allocations` | IPv4 ranges (integer start/end), purpose, source, owner | unique active planned `cidr`; `{state, start, end}` |
| `net_changes` | staged firewall, WireGuard and admin-access changes with preview, digest and deadline | unique partial `active_lock` (one pending change); TTL of settled changes 180 days |
| `firewall_rules` | owner firewall rules (desired state) | unique `key` |
| `vpn_interfaces` | `mgmt` and `office` WireGuard interfaces (no keys) | unique `ifname`, unique `listen_port` |
| `vpn_peers` | peers (public key, address, state; PSK only as a vault name) | unique live `(interface_id, address)` and live `public_key`; TTL of revoked peers 90 days |
| `hardware_devices` | devices with embedded ports | unique `label` |
| `cable_links` | cables | unique multikey `ends` (one cable per port); unique `code` |
| `carrier_handoffs` | operator handoffs with carrier-supplied fields (all nullable) | unique `label`, partial unique `transport_port` and `local_vlan` |
| `generated_artifacts` | generated files (content or secret template, sha256, expiry) | TTL `expires_at` |

Seeds: `network.settings`, `network.admin_access` in `server_settings`; the two `vpn_interfaces` documents; the counter `network.alloc` is created on first allocation. Private keys are never stored in MongoDB.

## Migration 0014_did_routing (SIP-06, ADR-95)

One new collection, strict validator, idempotent (the validator is re-applied and the index is re-created with the same definition). Nothing existing is rewritten, so an upgrade from 0.7.0 needs no data change.

| Collection | Holds | Important indexes |
|---|---|---|
| `did_routing` | one document per E.164 number (`_id` = the number): `schedule {tz, weekly, holidays, closed_target}` and `fallback {after_sec 5-120, on_busy, on_no_answer, on_offline}`, `updated_at`, `updated_by`; targets have the kind `endpoint`, `voice_account`, `ivr` or `reject` | sparse `schedule.closed_target.kind` |

`did_routes` (IVR and AI binding) is untouched. The row is deleted with the number. Optional new fields on `sip_trunks`: `handoff_id`, `max_cps` (absent means the old behaviour; trunk transport may now be `tls`). Channel pools (DB-05) have no collection: ADR-98.

## Migration 0015_transcript_crypto (AI-08, ADR-113)

Re-applies the validators of `transcript_segments` and `summaries` with an optional `enc` member (`v`, nonce, ciphertext, tag; the text field is an empty string while `enc` exists) and widens the `ai_providers` validator with the provider kinds `azure_openai` and `google_cloud_speech` and the optional `endpoint_host`. It does not touch rows: the service converts existing rows at start, one atomic update per row guarded on "`enc` not present", so a row is readable at every moment. The service role may now update `transcript_segments` (the conversion and the transcript jobs need it).

## Migration 0016_ivr_nodes (AI-01, ADR-109)

| Collection | Holds | Important indexes |
|---|---|---|
| `ivr_callbacks` | call-back requests of the IVR `callback` node (`_id` = `<session>:<node>`, so a replayed step never stores a second request): session, flow, node, application and tenant ids, the caller's E.164 number, DID, language, `state` (`pending`, `done`, `cancelled`), `due_at`, `created_at` | `{state, due_at}`, `{app_id, due_at}`, TTL 30 days after `due_at` |

The caller number is the one the carrier presented and is not verified (open item for AI-01). Recording rows may have `kind: 'track'` with a `track {role, party, lang}` member (AI-06, ADR-114); no migration is needed because the recordings validator already allows the extra fields. The admin idempotency keys of the Command Center reuse `idempotency_keys` under the namespace `admin:<ownerId>` (ADR-102); no migration was created for them.

## Migration 0017_recording_encryption (SEC-17, ADR-123)

Re-applies the validator of `recordings` with an optional `enc` member and adds the index `encryption_work` `{enc.state, started_at}`. It touches no row and no file: recordings without `enc` are plain recordings from before this release and stay readable.

| Field | Meaning |
|---|---|
| `enc.state` | `pending` (the plain file is the recording, encryption is due), `encrypted`, `missing` (no readable file found at the last check) |
| `enc.key_version` | master-key version the file's data key is wrapped with |
| `enc.file_bytes`, `enc.encrypted_at` | size of the encrypted file and when it was made |
| `enc.plain_removed` | false while a plain copy may still be in Asterisk's spool |
| `enc.attempts`, `enc.next_attempt_at`, `enc.error` | last problem and when the next attempt is due |

The wrapped data key is in the file itself, never in the database. `sha256` and `size_bytes` stay those of the audio. The state of the conversion of older recordings is the `server_settings` document `recording.encryption`. Releases before this one refuse to start after the migration, like after every migration.

## Migration 0018_bizenly_integration (release 0.9.0, ADR-125 to ADR-140)

**Additive only.** The migration creates 17 new collections (an eighteenth, `channel_allocation_history`, is registered in the collection registry and created on its first write, with no validator and no index yet), adds optional members to the `did_numbers` validator and backfills only fields that are missing. It never renames or drops a field or collection, never rewrites an `_id` and never tightens a validator so that an existing document fails. It is idempotent: validators are re-applied with `collMod`, indexes are re-created with identical definitions, backfills skip what exists. Because the database has no down-migration, the release is built with `IRREVERSIBLE_MIGRATIONS=0018_bizenly_integration`; a release older than 0.9.0 refuses a database that has it, and the way back is the pre-upgrade backup (see [DEPLOYMENT.md](DEPLOYMENT.md)). Unless stated, every new collection has a validator with `validationLevel: strict`, ids are UUID strings, times are BSON dates, and extra fields are allowed (as everywhere in this schema). All 17 are registered in `COLLECTIONS` of `database/mongo.ts`; `integration_changes` and `integration_api_logs` get `find, insert, remove` only in the database role (TTL collections).

### New collections

| Collection | `_id` | Main fields | Indexes |
|---|---|---|---|
| `external_agencies` | uuid | `app_id`, `agency_id` (external, `^[A-Za-z0-9_.:-]{1,128}$`), `name`, `status` (`active`, `archived`), `source` (`owner_mapping`, `application`), `version`, `created_at`, `updated_at` | unique `{app_id, agency_id}` |
| `external_workstations` | uuid | `app_id`, `workstation_id` (external id), `agency_id`, `tenant_id`, `status` (`active`, `suspended`, `archived`, `decommissioning`, `decommissioned`), `source`, `display_name`, `external_tenant_id`, `subscription_id`, `services[]` (<= 20), `metadata`, `default_incoming_did_id`, `default_outgoing_did_id`, `voice_account_id` (primary voice account), `status_reason`, `suspended_at`, `archived_at`, `decommissioned_at`, `decommission_operation_id`, `version`, `created_by`, `updated_by` | unique `{app_id, workstation_id}`; `{app_id, tenant_id}`; `{app_id, status}`; `{app_id, agency_id}` |
| `app_entitlements` | application id | `workstation_management`, `max_workstations` (<= 5000), `max_agencies` (<= 1000), `did_self_service`, `did_pool`, `max_dids`, `allowed_operators[]`, `allowed_regions[]`, `channel_self_service`, `channels_total`, `channels_committed` (kept <= total by a guarded `$inc`), `ai_sessions_total`, `translation_sessions_total`, `conference_legs_total`, `reservation_ttl_seconds` (60 to 86400), `quarantine_days` (0 to 365), `release_active_calls`, `allow_cross_workstation_internal_calls`, `webhook_allowed_hosts[]`, `webhook_self_service`, `docs_access`, `version`, `updated_at`, `updated_by` | the `_id` |
| `did_reservations` | uuid | `did`, `did_id`, `app_id`, `tenant_id`, `workstation_id`, `state` (`active`, `consumed`, `expired`, `cancelled`), `expires_at`, `created_at`, `created_by`, `ended_at` | `{state, expires_at}`; `{app_id, state}` |
| `did_assignment_history` | uuid | `did`, `did_id`, `app_id`, `tenant_id`, `workstation_id`, `agency_id`, `started_at`, `started_by`, `ended_at`, `ended_by`, `end_reason` (`released`, `transferred`, `replaced`, `decommissioned`, `owner_released`, `retired`), `release_job_id`, `replaces`, `replaced_by`, `billing_reconciled_at`, `source` (`migration`, `lifecycle`). One row per holding period; never overwritten when a DID is reassigned | `{did, started_at -1}`; `{app_id, tenant_id, started_at -1}` |
| `did_release_jobs` | uuid | `did`, `did_id`, `app_id`, `tenant_id`, `workstation_id`, `state` (`requested`, `waiting_calls`, `cleaning`, `quarantined`, `completed`, `failed`, `cancelled`), `reason`, `active_calls` (`wait`, `terminate`), `operation_id`, `history_id`, `steps_done[]`, `wait_deadline`, `quarantine_until`, `error`, `attempts`, `created_at`, `updated_at` | `{state, updated_at}`; `{did, state}` |
| `did_quarantine_records` | uuid | `did`, `did_id`, `app_id`, `tenant_id`, `release_job_id`, `started_at`, `until`, `ended_at`, `outcome` (`available`, `retired`, `held`), `reason` | `{did, started_at -1}`; `{ended_at, until}` |
| `did_health_checks` | uuid | `did`, `did_id`, `at`, `source` (`owner`, `application`, `system`), `app_id`, `result` (`state`, `failure_class`, `failure_reason`, `since`), `operational_status`, `checks[]` (<= 50) | `{did, at -1}` |
| `channel_allocations` | tenant id | `app_id`, `tenant_id`, `workstation_id`, `agency_id`, `mode` (`dedicated`, `shared`), `channels`, `burst`, `inbound_max`, `outbound_max`, `cps`, `max_call_duration_sec`, `daily_minutes`, `monthly_minutes`, `ai_sessions`, `translation_sessions`, `conference_legs`, `ai_budget_minor`, `in_use`, `in_use_inbound`, `in_use_outbound`, `ai_in_use`, `translation_in_use`, `version`, `updated_at` | `{app_id}` |
| `channel_reservations` | session id (conference legs: `conf:<callId>:<token>`) | `kind` (`call`, `ai`, `translation`, `conference_leg`), `app_id`, `tenant_id`, `did`, `direction`, `session_id`, `max_call_duration_sec`, `created_at`, `token` (the admission token of an AI or translation slot, so a stop and start of the same call never frees the new slot), `leg_id` (conference legs). One row per admitted session; deleting it releases the channel | `{tenant_id}`; `{did}`; `{created_at}` |
| `channel_allocation_history` (not created by the migration) | uuid | append-only periods of a workstation's channel count: `app_id`, `tenant_id`, `workstation_id`, `agency_id`, `channels`, `started_at`, `ended_at` (null while open). Written in the same transaction as every allocate, resize and release (a changed count closes the open period and opens a new one; a release closes it). The usage report computes `channelDays` from it (basis `allocation_history`); allocations that predate it have no period and are held for the whole range. Rows are never deleted. No index yet: add `{app_id, tenant_id, started_at}` if it grows | none |
| `resource_operations` | uuid | `app_id`, `kind` (`did_release`, `did_replace`, `did_bulk_assign`, `workstation_decommission`, `resync`), `state` (`pending`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`), `resource {type, id}`, `tenant_id`, `workstation_id`, `steps[]` (<= 200), `result`, `error`, `created_at`, `updated_at`, `created_by` | `{app_id, created_at -1}`; `{state, updated_at}` |
| `integration_changes` | `<appId>:<seq>` | `app_id`, `seq` (per-application, from `integration_counters`), `resource_type` (`workstation`, `agency`, `did`, `channel_allocation`, `sip_endpoint`, `whatsapp_account`, `entitlements`), `resource_id`, `version`, `op` (`upsert`, `delete`), `tenant_id`, `workstation_id`, `at`, `data` (the application-facing view at that version) | unique `{app_id, seq}`; TTL on `at`, 30 days |
| `integration_counters` | application id | `seq` (last issued change number) | the `_id` |
| `integration_sync_cursors` | application id | `last_cursor`, `last_changes_at`, `last_snapshot_at`, `last_snapshot_cursor`, `updated_at`, and per-resource snapshot markers `snapshots.<resource>` (extra field) | the `_id` |
| `integration_sync_logs` | uuid | `app_id`, `at`, `kind` (`snapshot`, `reconcile`, `resync`, `failure`), `result` (`ok`, `drift`, `failed`), `resource`, `detail` (<= 500), `counts`, `operation_id` | `{app_id, at -1}` |
| `integration_api_logs` | uuid | `app_id`, `at`, `method`, `route` (operation id), `path_template`, `status`, `duration_ms`, `tenant_id`, `workstation_id`, `ip`, `request_id`, `error_code`, `token_id`. **No bodies, no query strings, no headers** | `{app_id, at -1}`; TTL on `at`, 14 days |
| `integration_state` | application id | bootstrap evidence: `first_token_at`, `first_capabilities_at`, `webhook_verified_at`, `webhook_verified_endpoint_id`, `first_snapshot_at`, `activated_at`; the documentation Basic-auth hash `docs_basic_hash` (`scrypt$N$r$p$salt$hash`) and `docs_basic_set_at`; extra fields written by the integration: `health_state`, `health_changed_at`, `health_reasons`, `health_seq`, `usage_event` | the `_id` |

### New and changed fields of existing collections

`did_numbers` (validator re-applied with these as **optional** typed members, so every old row stays valid):

| Field | Meaning |
|---|---|
| `did_id` | uuid, unique when present (sparse unique index `did_id_unique`); the id used in API paths |
| `provider_status`, `provider_status_source` (`owner`, `migration`, `health_check`), `provider_status_at` | `pending_activation`, `active`, `suspended`, `invalid`, `disconnected`, `unknown` |
| `allocation_status` | `available`, `reserved`, `assigned`, `release_pending`, `quarantined`, `released`, `retired` |
| `operational_status`, `operational_status_at` | `ready`, `busy`, `degraded`, `unreachable`, `maintenance`, `unknown` |
| `health` | `{ state: ok|degraded|invalid, failure_class, failure_reason (<= 300), since }`. Not backfilled: a missing `health` means `ok` |
| `country` (ISO alpha-2), `region` (<= 60), `number_type` | `geographic`, `mobile`, `toll_free`, `national`, `unknown` |
| `capabilities` | `{ inbound, outbound, caller_id }` booleans |
| `sharing` | `dedicated` or `shared` (set by the owner only) |
| `max_concurrent`, `monthly_cost { amount_minor, currency }` | optional cap and recurring cost |
| `offered_app_ids[]` | owner-curated pool: applications that may see and take this DID when it is not assigned (<= 100) |
| `reservation_id`, `quarantine_until`, `last_verified_at`, `last_success_at`, `channel_pool_id` | lifecycle markers |
| `owner_maintenance` | boolean: the owner put the number into maintenance (Bizenly panel switch). While set, `operational_status` stays `maintenance` (the health check does not overwrite it) and the number is not offered for reservation or assignment (`409 did_not_eligible`). Not backfilled: a missing field means `false` |
| `meta` | free object (at most 20 keys with short string values, enforced by the API) |
| `version` | integer, incremented by every change |

New indexes on `did_numbers`: unique sparse `{did_id}`, `{allocation_status, provider_status, enabled}`, `{offered_app_ids}`. New index on `call_sessions`: `{did, state}` (partial: `did` is a string), used by the release checks and the per-DID concurrency.

Other optional fields (no validator change; the collections allow extra fields): `applications.allowed_cidrs` (array of at most 50 canonical CIDRs; empty means no restriction), `applications.token_ttl_seconds` (300 to 86400, default 3600), `tenants` and `voice_accounts` `disabled_by` now also accept `workstation`. On `external_workstations` (the validator allows extra members): `suspended_by` (`{ type, id }` of the owner, application or system that suspended or archived the row; absent on rows from before the review round, which an application may reactivate) and `mapping_disabled_tenant` (true when the mapping sync disabled an active tenant; the sync restores exactly that tenant when the workstation returns to the mapping). `channel_reservations` accepts the kind `conference_leg` and the members `token` and `leg_id` in the migration validator, so a database that ran an earlier build of 0018 needs the validator re-applied (the migration does this on a rerun; 0.9.0 is unreleased).

### Backfills (only where a field is missing)

| What | Rule |
|---|---|
| DID lifecycle fields | enabled DID: `provider_status: active` with `provider_status_source: migration` (the owner had put it in service); disabled: `unknown`. `allocation_status`: `assigned` when a `did_allocations` row exists, else `available`. `operational_status: unknown`, `sharing: dedicated`, all capabilities true, `offered_app_ids: []`, `version: 1`, a random `did_id` |
| History | one open `did_assignment_history` row per existing allocation (`started_at` = `allocated_at`, source `migration`) |
| Entitlements | a row for each existing Bizenly application with `allow_cross_workstation_internal_calls: true` (behaviour unchanged) and everything else denied |
| Workstations | `external_workstations` and `external_agencies` rows from existing Bizenly tenants (status `active` or `suspended`, source `owner_mapping`, version 1) |
| Race with a running 0.8.5 API | at the end of the migration, a number left `assigned` without an allocation goes back to `available`, and an open `migration` history row without an allocation is closed; the hourly reconciler repairs the same drift later (counter `assignment_history_closed`) |

### Retention

| Collection | Retention |
|---|---|
| `integration_changes` | 30 days (TTL); a consumer whose cursor is older must take a new snapshot (`410 cursor_expired`) |
| `integration_api_logs` | 14 days (TTL) |
| `integration_sync_logs`, `did_health_checks`, `resource_operations` | kept until the owner prunes; small |
| `did_assignment_history`, `did_quarantine_records`, `did_release_jobs`, `channel_allocation_history` | kept (history is never overwritten; call history and recordings of a former holder stay with that holder) |

### Specification section 26: name mapping

The specification lists table names. Where a collection already existed it was reused instead of duplicated.

| Spec name | Where it is |
|---|---|
| `integration_applications` | `applications` plus `integration_state` |
| `integration_api_clients` | `app_credentials` (existing) |
| `integration_scopes` | `applications.scopes` |
| `integration_capabilities` | computed on request (not stored) |
| `integration_webhooks` | `webhook_endpoints` (existing) |
| `integration_webhook_deliveries` | `webhook_deliveries` (existing) |
| `integration_sync_cursors`, `integration_sync_logs` | new, same names |
| `external_agencies`, `external_workstations` | new, same names |
| `voice_accounts` | existing |
| `workstation_resource_entitlements` | `channel_allocations` plus `app_entitlements` |
| `did_numbers` | existing, extended |
| `did_reservations`, `did_assignment_history`, `did_release_jobs`, `did_quarantine_records`, `did_health_checks` | new, same names |
| `did_assignments` | `did_allocations` (existing; the current assignment) plus `did_assignment_history` (all periods) |
| `channel_pools` | `app_entitlements.channels_*` |
| `channel_allocations`, `channel_reservations` | new, same names |
| `channel_usage_records`, `usage_records`, `billing_ledger` | existing billing collections (`usage_records`, `usage_ledger`, `usage_daily`, `invoices`) |
| `sip_endpoints` | `voice_accounts` (the SIP login and its state) and `sip_endpoints` (the rendered SIP endpoints of the SIP core) |
| `sip_endpoint_credentials` | the encrypted vault (existing) |
| `whatsapp_sip_accounts` | `meta_connections` (existing) |
| `ivr_workflows`, `ivr_workflow_versions`, `ivr_executions` | existing IVR collections (`ivr_flows`, `ivr_versions`, `ivr_runs`) |
| `ai_agent_profiles`, `ai_sessions`, `translation_sessions` | existing AI collections (`ai_agents`, `ai_agent_versions`, `ai_sessions`, `translation_sessions`) |
| `call_sessions`, `call_legs`, `call_events`, `call_recordings`, `call_transcripts`, `call_summaries` | existing call collections (`call_sessions` with the legs inside, `call_events`, `recordings`, `cdr_records`, `transcripts`, `transcript_segments`, `summaries`) |
| `resource_operations` | new, same name |
| `idempotency_records` | `idempotency_keys` (existing) |
| `audit_logs` | `audit_logs` (existing, hash chained) |
