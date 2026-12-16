# Changelog

All notable changes to this project. Dates are UTC.

## [0.9.1] - 2026-12-16

One-command install and upgrade from GitHub Releases (INS-14, ADR-141) and installer reliability (INS-15). No application change and no database migration (the newest is still `0018_bizenly_integration`). Tested with a fake release and local runs only: **no real server has run the one-command install**, and the first GitHub release (0.9.1) is created by the release workflow only after this commit is green in CI. (Added after publication: CI was green on `ed58946` and `v0.9.1` was published on 2026-12-16, unsigned because the signing secret is not set.)

### Added
- One-command install and upgrade: `curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash`. Options go after `bash -s --`. The same online mode starts when `install.sh` runs as a file with no `release/` directory next to it. It takes the newest stable GitHub release of `BetaZen-InfoTech/sip-server` (or `--release=X.Y.Z`), verifies it, unpacks it to `/root/betazen-sip-<version>` and runs the installer from that bundle. Running it again upgrades an installed server (data kept); an older release than the installed one is refused.
- Online options `--release=`, `--key-sha256=`, `--require-signature` and `--detach` (the systemd unit `betazen-install`, log followed; a second run of the command attaches to a run in progress).
- Release workflow `.github/workflows/release.yml`: after `ci` is green on `main`, publishes the release for the version in `package.json` if it has none yet. Files: `release-manifest.json`, `betazen-sip-<version>.tar.gz`, `install.sh`, `SHA256SUMS` and, for a signed release, `release-manifest.json.sig` and `release-signing.pub`. `scripts/release-assets.sh` collects and checks them; `scripts/release.env` holds the release metadata that `build-release.sh` reads.
- Release signing key: the public key is `release-signing.pub` (fingerprint `572c63a5982eccdab1fd3c8c1d4fe33071c9958c484841dc2cf88f1640ab522a`, built into `install.sh`). The workflow signs when the repository secret `RELEASE_SIGNING_KEY` is set; **it is not set yet, so releases are unsigned until the owner adds it**.
- Installer reliability: every `apt-get` call waits up to 10 minutes for the package lock and `apt-get update` is retried for about three minutes; an interrupted dpkg configuration is finished at the start of the package stage; downloads of Asterisk, Node.js and the MongoDB key are retried; with under 6 GB RAM and no swap a 2 GB `/swapfile` is created before the Asterisk build (an existing swap or `/swapfile` is never replaced, uninstall does not remove it) and the build jobs are capped by memory; the build prints a "still compiling" line every minute and shows the last 40 lines of its log on failure; the hostname is added to `/etc/hosts` when it does not resolve; a stage counter and the time per stage; the preflight checks that `nodejs.org` is reachable; the summary reminds about a provider firewall.
- Hardening from the review of this release: the release workflow signs in a job of its own that runs no npm (environment `release`), and a manual start is accepted from `main` only; the newest release is refused when it is older than `ONLINE_MIN_RELEASE`; `RELEASE_KEY` in a `--config` file counts as the expected key; the bundle is unpacked and checked in a staging directory and moved into place only when everything matched; one online run at a time; Ctrl+C during the Asterisk build stops the build too. Piped from `curl`, the script reads its own text to the end before the long work starts, so `curl` does not end with a write error (found by the Linux CI check).
- On a first interactive installation without `--domain` the installer asks for the base domain (Enter skips). It is not asked in unattended, `--check`, `--dry-run`, `--upgrade`, `--repair` or `--detach` runs.
- Tests: `apps/api/test/ops/online-install.spec.ts` (15), `apps/api/test/system/installer-helpers.spec.ts` (11) and `scripts/test-online-install.sh` (Linux, root, systemd; the CI job `installer-online`, result not recorded yet).
- Documentation: ADR-141, tracker rows INS-14 and INS-15, [docs/INSTALLATION.md](docs/INSTALLATION.md) section 0 and 17, [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) sections 13 and 14, [docs/SECURITY.md](docs/SECURITY.md) section 18, troubleshooting entries.

### Changed
- The `INSTALLER_DOMAIN` placeholder is gone from the documents: release hosting is GitHub Releases. `scripts/bootstrap.sh` and `scripts/publish-release.sh` stay as the documented way to serve releases from your own HTTPS host and for the Update Center feed.
- `install.sh` can run from a pipe (it has no file of its own); `--help` then prints a short usage text.
- CI runs `bash -n` on every script in `scripts/`, runs `scripts/test-installer-flags.sh` as a step, and has the new job `installer-online`.

### Known gaps
- Trust: a signed release is verified with Ed25519 against the release key and the key is pinned on a first install. An unsigned release is accepted on a server that pins no key, with a warning, and is then checked by SHA-256 only, so the install trusts GitHub over HTTPS (`--require-signature` refuses it). Piping a script into a root shell trusts the transport; download, read and then run it if that matters ([docs/SECURITY.md](docs/SECURITY.md) section 18).
- The Update Center in the panel reads its own feed layout (`<base>/<channel>/release-manifest.json`, no redirects) and does not read GitHub Releases yet. Upgrade by running the one-command line again, or use a mirror made with `publish-release.sh`.
- Not run on a real Ubuntu server: the one-command install, the swap file, dpkg recovery, hostname fix, apt lock wait and `--detach` paths. INS-11 and INS-13 stay as they were.
- Key rotation: servers that pinned the old key need `sudo bash install.sh --release-key=FILE` on the console ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) section 13).

## [0.9.0] - 2026-12-15

Bizenly deep integration. Built and tested against stubs; **not verified live**: no real Bizenly backend, Meta account, operator trunk or phone was used. Migration `0018_bizenly_integration` (additive, idempotent, **irreversible**: the way back is the pre-upgrade backup, so the release is built with `IRREVERSIBLE_MIGRATIONS=0018_bizenly_integration`). Existing routes, scopes, error codes, token formats and webhook field names are unchanged; the nginx public API snippet gains a `/docs/bizenly` location. See [docs/BIZENLY_UPGRADE_PLAN.md](docs/BIZENLY_UPGRADE_PLAN.md) and [docs/BIZENLY_INTEGRATION.md](docs/BIZENLY_INTEGRATION.md).

### Added
- Namespace `/v1/integrations/bizenly` (57 routes) for applications of kind `bizenly`: capabilities, health, resources, entitlements, agencies, workstations (provision, update, suspend, reactivate, archive, decommission), DIDs (reserve, assign, bulk assign, transfer, release, replace, verify), channels, SIP endpoints, WhatsApp SIP, webhooks, sync and operations, with optimistic versions and an integration version header.
- DIDs have three separate statuses (provider, allocation, operational) plus health, history, a release workflow with quarantine, invalid-DID detection and replacement.
- Owner-set entitlements per application (deny by default), channel allocations per workstation and an atomic live capacity gate.
- Change feed, snapshot, cursors, reconciliation and a resync; new webhook events and optional envelope fields (`workstationId`, `agencyId`, `resource`, `correlationId`). Ordering is not globally guaranteed.
- Per-application IP allow-list, token lifetime, credential rotation with overlap, an API request log, and API-registered webhooks with an owner host allow-list.
- Call control and recording routes in the common `/v1` API (hold, mute, DTMF, transfers, park, merge, conference, recording control, CDR, quality, summary).
- Documentation portal at `/docs/bizenly`, a downloadable integration package and a Bizenly implementation prompt generator, all generated from the live contract.
- Admin panel: Integrations, Bizenly integration with 25 sections plus Operations; owner admin API `/admin/v1/bizenly/:appId`.
- TypeScript and Dart SDK wrappers, a backend example and a Flutter example.
- Documentation: `BIZENLY_UPGRADE_PLAN.md`, ADR-125 to ADR-140, tracker rows BZ-01 to BZ-27.
- `GET dids/:id/usage` (usage and cost of one DID), eleven IVR application routes under `/v1/ivr` (archive, unarchive, validate, versions, prompts, prompt audio upload, synthesize and download, runs, callbacks), the event `billing.adjusted`, and a per-endpoint DTMF mode (`dtmfMode`: `rfc4733` default, `inband`, `info`, `auto`; WebRTC always `rfc4733`) on voice accounts, SIP endpoints and the owner SIP page.
- Owner controls in the Bizenly panel: release workflow with retry, force and cancel, and a DID maintenance switch.
- New collection `channel_allocation_history` (append-only periods of each channel allocation); new fields `did_numbers.owner_maintenance`, `external_workstations.suspended_by` and `external_workstations.mapping_disabled_tenant`.

### Changed
- Mapping limit: up to 1000 agencies (5000 workstations in total).
- DID rental is rated from the assignment history.
- Owner DID allocate and release go through the new lifecycle service (same contract).
- A suspended workstation now really disables its voice accounts, devices and WhatsApp routing.

### Review fixes
A review round after the first implementation found and fixed these. Each has a targeted spec unless noted; none was run against a real Bizenly, Meta account, trunk or phone, and nothing is VERIFIED.

Security:
- An application can no longer undo a suspension or archive made by the owner (`403 suspended_by_owner`).
- Idempotency keys are now bound to the token binding, so a differently bound token can never replay another binding's stored response (`422 idempotency_key_reused`). Unbound tokens keep the 0.8.5 request hash, so a retry that crosses the upgrade still replays.
- Recording routes no longer allow unbound tokens when binding is required; voice-account tokens are refused on workstation-wide Bizenly reads; an application cannot pause or stop a mandatory recording; recording playback is limited per token and in time; the nginx `/v1/` log no longer writes the query string, so a recording token in `?t=` is not logged.
- Lowering the token lifetime also shortens tokens that were already issued.
- `sync/resync` needs `workstations:manage`.
- Reserving or assigning a number that another application holds now answers 404 instead of a revealing 409.
- A disabled application no longer starts the IVR or AI flow of its routed numbers.
- The docs portal's Basic-auth limiter counts an IPv6 /64 as one source, the failure table is capped and passwords are checked asynchronously; the self-service webhook host policy is re-checked every minute for the life of an endpoint.
- The Bizenly panel's Live Calls and WhatsApp SIP pages list only the application's own data (their control actions still use the owner-wide routes).

Correctness:
- The release button of the Bizenly panel runs the release workflow (live-call policy, cleanup, quarantine) instead of freeing the number at once; the workflow rechecks the allocation, so a stale job cannot touch the next holder; an owner release cancels an open job; failed jobs of a previous holder are cancelled.
- A DID replacement that fails at the routing copy gives the unused new number back; a failure after the copy never takes the new number away (the operation fails with both numbers assigned). The replacement does not count against `maxDids`.
- A tenant the owner disabled before the upgrade cannot be reactivated by the application (`403 suspended_by_owner`); the owner disabling a tenant takes over a suspension the application made; the owner enabling a tenant also brings an archived workstation back.
- AI, translation and conference limits of a new channel allocation start as `null` (no limit of the workstation's own) instead of 0 or the application's whole total; `null` removes a limit, `0` means none.
- The documentation portal checks one password at a time per source, so a parallel burst cannot pass the failure lockout.
- Conference legs are enforced live; AI and translation session slots are taken before a call is answered or dialled and cannot be freed by a stop/start race; the monthly AI budget is enforced; a refused API call or an insert failure no longer leaks a channel; a merged call keeps its channel; allocation changes are serialised; omitted `aiSessions`, `translationSessions` and `conferenceLegs` keep their current value instead of becoming 0 (the panel form now leaves them blank).
- Channel recurring usage follows the allocation history (`basis` is now `allocation_history`).
- Per-DID concurrency counts outbound calls that present the number, including calls dialled from a SIP phone; DID health ignores the controller's own policy refusals and receives call outcomes; an owner maintenance flag is no longer overwritten by the health check.
- The first mapping sync no longer leaves a 0.8 tenant permanently disabled, and the owner's tenant switch moves the workstation row too; migration 0018 tolerates a still-running 0.8.5 API; the reconciler closes assignment-history rows that have no allocation.
- New events and fields: `sip.endpoint.registered` and `unregistered` (30-second presence job), `whatsapp.sip.activated`, `billing.adjusted`, and the extra fields of the WhatsApp account view (SIP host, transport, media encryption, calling status and eligibility, outbound, route, webhook verification time, last check, last error); the change feed now carries SIP endpoint rows from voice-account, workstation and DID changes.
- The docs package, prompt and zip use the active API host; the prompt generator fails when it names an event or error code that does not exist.
- A shutdown no longer waits for running scheduler jobs for more than 2 seconds.

Public contract changes in the review round (the generated SDK files and reference must be regenerated): new route `bzGetDidUsage` and model `BzDidUsage`; eleven IVR routes; `bzSyncResync` scope; `BzWebhookAction.delivered` and `httpStatus`; new fields of `BzWhatsappSipAccount`; `dtmfMode` on `VoiceAccount`, `BzSipEndpoint` and the create inputs; `basis: allocation_history` in the usage report.

Panel specs: the Playwright specs for the Bizenly pages were run on chromium locally on the final build together with the rest of the browser suite: 50 passed, 0 failed, 2 skipped (an earlier run found three panel defects, fixed before it).

### Known limits
- Not emitted (no signal): `trunk.status.changed`.
- No synchronous per-call routing callback; deadlines are the ring and fallback timers.
- No typed per-event payload schemas; no per-application documentation portal mode; no audio playback into human calls.
- Channel recurring charges are reported from history but not billed by the rater; internal calls are not counted against channels.
- The browser specs have not been run on the other four browsers; the full suite and the live checks of 0.9.0 are not part of this entry.

## [0.8.5] - 2026-12-14

Two low-severity fixes from a fourth bug-hunt round (call runtime, admin panel, remaining backend). No migration, no change to the API shape.

### Fixed
- In-panel documentation: the table of contents and `#anchor` links for repeated headings (for example the many `### Fixed` headings in this changelog) now resolve to the right occurrence. The contents builder did not apply the same duplicate-slug suffixing the renderer uses for heading ids, so every duplicate pointed at the first occurrence and later sections could not be reached from the contents or a link.

### Changed
- Call supervision: on a mid-call switch to barge, the monitoring notice now plays before the supervisor is moved into the main audio path, matching the start-of-session order. If the notice cannot play, the supervisor does not enter the audio path (consistent fail-closed consent).

## [0.8.4] - 2026-12-14

A security-recovery fix from the auth bug-hunt, and a release-hygiene fix. No migration, no change to the API shape.

### Fixed
- Owner lockout recovery (SEC-13): the login brute-force throttle has a global "owner" bucket that also stops distributed guessing, but it is a hard lock, so a flood of failed passwords from several addresses could deny the sole owner a fresh login for the lock window — including the console-token path, which also begins with the password step — and the only way to clear it was `owner reset`, which deletes the account. A new non-destructive console command, `betazen-sip owner unlock`, clears the locks so the owner (who holds root on the server, the stronger factor) can sign in again. The throttle policy is unchanged, so an attacker gains nothing.
- The generated Dart SDK model file carried an out-of-date API version; it now matches the release version like the TypeScript SDK (the SDK-match check in CI gates this).

## [0.8.3] - 2026-12-14

Two bug-hunt fixes on the install and operations surface. No migration, no change to the API shape.

### Fixed
- Installer health check: the ARI authentication probe captured curl's output in a plain assignment, so under `set -Eeuo pipefail` an unreachable ARI (for example during `--upgrade` before Asterisk is up) made curl exit non-zero, aborted the whole health stage, and reported `BZ-INSTALL-RESULT failed stage=health` — skipping every later check and the summary. The capture now tolerates the failure like its sibling probes and records the problem instead.
- Update/restore mutual exclusion: the guard that forbids an upgrade (or rollback) and a restore at the same time read the other collection and then inserted its own run in two non-atomic steps, so two operations started in the same instant could both pass the guard before either claimed its lock and then run together (a database migration against a database restore). Each side now re-checks after claiming its own lock and stands down — removing the run it just created — if the other is present; if both raced, both stand down and the owner retries.

## [0.8.2] - 2026-12-14

A new shell for the admin panel. No migration, no change to the API.

### Changed
- The sidebar groups its links in eight labelled sections (Overview, Setup & Server, Network, Telephony, AI & Voice, Operations, Integrations, System). Page addresses are unchanged.
- The sidebar and the page scroll independently; the header stays in place.
- On phones the menu opens as a drawer over the page. Escape, a tap outside or choosing a page closes it, and the keyboard focus moves into it and back.

### Fixed
- A page now always opens at its top, whatever the scroll position of the page before it.

## [0.8.1] - 2026-12-14

Attended transfer, call park and encryption of recordings at rest, with one installer security fix.

### Read this before upgrading
- **Recordings.** Recordings that finish after the upgrade are encrypted, and their plain files are removed once the encrypted copy was checked. Existing recordings stay as they are and stay playable; start the conversion on the Recordings tab when you want them encrypted. The conversion needs free disk space for the largest single recording. From now on recordings can only be read with the master key file: keep a backup of this server (every backup contains it) and your owner passphrase.
- **No way back by code alone.** Migration `0017` cannot be undone. The Update Center makes a backup before it upgrades. If you run `install.sh` by hand, make a backup first: restoring it is the only way back to 0.8.0.

### Added
- **Attended transfer and call park (CALL-03).** The other party goes on hold while the agent talks to the target; the owner then completes or cancels. A busy, unanswered or hung-up target, an agent or party hanging up, a double complete, complete racing cancel and an API restart in the middle are all handled; it stays one session with one set of final events and no extra channel counted. A call can be parked on hold music and retrieved to an internal endpoint; when the time runs out the parking phone is rung back, and otherwise the call ends with the reason `park_timeout`. New admin API routes (`transfer/attended`, `transfer/complete`, `transfer/cancel`, `park`, `retrieve`, `GET /calls/parked`), panel controls in Calls, Live, and webhook events `call.consult_started`, `call.transfer_failed`, `call.parked`, `call.park_retrieved`, `call.park_timeout`. A failed blind transfer now also reaches applications as `call.transfer_failed`. No migration.
- **Encryption of recordings at rest (SEC-17, ADR-123).**
  - A finished recording (also voicemail and the tracks of translated calls) is encrypted with a key of its own, wrapped by the master key. Playback, download, transcription, retention, erasure, backup and restore work with encrypted and plain recordings.
  - The Recordings tab shows how each recording is stored, what is waiting, and problems, and has a background conversion for older recordings (start, pause, progress; slower while calls are live).
  - Playback supports seeking (HTTP Range). A playback link that was used stays valid for the length of the recording.
  - "Re-encrypt now" also re-wraps the recording keys. The Secrets page lists the master-key versions that are still needed.
  - A plain file still exists while the call runs, and deleting a file does not erase an SSD.
  - Migration `0017`.

### Fixed
- **Security: release archive check.** `bootstrap.sh` and the update helper refuse an archive that holds links or files outside its own folder. On Linux, an archive with such an entry near the start and thousands of entries after it could pass this check, because the checking command was ended early. The signature and sha256 checks were not affected.
- **Installer faults found by the first live upgrade to 0.8.0.**
  - The nginx rule for voice prompt uploads was not valid nginx syntax (an unquoted `{` in a regular expression), so `s130_admin_site` stopped every installation and upgrade to 0.8.0. The previous nginx files were restored.
  - coturn could never be enabled: the check for a wildcard address also read the peer column, which is always `0.0.0.0:*`.
  - On a server without a VPN interface, `s155_network` printed a line of warnings made of its own error text.
- A backup with recordings no longer fails because a recording was still being written, or was deleted by the retention rule, while the archive was made.
- The device selector on the Hardware page's MikroTik tab has a proper name for screen readers.

## [0.8.0] - 2026-12-13

Phases 5, 11, 13 and 15, a gap round over the whole blueprint, and two cross-cutting bug hunts.

### Read this before upgrading from 0.6.x or 0.7.0
- **WebSocket tickets.** If endpoints or voice accounts already exist, `rtc.ws_ticket` starts in monitor mode: connections without a ticket are logged, not refused. Seven days after the upgrade it enforces by itself. Update your applications to request a ticket before then.
- **Endpoint limits.** Existing installations get loose per-endpoint defaults (100 calls per second, 1000 concurrent calls), so no call that works today is refused. Tighten them under Security > Limits.
- **fail2ban SIP jail.** On an upgrade the jail is written disabled. Enable it from the panel after you have checked that your carriers and offices are on the allow list.
- **Transcripts.** New transcripts and summaries are stored encrypted. Older ones stay readable through the `legacyLiveTranscripts` setting.
- **Application tokens.** A token whose credential was revoked, or whose scopes were narrowed, stops working at once. Applications must be ready to request a new token.
- **Services.** The hardening stage restarts a service only when its settings changed. Asterisk and coturn are not restarted while Asterisk has active calls (or while the call count cannot be read); the next installer run then restarts them. MongoDB restarts normally (the API reconnects). The API itself restarts on every upgrade, so upgrade in a quiet period.

### Added
- **Network, VPN and hardware (Phase 5).**
  - Network planner with address allocation and conflict detection; WireGuard interfaces and peers; firewall rules with a preview and a lock-out guard.
  - Every network change needs a confirmation within a time window, or it is rolled back. A recovery unit (`betazen-net-recover.service`) restores the last confirmed state after a failed change.
  - Hardware inventory, cabling, carrier handoff sheets, and a Downloads Center that generates `.conf`, `.rsc`, `.json`, `.yaml` and `.sh` files from the validated plan. Plans can be exported and imported; a failed import undoes what it created.
  - MikroTik CRS326 and CCR2004 guides. RouterOS files are generated for the owner to apply; the controller does not log in to the routers.
- **Meta WhatsApp, Bizenly and WAapi (Phase 11).**
  - WhatsApp Business Calling connections with a setup wizard, a TLS SIP trunk per connection, call permissions, signed Meta webhooks, and inbound and business-initiated calls. Without Meta credentials the panel shows BLOCKED, not a simulated result.
  - Bizenly and WAapi application profiles. Every `/v1` request is bound to its agency, workstation, tenant and voice account. QR-based WhatsApp cannot be chosen for calling.
- **Security hardening (Phase 13).**
  - SIP fraud guard: destination classes, rate windows, spend caps per application and endpoint, and automatic suspension.
  - WebSocket tickets for `/rtc/ws` and the event stream, security keys (WebAuthn), step-up for critical operations, and a Security and testing guide in the panel.
- **Setup and operations (Phase 15).**
  - Setup wizard, server and SSH management (key-only login with a confirmation window), Documentation Center, Diagnostics with a test catalog, Configuration Center with drift detection, and a Command Center for privileged jobs.
- **Gap round.**
  - Installer `--repair` and `--config`, a bootstrap script and a release publishing script.
  - Trunks created from a carrier handoff, DID import and export, business hours and fallback per DID, a Channels view.
  - DNS providers (Cloudflare and PowerDNS), "Renew now", certificate diagnostics and a TLS test per service.
  - New IVR nodes (queue, voicemail, callback, API tool), ring-offer handover from an IVR or AI call to a person.
  - Azure and Google AI adapters, recordings of the translated track.
  - Migrations `0010` to `0016`.

### Fixed (two bug hunts, 103 findings)
- **Calls.**
  - Two INVITEs of the same WhatsApp call that arrive together now ring one agent only; a database error during that claim refuses the INVITE instead of letting both through.
  - A cancelled handover offer invalidates a claim that was already made, so a second person cannot join.
  - A device that drops its join before the call is touched no longer ends the caller's call (also when Asterisk answers 409 or 412).
  - The DID "after X seconds" fallback also applies to calls that ring through push.
  - A business-initiated WhatsApp call nobody answered ends as `call.failed` with reason `not_answered` (if the event cannot be published, the next sweep tries again).
  - A business-initiated WhatsApp call that is refused after the employee answered (consent withdrawn, opt-out, connection or endpoint no longer available, policy, kill switch, capacity, fraud limits, or an internal error) now sends the application `call.failed`. Before, the application heard nothing, and some of these requests stayed `linked` for good.
  - A handover offer no longer replaces a ring that is waiting for its agent to reconnect (the call stayed on hold music with owner commands refused). When a handover offer replaces an earlier one while its push is on the way, only the devices that got the old push are cancelled.
  - The spend estimate of a call that was admitted and then refused is released. An extra leg an IVR or AI dials that is refused (capacity or calls per second) no longer releases the estimate of the whole live call.
  - A webhook attempt ends within 30 seconds, inside the worker's lease, so an event is not sent twice.
  - After an API restart: calls that survived count against the channel limits from the first moment; an IVR or AI call, also one already handed over to a person, is no longer ended because a leg it dialled earlier (and that never joined) had hung up; legs it dialled on a trunk are counted and priced again; a handover offer that was open across the restart is withdrawn and the IVR or AI is told it failed (it decides what happens next); calls that ended while the link was down are not ended a second time.
  - A call that became final without its `ended` event (the process stopped between the two writes) gets the event at the next start (`merged_into` for a merged call, `refused` for a call refused at the door), so the application's final webhook and the usage count are not lost.
- **Security.**
  - Erasure requests delete AI transcripts, segments and summaries of the erased calls.
  - Re-encryption to the current master key no longer skips secrets that hold both old and current key versions.
  - Meta provisioning through `/v1` refuses a tenant outside the token's binding.
  - Both SDKs refuse to verify a webhook with an empty signing secret.
  - A burst of TURN credential requests larger than the hourly limit admitted nobody; it now admits up to the limit. The limit is still never exceeded.
  - A WhatsApp connection without its Meta app secret answers Meta's own webhook with 503 (Meta retries) until the secret is stored, and the `/v1` relay (`POST /v1/integrations/meta/webhook-relay`) with 409 `meta_not_ready`. Neither counts a signature failure. `meta_not_ready` is now in that route's documented errors (OpenAPI and SDK error lists).
  - Live job output stops about 2 seconds after the owner session ends, and an open stream no longer keeps an unattended session alive.
  - A job event stream that fails while its headers are being sent no longer keeps its place in the limit of open streams.
  - Job output redaction also covers `--password X` options, escaped JSON, values cut off at the end of a line, and secrets in very long lines.
- **Panel.**
  - The Diagnostics and Downloads pages no longer go blank on first load.
  - The Setup Center no longer shows a "checks just ran" error to someone who only opened the page.
  - The Setup Center checklist reports operator trunks, the WireGuard site link, WhatsApp calling and AI providers from what is configured, instead of "arrives in a later release". New items: `telephony.trunks`, `telephony.vpn`, `integrations.whatsapp`, `integrations.ai` and `security.ws_tickets` (a warning while WebSocket tickets are in monitor mode, done in enforce).
  - `GET /admin/v1/setup/status` has a new status, `optional`. The WireGuard link, WhatsApp calling and AI providers are `optional` when not set up (a disabled WireGuard interface is optional too) and are left out of the readiness count. Operator trunks stay `action_required` until one is enabled.
  - Two declared LAN ranges can no longer overlap in the network planner.
  - On phones the Jobs page no longer scrolls sideways.
  - Barge needs a confirmation. Pages that hid a failed request now show the error with a Retry.
  - A slow older response no longer overwrites a newer filtered job list.
  - Security > Limits has "Load more" paging, and a filter change while a page is loading no longer mixes two lists.
  - MikroTik Manager: verifying by pasted device output works (the page sent a value the API refused), and the bridge list can be pasted too.
  - The Hardware page has fields for a switch's management VLAN, port and address. Without them, MikroTik Manager warns and asks for a confirmation before it generates the VLAN filtering file, which can lock you out of the switch.
  - Generating the default MikroTik files no longer fails as a whole when one cannot be made yet; the page lists what was skipped and why. The import command names the file exactly as it is downloaded, and the page shows the right order for the router's WireGuard key.
- **Jobs, erasure and IVR.**
  - Job requests are strict: unknown fields are refused.
  - A retry after a request that started a job and then failed returns that job instead of starting a second one.
  - An update run whose failure cannot be recorded (the database is away, or the API is stopping) is logged and no longer raises an unhandled error that could end the API process.
  - An invalid cursor on the network artifacts list answers `validation_failed` instead of being ignored.
  - The erasure result counts gain `transcriptsDeleted`, and the subject-data export gains a `notIncluded` list.
  - A repeated IVR callback step with the same id is not scheduled twice.
  - A push that finishes after its offer ended is cancelled again.
- **Installer and helper.**
  - The preflight accepts the WireGuard port of an existing installation. On an upgrade of an already-built server it no longer needs `downloads.asterisk.org` or the MongoDB key URL.
  - `turn-apply` restarts coturn only when its files changed, a renewed TLS certificate or an upgraded coturn package is newer than the running process, or coturn was not running. The TURN egress rules are reloaded on every run.
  - A hardening restart put off because of active calls is done by the next installer run.
  - A bundle without a signed manifest while a release key is pinned now warns (the bundle's sha256 is the check).
  - A failed `turn-apply` makes the coturn health checks warn instead of fail.
  - A failed migration prints that the previous release may not start and that the installer should be run again.
  - `/var/log/asterisk` keeps mode 0750 on every run, and needrestart does not restart services in the middle of an upgrade.

### Known limits of this release
- A backup imported without an authentication code is treated as local after a database restore.
- Several list routes (workstations, hardware, allocations, disclosure templates) are not paged.
- A Bizenly application can provision a WhatsApp connection for any phone number id in one of its own workstation tenants: the Bizenly mapping has no list of WhatsApp numbers yet. The Meta WhatsApp and WAapi kinds are tied to their mapped number.
- Kamailio and RTPengine are not shipped. Asterisk handles signalling and media on the single server.
- The SDK packages are versioned separately from the server and were not bumped (`sdk/typescript` 0.1.0, `sdk/dart` 0.6.0), although both webhook verifiers now refuse an empty secret.
- Not exercised against real services in this release: carrier trunks, Meta, AI providers, SMTP, DNS provider tokens, and the signed release hosting. Each is marked BLOCKED in `docs/IMPLEMENTATION_STATUS.md` with what it needs.

## [0.7.0] - 2026-12-10

Phases 9, 10 and 12, built in parallel (for each phase: one designer, three builders, an integrator, two reviewers and a fixer) and merged into one release.

### Added
- **WebRTC and mobile calling (Phase 9).**
  - Signalling and media:
    - an nginx WSS proxy at `/rtc/ws` to Asterisk;
    - coturn with time-limited credentials, refusing to relay to private or loopback ranges.
  - Installer and helper: stages `s118_webrtc` and `s145_turn_tls`, helper commands `turn-apply` and `turn-status`.
  - Incoming-call ring sessions:
    - one original call session, and the first answer wins (the others get `409 already_answered`);
    - a single-use join token;
    - reject, rejoin after a drop, timeout to missed call and an optional SIP fallback.
  - A device registry with push tokens in the vault; optional direct FCM and APNs VoIP.
  - `/v1` routes: `webrtc/session`, `devices/*`, `calls/:id/answer|reject|rejoin|ring`.
  - Admin panel: a "WebRTC & Devices" page with a browser softphone.
  - A Flutter sample in `examples/flutter_calling`.
  - Migration `0007_webrtc_ring`.
- **IVR, AI calling and translation (Phase 10).**
  - IVR flows:
    - versioned graphs with a validator, a simulator and publish/rollback;
    - multilingual menus;
    - routing a DID number to a flow;
    - prompts by upload or text-to-speech.
  - AI providers (OpenAI, Deepgram, ElevenLabs, Gemini, Google Translate): keys stored write-only in the vault, and a test call to the real provider.
  - AI voice agents, through ARI External Media over loopback:
    - barge-in, handover to a person or an IVR flow;
    - budgets and a fallback provider.
  - Two-way live translation with each direction's audio kept apart.
  - Transcripts and summaries, marked as AI-generated.
  - Compliance:
    - an AI disclosure prompt before the AI speaks;
    - the owner must acknowledge data processing before any call audio leaves the server.
  - Installer stage `s118_voice_media` and migration `0008_ai_ivr`.
- **Monitoring, billing, backup and recovery (Phase 12).**
  - Monitoring:
    - Prometheus metrics on 127.0.0.1 only and a monitoring dashboard;
    - 19 alert rules with email alerts (BLOCKED until SMTP is configured).
  - Billing:
    - versioned rate cards, with money stored as integer micro-units;
    - usage records per call leg, an insert-only ledger, usage statements and reconciliation;
    - `/v1/billing/*`.
  - Backups:
    - encrypted with age to two recipients (the server key and an owner passphrase);
    - a restore drill, and restore with a snapshot taken first and automatic rollback;
    - optional S3-compatible off-site copies.
  - Update Center: Ed25519-signed manifests, downgrade refused, backup and call drain before an upgrade, code rollback.
  - Recovery Center.
  - Compliance: disclosures, a per-application do-not-call list (`/v1/compliance/opt-outs`), retention, erasure and export.
  - Installer stage `s150_ops` with `--upgrade`, `--rollback` and `--release-key=`.
  - Migration `0009_ops_billing`.

### Fixed before release (found by the reviewers)
- **Phase 9:**
  - Every carrier trunk is now identified by IP address only. Before, a trunk without CIDRs could be reached over WSS by user name.
  - A call to another tenant's claim-mode account was offered with the caller's tenant.
  - An owner's device revocation was undone when the app registered again.
  - Fallback ring sessions never settled.
  - `call.ring_cancelled` could be sent twice.
- **Phase 10:**
  - The installer stage was inside a heredoc, so every install would have failed.
  - A handover did not stop the AI worker.
  - Daily AI budgets were only checked at session start.
  - An application could hand a call over to an IVR flow it does not own.
  - IVR recovery ignored the pinned version.
  - Refused calls kept a voice session.
  - DID routes outlived the number allocation.
  - The endpoint ownership check was inverted.
  - Provider allow-lists could be changed without step-up.
- **Phase 12:**
  - A restore that was canceled during the call drain still ran.
  - Automatic rollback did not check migrations.
  - A restore could write to other databases in the archive.
  - The curl config of `backup-fetch` could be injected through a secret.
  - The update helper accepted downgrades.
  - Any application could block numbers for all applications.
  - Unrated usage wrote ledger entries.
  - Late CDRs were ignored.
  - Reconciliation had a 1 % tolerance.

- **Found by the browser tests after the merge:**
  - Editing an alert rule failed with a database error.
  - Opening a newly created AI agent crashed the editor.
  - The rate card simulator showed "unrated" for a rated result.

### Still open (residual risks and gaps)
- **Desk-phone and app SIP endpoints can be reached over `/rtc/ws` (WSS) with their digest credentials.** Carrier trunks are not exposed. A ticketed WebSocket is planned for Phase 13. Until then, use long random SIP passwords.
- TURN has no per-credential quota, and its relay can reach all Asterisk RTP ports. The APNs topic is not checked against the bundle id.
- The circuit breaker is not used for STT, LLM or realtime. Live transcripts are stored even when transcription is off. The AI disclosure text is set by the application.
- IVR prompt audio (`/var/lib/betazen-prompts`) is not included in encrypted backups.
- Local backup pruning can remove a backup that has not been uploaded off-site yet. Imported archives are not authenticated by HMAC.
- Live checks on the dev server for the new features are listed in docs/TESTING.md. Real push, provider, SMTP and S3 delivery need owner credentials.

## [0.6.1] - 2026-12-10

### Added
- **Trusted certificate from the installer.**
  - A new option `install.sh --domain=<domain>`, optionally with `--acme-email=<email>`. The domain is remembered for later runs.
  - A new stage `s140_domain_tls`, run on every installer run and upgrade:
    - runs the panel's DNS check (`betazen-sip domain-auto`);
    - when `sip-admin` points here, issues a Let's Encrypt certificate for `sip-admin`, plus `sip-api` if it points here too;
    - serves both names with it and checks the result over HTTPS.
  - A domain the owner saved in the admin panel is used without the flag.
  - A run where the certificate is already valid changes nothing.
  - A DNS or certificate problem prints a warning but never fails the run.
  - The installation summary shows the trusted hostname.

### Fixed
- **The admin domain stayed on the self-signed certificate.** On the dev server, DNS and port 80 were correct, but the certificate was never requested: until now this was a manual step in Domains & SSL. Certificate Transparency logs showed no certificate ever issued for the hostname.

## [0.6.0] - 2026-12-10

Phase 8: API gateway, application integration and webhooks. One designer, three builders, an integrator, two reviewers and a fixer.

### Added
- **Tenants and voice accounts:**
  - tenants are created from an application's mapped workstations;
  - voice accounts are SIP endpoints owned by an application and a tenant; the password is shown once;
  - DID allocation and release per application.
- **Per-application policy:** outbound on/off, allowed prefixes, concurrent calls, calls per minute, voice-account and DID quotas.
- **`/v1` API:**
  - 22 routes with per-route scopes, including `POST /v1/calls`;
  - idempotency keys, rate-limit headers and usage counters;
  - every foreign id returns 404;
  - an OpenAPI document generated from the same route table;
  - TypeScript and Dart SDKs.
- **Events:**
  - call events and their webhook rows are written in one transaction (outbox);
  - a delivery worker with leased retries, backoff, dead letters and replay;
  - SSRF checks on every attempt;
  - webhook secret rotation with an overlap window;
  - a WebSocket stream `/v1/events` with resume and backpressure.
- **Panel:**
  - Tenants, Voice Accounts, Numbers, Policy, Deliveries and Usage tabs on the Applications page;
  - an API reference page.
- Migration `0006` with nine new collections. The service role can insert into `event_outbox` but not update it.

### Fixed before release (from the reviews)
- **Toll fraud.** Voice-account SIP phones could still dial out after the owner disabled their application or turned outbound off. Outbound calls from an application's endpoint now check, at call time, the application, the tenant, `allowOutbound` and the live prefixes, and are refused if the check fails or errors.
- Concurrent creates could exceed the voice-account quota.
- An audit write failure after a placed call could make a retry place a second call.
- Failed calls were counted twice in usage.
- An application could re-enable a voice account the owner had disabled.
- A disabled tenant could still rotate or update its voice accounts.
- `/v1` originate now returns 503 when the call runtime is not in controlled mode.
- Burst connections could exceed the WebSocket caps.
- Webhook usage was counted after the delivery lease had been lost.

### Still open
- On the plain SIP path, per-application concurrent-call and calls-per-minute limits are not enforced.
- Disabling an application does not switch its SIP accounts off. They can still register and make internal calls, but outbound is refused.
- In direct mode, or while the ARI app is down, internal calls between applications are not isolated. This needs a per-application dialplan context.
- An endpoint left behind by a crash during voice-account creation is not swept.
- The live checks on the dev server listed in `docs/TESTING.md` have not been run yet.

### Tests
- API: 39 suites, 505 passed, 2 skipped.
- Browser: Chrome and Android passed, 14 passed and 1 skipped each.
- Firefox, Safari and iPhone were not run for this release.

## [0.5.3] - 2026-12-10

Found by the Phase 7 live test on the dev server (real Asterisk 22.12, ARI and MongoDB).

### Fixed
- **No CDR rows were written.**
  - Asterisk had declined to start `cdr_custom` at boot, because its configuration file did not exist yet. The installer then wrote the configuration but only tried `module reload`, which cannot start a declined module.
  - The installer's module check also counted a listed module as loaded even when it was "Not Running", so both the stage and the health check reported OK.
  - The installer now:
    - starts `cdr_custom` with `module load` after writing its configuration;
    - counts only running modules;
    - warns when the CDR backend still does not run.

### Verified live
- An internal call through the runtime:
  - Stasis, bridge, 400 RTP packets each way, normal completion.
  - The call survives an API restart in the middle with media flowing; the runtime reconnects.
- Outbound refusals:
  - an outbound call the database does not allow is refused (403), stored and audited;
  - with the runtime stopped, outbound is refused with 503 (fail closed).
- With the runtime stopped, internal calls fall back to a direct Dial.

## [0.5.2] - 2026-12-10

Phase 7: call control, recording and CDR. Built by three builders, reviewed by two verifiers and a security reviewer; 33 findings, of which the real ones were fixed before release (open items are listed at the end).

### Added
- **Call runtime.** An ARI Stasis application `bz-calls` runs inside the API process and connects to Asterisk over loopback only.
  - Asterisk configuration has two modes:
    - **controlled** (the new default) sends internal, inbound and outbound calls through the runtime;
    - **direct** is the Phase 6 dialplan, byte for byte.
  - When the runtime is down, internal and inbound calls fall back to a plain `Dial`, and outbound calls are refused with cause 34 (fail closed).
  - After an API or Asterisk restart the runtime reconciles: it closes the calls it lost, continues inbound calls it cannot control, and hangs up outbound calls it cannot control.
- **Call control** from the new **Calls** page and `/admin/v1/calls`:
  - live list (2 s refresh) and call detail with legs and events;
  - hangup, hold with music on hold, mute, DTMF;
  - blind transfer to an internal endpoint;
  - add and remove participants, merge two calls (at most 10 legs per bridge);
  - place a call from the panel (step-up for external destinations);
  - hang up channels the runtime does not control.
- **Outbound toll-fraud checks repeated in the runtime:**
  - the calling endpoint, trunk and prefixes are checked again;
  - the caller ID must be a DID of the trunk;
  - a per-trunk CPS limit, a maximum of active calls and per-trunk channel limits apply, with atomic reservations;
  - an emergency outbound kill switch: blocking needs no step-up, unblocking does.
  - The Calls page shows a warning when the installed dialplan is direct, because these checks only bind in controlled mode.
- **Recording:**
  - policy: off, on demand or always, the consent announcement, retention days and a minimum free disk;
  - recordings are mixed per bridge, the notice is played into the recording, and recording is refused when the notice prompt is missing or the disk is low;
  - playback needs step-up and a 5-minute token bound to the admin session, is audited and limited to 2 downloads at a time;
  - delete needs step-up; an hourly retention sweeper removes expired recordings.
- **CDR:** Asterisk writes a CSV through `cdr_custom`, which the API ingests idempotently. Rows survive log rotation and API restarts. The data is shown on the History and CDR tabs.
- Migration `0005_calls`: `call_sessions`, `call_events` (the service role can only append; kept 180 days), `recordings`, `cdr_records`.
- **Installer stage `s117_call_runtime`** runs on every install and upgrade. It:
  - loads the ARI and CDR modules;
  - creates the CDR directory, mapping and log rotation;
  - sets up music on hold and the recording directory;
  - generates the recording notice prompt.
  - Owner-edited files are left alone.
- The root helper accepts `Stasis(bz-calls,…)` only in the two forms the renderer writes, and only in the contexts where each belongs. `asterisk-status` also lists the ARI applications.
- Self-test: "call runtime" and "recordings and cdr" checks.

### Fixed (found in review before release)
- A transferred call was torn down by the next reconnect.
- **Sessions and recordings:**
  - Sessions without a bridge, and recordings whose finish event was missed, stayed open forever.
  - Bridges leaked when ARI was down at hang-up.
- Hold, unhold and merge left legs stranded after a partial ARI failure.
- Concurrent calls could overshoot the active-call and trunk limits.
- **CDR ingestion:**
  - It stopped for good after one failed read.
  - It lost rows during log rotation.
  - It rejected every unanswered call (`0.000000` answer time).
- **Recording downloads** were cut off after 5 s, and long recordings were marked failed.
- **Recording notice:**
  - The notice prompt was looked up with a format filter that excluded the installed `.wav`, so every recording would have been refused.
  - Parties who join a call that is already being recorded (participant, transfer target, merged call) now hear the notice too. If it cannot be played to them, the recording stops.
- DTMF floods are capped at 50 logged digits per call.
- Recording refuses to start when the free disk space cannot be read.

### Still open
- The kill switch does not end outbound calls already in progress.
- There is no dialplan-level block flag for direct mode.
- There is no time-based sweeper for very old non-final sessions.
- Refused calls are not rate-limited in the audit log.
- CEL, attended transfer, park and queues are not built yet.
- Recordings are not encrypted at rest.

## [0.5.1] - 2026-12-09

Whole-product audit of phases 1–6 by five reviewers (one security review), each finding checked against the code by a second reviewer. 48 findings were confirmed and 40 fixed; the 8 still open are listed at the end. A live test of the SIP layer on the real server also found two bugs.

### Fixed: security
- **Sign-in lockout bypass.** The lockout was checked only when sign-in started. The email-code and authenticator steps kept accepting guesses on an open challenge even after the owner was locked out. Both steps now honour the IP and owner lock, and each challenge accepts at most 5 authenticator guesses.
- **Rotating the master key broke recovery codes and every application client secret.** Their HMAC keys were derived from the current key. They are now derived from the first key in the keyring, so rotation leaves them valid.
- **Step-up re-authentication added** for:
  - changing an application's scopes or number mapping, and activating an application;
  - creating a SIP endpoint, or widening its outbound calling (trunk, prefixes, re-enabling it);
  - creating, editing or deleting DID numbers.
- An application that is not yet active gets no API scopes.
- A malformed Basic auth header caused a 500; it now gets 401 `invalid_client`.
- **Rate limiting** treats an IPv6 /64 as one client, unwraps IPv4-mapped addresses, and refuses new keys above 50,000 so memory stays bounded.
- Webhook URLs are written to the audit log with the query string and credentials masked.
- **Production configuration** refuses:
  - non-loopback listen addresses for the API;
  - MongoDB connection strings that disable certificate checks (the admin URI is checked too).
- **The SIP/RTP firewall step fails** when ufw is missing or inactive. It used to only warn, which left SIP open.
- HSTS was dropped by nginx header inheritance. It is now a snippet that every location includes.

### Fixed: reliability and data safety
- **Asterisk apply rolls back on Asterisk parse errors.** Asterisk keeps the old object in memory when a new definition fails to parse, so the "endpoint is loaded" check passed and the broken file stayed on disk. The helper now also reads the errors Asterisk logged during the reload. Found by the live test.
- **Asterisk apply runs the firewall step first.** A firewall failure now leaves Asterisk unchanged, so the recorded revision always matches what is running.
- **Installer:**
  - It ufw-allows the SSH port(s) `sshd` actually uses. A hard-coded port 22 could lock the owner out.
  - A first run that stopped during package installation can be resumed.
  - The MongoDB root password is saved before the user is created, so an interrupted run cannot lose it.
  - A fresh install refuses to reconfigure an existing, stopped MongoDB or Redis.
  - Certificates can be expanded with new hostnames (`--expand`).
  - Recordings move to `/var/spool/asterisk/recordings`, a path Asterisk can reach.
  - The API's only writable directory is `/var/log/betazen-sip/api`. It is created on every run, so upgraded servers get it too.
- **Jobs:**
  - A failed audit write no longer leaves the one-job lock held.
  - The final status write is retried.
  - The agent's run chain can no longer end without a result.
  - Oversized agent requests are dropped once instead of growing a buffer.
  - The agent waits up to 60 s for running work on shutdown.
- A failed trunk update no longer leaves an orphan secret in the vault. Domain updates read inside their transaction.
- Migration `0004_ttl_cleanup`: sign-in challenges, one-time codes, console tokens and throttle counters expire after one day; DNS check history after 90 days.

### Fixed: admin panel
- **Phones:**
  - Pages no longer scroll sideways: grids, the credentials, delivery-log and DNS tables, and long job lines were fixed.
  - The menu opens with a button and closes with Escape.
  - The owner's email is shown on small screens.
- **Confirmations** before:
  - stopping the hostnames;
  - revoking a credential;
  - deleting a webhook;
  - disabling or deleting an application;
  - signing out sessions;
  - regenerating recovery codes;
  - every SIP delete, rotate and apply.
- **Loading, error and Retry states** on the Domains, Applications, Jobs and Sessions pages. Job logs stop polling on errors.
- **Step-up dialog:**
  - Cancel no longer leaves the action hanging.
  - Concurrent actions share one prompt.
  - Escape closes it.
- **Smaller fixes:**
  - Credential creation cannot be submitted twice.
  - Audit rows open with the keyboard, and stale filter results are dropped.
  - Zone file downloads show an error instead of navigating away.
  - Progress bars are announced to screen readers.

### Added
- **Browser tests on five platforms:** desktop Chrome, Firefox and Safari (WebKit), Android (Pixel 7) and iPhone 14 screens. `scripts/e2e-all.sh` runs each one against a fresh local server. The suite fails if any page scrolls sideways.
- `scripts/build-release.sh` refuses to package `install.sh` or `bz-helper` with Windows (CRLF) line endings: such a release could not start on the server.

### Still open (from the audit)
- A job interrupted by an API restart is marked failed while the agent may still be finishing it. This needs a status query in the agent protocol.
- Anyone who can reach the sign-in page can lock the owner out for 15 minutes. This is by design: the admin hostname is meant to sit behind the VPN.
- Installer signature verification (INS-11) needs a signing key and release hosting.
- `--upgrade`, `--repair`, `--rollback` and `--uninstall` modes, and a backup before migrations.
- Form errors are shown in a banner, not next to each field. The step-up dialog has no focus trap. The SIP page has no per-button busy states.

## [0.5.0] - 2026-12-09

### Added
- **SIP core (Phase 6), new "SIP" page in the panel.**
  - SIP endpoints (extensions): generated 24-character password shown once, rotate, enable/disable, codecs, max contacts, outbound trunk with a fixed caller ID (a DID of that trunk), and an allowlist of dialled prefixes.
  - SIP trunks: Jio, Airtel, Vi, BSNL or generic; IP-authenticated (`identify_by = ip`) or registration; UDP/TCP, codecs, DTMF, number format, channel limit. Carrier passwords are kept only in the encrypted vault.
  - DID numbers (E.164) routed to an endpoint, or refused.
  - Client networks allowed to reach SIP/RTP.
- **Asterisk configuration from the panel:** preview (passwords redacted), apply, version history.
  - The generated `pjsip.conf` and `extensions.conf` go to the privileged agent only over its socket, never into the database or the job record.
  - The root helper (`asterisk-apply`) checks the sha256, then checks every line against an allowlist of what the generator writes. Only then does it replace the files atomically and reload, or restart when transports changed.
  - The helper then checks that every endpoint and dialplan context is loaded. If any check fails, the previous files are restored.
  - The last 10 revisions are kept (root only).
- **Toll-fraud and injection guards:**
  - Endpoint passwords are stored only as MD5 digests in `pjsip.conf`.
  - The dialplan uses fixed-length digit patterns only (no `.` or `!`), runs dialled numbers through `FILTER()`, and refuses non-+91 national dialling.
  - Per-trunk channel limits use `GROUP_COUNT`; caller ID cannot be spoofed; unknown DIDs are rejected.
  - The root helper allows only a few dialplan applications and functions and refuses `SHELL`, `SYSTEM`, `EVAL` and similar, even with spaces before `(`.
- **Firewall for SIP/RTP** (`firewall-sip`): UDP/TCP 5060 and RTP 10000–20000/UDP are opened only to trunk networks and configured client networks (at most 64). Only rules tagged by BetaZen are changed.
- **Live status:** registered endpoints and contacts from ARI (loopback only); "Inspect Asterisk" job.
- Database migration `0003_sip_core`: `sip_endpoints`, `sip_trunks`, `did_numbers`, `config_versions`.
- `docs/SIP_TRUNK_SETUP.md`.

### Changed
- Asterisk now listens for SIP on `0.0.0.0:5060` (UDP+TCP) instead of loopback. Access is limited by the firewall rules above. The first upgrade from 0.4.x restarts Asterisk once.
- The installer adds the `#include betazen/...` lines to `pjsip.conf` and `extensions.conf` without overwriting other content, and its health check confirms ufw denies incoming traffic by default.

## [0.4.2] - 2026-12-09

### Fixed
- **Certificate blocked for up to 30 minutes after creating the DNS records.** Issuing required
  "Points here" from every public resolver, but a resolver that looked the name up before the
  record existed keeps "no record" for the zone's negative TTL (30 min on Cloudflare), so a correct
  setup showed "Propagating" and the certificate form stayed locked. Readiness now follows what
  Let's Encrypt itself uses: when every authoritative name server already returns this server, the
  host is "Propagating · certificate OK" and the certificate can be issued (API gate and panel).
  Found on the real domain: OpenDNS/Quad9 still cached "no record" while the zone was correct.
- Changing the server's public IPv4 override kept the earlier "Points here" verdicts, so a
  certificate could be requested on a check made for another address. Every verdict now resets.

### Added
- **CAA check in "Check DNS now".** When CAA records on a hostname or any parent (RFC 8659: the
  closest one decides) allow only other certificate authorities, the row warns that Let's Encrypt
  will refuse the certificate and names the record to add (`<name> CAA 0 issue "letsencrypt.org"`).
  Tested against real DNS (a CAA-restricted domain is flagged; parsing of Node's CAA answers).

### Changed
- **Domains & SSL: the DNS records to create are always listed**, even before a domain is entered
  (Name and Content do not depend on it; the full name shows `<your-domain>` until one is typed),
  and follow the form while typing, marked "Save first" until saved. The table uses the DNS provider's own fields: Type (A), Name (with the full
  hostname below), Content (the server's IPv4), TTL (300, "Auto" on Cloudflare) and Proxy status
  (DNS only, grey cloud), with copy buttons for Name and Content. The base-domain placeholder no
  longer looks like a filled-in value.

### Fixed
- With the hostname editor open, changing the base domain kept the default hostnames on the old
  domain (they were sent as custom names). Default names now follow the new base domain.

## [0.4.1] - 2026-12-09

### Fixed
- **Domains & SSL showed "Internal error."** on the real server (`GET /admin/v1/domains` → 500). The
  API's systemd sandbox (`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`) refuses the netlink
  socket that `os.networkInterfaces()` needs ("uv_interface_addresses returned Unknown system
  error 97"), and the error was not caught. Now:
  - interface listing failures are caught and the public IP falls back to a resolver lookup
    (OpenDNS); a failed detection is retried after 30 s instead of being cached for 10 minutes;
  - the `betazen-api` unit allows `AF_NETLINK` (read-only interface listing; the service has no
    capabilities, so it cannot change anything).
- **The whole panel went blank as soon as a job log was shown** (certificate activation, Jobs page).
  The log's auto-scroll effect returned the value of `scrollIntoView()`, which current Chrome returns
  as a Promise; React called it as the effect's cleanup ("l is not a function") and unmounted the app.
- "Stop serving hostnames" was only shown while the admin hostname's DNS still verified, so after a
  DNS change the owner could not switch the hostnames off. It is now always shown when hostnames are active.
- The installer summary told an already enrolled owner to run `enroll-token`; it now points to
  `login-token` when an owner exists.

### Added
- **Check certificates on the server** button (Domains & SSL): runs the read-only certificate inventory
  through the privileged agent; the job log shows what certbot holds.
- `scripts/e2e-server.sh`: throw-away copy of the installed release on a real server for the full
  browser suite (same sandbox and Nginx snippets, own database and users; removed with `down`).
- `betazen-sip self-test`: reads every data source the admin panel uses (database, host facts,
  service states, certificates, domains and public IP, TLS state, jobs, applications, setup status,
  audit chain) and exits 2 if any check fails.
- The installer runs the self-test after each deploy as a transient unit with **exactly the
  `[Service]` sandbox settings of `betazen-api`**, and rolls back to the previous release if it
  fails. Errors that only happen inside the sandbox now stop the install instead of reaching the panel.

### Tests
- Unit tests: interface listing refused by the sandbox (resolver fallback, and no source at all); self-test.
- E2E: every response ≥ 500 fails the test; a new test opens every page and reloads it; the domains
  test also runs a real DNS check, downloads the BIND zone and reloads. With `E2E_DISPOSABLE=1` and
  `E2E_AGE_MFA_CMD` the full suite (including the data-creating tests) runs against a throw-away
  instance on the real server, inside the real sandbox.
- E2E: the certificate inventory job and the Jobs page log are exercised; opt-in
  (`E2E_TLS_BASE_DOMAIN`) real flow through the panel: DNS check → Let's Encrypt staging certificate →
  served and TLS-checked → removed.
- Results on the real server (0.4.1): API 124 tests passed; installer self-test 13/13 in the
  service sandbox; browser suite 8/8 against the throw-away instance, including the staging certificate.

## [0.4.0] - 2026-12-09

### Added
- **Domains & SSL** page in the admin panel:
  - enter a base domain and the server's public IPv4 (detected automatically, can be overridden);
  - the panel lists the A records to create (8 roles; `sip-admin` and `sip-api` on by default) and exports
    them as a BIND zone, CSV or JSON, with help for common DNS providers;
  - verification asks 4 public resolvers and the domain's authoritative name servers, and reports
    missing, wrong-IP, partial and Cloudflare-proxied records;
  - certificate activation through Let's Encrypt (staging or production), then Nginx serves the admin panel
    on `sip-admin.<domain>` and the public API on `sip-api.<domain>`.
- **Privileged agent** (`betazen-agent`, ADR-17): a separate non-root service on a Unix socket that only the
  API can reach. It accepts a fixed list of typed operations and runs one root helper
  (`/usr/lib/betazen-sip/helpers/bz-helper`) through a one-line sudoers rule. No shell; one job at a time.
- **Jobs** page: every privileged operation is a job with a live log, kept in MongoDB and audited.
- **Applications** page (ADR-19):
  - kinds Bizenly, WAapi, Meta WhatsApp and custom, each with a validated mapping;
  - OAuth 2.0 client credentials (`bzc_` / `bzs_`, the secret is shown once and stored as an HMAC);
  - scopes, revocation, enable/disable, status flow pending → configured → tested → active;
  - webhook endpoints with signed deliveries (`X-BetaZen-Signature: v1=…`), secret rotation, test event and
    delivery history.
- **Public API** `/v1` on its own listener (127.0.0.1:3000 behind Nginx): `/v1/health`, `/v1/auth/token`,
  `/v1/me`, `/v1/webhooks`.
- **Integration guides** in the panel and in `docs/`: API quick start, webhooks (Node, Python and PHP
  signature checks), Bizenly, WAapi, Meta WhatsApp Business Calling over SIP, DNS & SSL.
  - The guides page shows whether a domain and trusted certificate are active and contains the full domain
    setup (domain entry, records, DNS check, certificate activation), the same as Domains & SSL.
  - Until a trusted certificate is active the guides open on that setup; afterwards every command uses the
    trusted API hostname (also on the Applications page). Tabs have links, e.g. `#/guides/dns`.

### Changed
- Installer 0.4.0:
  - new stage `s115_agent`: agent user and unit, helper, sudoers rule (checked with `visudo -c`),
    certificate renewal hook and `certbot.timer`;
  - Nginx gains an ACME webroot on port 80 and routes `/v1` to the public API;
  - health checks cover the agent socket permissions, that the agent can run the helper and nothing else
    through sudo, `/v1/health` and the ACME path.
- Critical actions (domain changes, certificate activation, deleting an application, creating credentials,
  webhook create/rotate/URL change) require a recent MFA step-up.
- Webhook deliveries refuse private, loopback and link-local targets, connect to the address that was
  checked, never follow redirects and time out after 10 s.

### Fixed (found on the real server)
- The installer's ACME health probe wrote a root-only file, so Nginx answered 403.
- The helper's TLS check ran before Nginx had finished reloading; it now waits up to 15 s.

### Tests
- 120 API tests (1 live DNS test is opt-in with `BZ_LIVE_DNS=1`) and 6 browser E2E tests.

## [0.3.0] - 2026-12-09

### Changed
- **Database: MongoDB replaces PostgreSQL** (owner decision, ADR-16).
  - Multi-document transactions on a replica set.
  - Conditional single-document updates for every "check then consume" step, so concurrent requests can no
    longer both use the same token, OTP, TOTP step, recovery code or sign-in challenge.
  - Collections with `$jsonSchema` validators and unique indexes, including the singleton owner.
  - Idempotent TypeScript migrations with a lease lock.
  - Audit chain numbered 1..N, with a chain-head document; truncation is now detected too.
- Installer 0.3.0 asks which database to use, or takes it as a flag:
  - `--mongodb=local` installs MongoDB 8.0 from the official repository, with its signing key pinned by
    fingerprint. It runs loopback only, with authentication, a keyfile, the single-node replica set `rs0`
    and a bounded cache.
  - `--mongodb=remote` connects to an existing MongoDB (7.0+, replica set, TLS off-loopback). The URI comes
    from `--mongodb-uri-file`, `BETAZEN_MONGODB_URI` or a hidden prompt, never from the command line.
- Least-privilege database access:
  - the service user's role cannot change the schema;
  - on `audit_logs` it can only find and insert;
  - migrations run only from the installer/CLI as the schema owner;
  - the API refuses to start on a pending or newer schema.
- Secrets reach the CLI through an inherited file descriptor (`BETAZEN_SECRETS_FD`), never through argv.
- Admin panel overview shows MongoDB version, mode and replica set, and the Setup Center has a database item.
- Tests run on a real `mongod` 8.0 replica set (mongodb-memory-server) instead of PGlite: 82 API tests, plus
  5 browser E2E tests on the same engine.

### Added
- `betazen-sip db-check | db-provision-user | import-legacy-pg`.
- Upgrade path from v0.2: the installer imports the owner, MFA secret, vault, recovery codes and the full audit
  log from PostgreSQL once. The source chain is verified first. Afterwards PostgreSQL is stopped and disabled
  (its data is kept).
- Tests:
  - concurrent TOTP and last-factor races;
  - audit append under 25 concurrent writers;
  - rollback leaves no audit entry;
  - role limits on an authenticated `mongod`;
  - TLS rule for remote URIs;
  - the end-to-end v0.2 import, where the owner signs in with the same password, TOTP and recovery code.

### Removed
- PostgreSQL, `pg`, PGlite and the SQL migrations.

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
