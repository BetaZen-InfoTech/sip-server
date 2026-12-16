# Troubleshooting (Phase 12 areas)

Each entry: what you see, what it means, what to do. Error codes are the `error.code` returned by the admin API and shown in the panel.

## Monitoring

| Symptom | Meaning and action |
|---|---|
| A tile says "not measured" | The source could not be read (timeout or unavailable). Look at "Collector errors" on Monitoring > Live. Not measured is never zero. For Asterisk series check the call runtime on the Calls page. |
| `curl http://127.0.0.1:9464/metrics` refuses the connection | The listener is off or the port is in use. Check `BETAZEN_METRICS_PORT` in `/etc/betazen-sip/api.env` (0 = off) and `journalctl -u betazen-api` for "metrics". The API keeps running if the port is busy. |
| `/metrics` returns 403 | The request came through a proxy or from a non-loopback address. Run the command on the server itself, or use an SSH tunnel. |
| RTP jitter and loss are always not measured | No call leg is up, the runtime is off, or Asterisk 22 reports the RTCP values in a format the parser does not know yet (a listed live check). Report the raw `CHANNEL(rtcp,...)` output. |

## Alerts and email

| Symptom | Action |
|---|---|
| Alert shows `blocked smtp` | No SMTP account is saved. Alerts > Notifications > SMTP account. |
| Test email fails with `smtp_tls_unavailable` | The server does not offer STARTTLS on that port. Use 587 with STARTTLS or 465 with implicit TLS. Plain text is never used. |
| `smtp_failed` with an authentication reply | Wrong user or password, or the provider needs an app password. The password is never echoed. |
| Certificate verification error | The SMTP host name must match its certificate. Use the host name, not an IP address. |
| No email for a warning at night | Quiet hours defer warnings into one digest; critical alerts bypass only if the option is on. |
| Fewer emails than alerts | The hourly cap (default 20) was reached; the rest go into the next digest. |
| Alert never fires | The rule is disabled, "no email" is set (the alert still lists), the hold time has not passed, or the series is not measured. |

## Backups

| Code or symptom | Action |
|---|---|
| `tools_missing` | `age` or `mongodump` is not installed. Run `sudo bash install.sh --upgrade`. |
| `owner_key_missing` | Set an owner passphrase on Backups > Encryption keys, or accept a server-key-only schedule. |
| `insufficient_space` | The backups disk needs the estimated size x 1.2 plus 2 GiB free. Free space, lower retention, or move the backup directory to a larger disk. |
| `busy` / `backup_running` | A privileged job or another backup is running. Wait and retry. |
| `not_configured` | No recipients are applied on the server yet. Save the schedule and wait for the job. |
| `backup_not_local` | The archive is not on this server (pruned or off-site only). Fetch it first. |
| `last_verified_backup` | The newest verified backup or the only local backup cannot be deleted. |
| `confirmation_mismatch` | The typed phrase differs. It must match exactly, for example `RESTORE bk-20261210T023000Z-a1b2c3`. |
| Verify fails with count mismatch | The archive is damaged or from a different schema. Run another backup and verify it; keep the failed one until you know why. |
| `key_mismatch` | The passphrase does not give the owner key stored with this server. Check for typos; otherwise the key was replaced after the backup, and only the recovery kit of that time can open it. |
| `newer_schema` | The backup was made by a newer release than this server runs. Upgrade first. |
| Restore ended `rolled_back` | The restore failed and the pre-restore snapshot was put back. Read the run's steps and error, fix the cause (often disk space or a bad scope), try again. |
| Restore ended `rollback_failed` | Use the console runbooks in the Recovery Center. The pre-restore snapshot is in `/var/lib/betazen-backups/`. |
| `offsite_not_configured` | BLOCKED: enter the S3-compatible account. |
| `offsite_failed` | Wrong endpoint, region, bucket or keys, a private address without the explicit option, or the bucket refuses writes. Use "Test connection" to see the reason. |
| `too_large` | A single off-site upload is limited to 5 GiB. |

## Update Center

| Code or symptom | Action |
|---|---|
| BLOCKED, `signing_key_missing` | Pin the key from the console: `sudo bash install.sh --release-key=FILE`. |
| `signature_invalid` | The manifest or signature was changed, or it was signed with another key. Do not apply it. Fetch the files again and compare the key fingerprint. |
| `manifest_invalid` | The manifest does not match schema 1. Rebuild the release. |
| `not_newer` | The release is not newer than the installed version. |
| `upgrade_path_unsupported` | The installed version is older than `minUpgradeFrom`. Upgrade through the intermediate release first. |
| `os_unsupported` | The manifest does not list this OS or architecture. |
| `release_url_not_set` | Set the release address, or use the server inbox. |
| `update_in_progress` / `restore_in_progress` | Only one such run at a time. |
| `drain_timeout` | Calls are still active. Continue anyway, or cancel and try later. |
| Upgrade ended `rolled_back` | The health check failed after the upgrade and the previous release is back. Read the run steps; fix and retry. |
| `rollback_needs_restore` | The newer release applied migrations the older code does not know. Use "Code and restore". |
| `no_previous_release` | No older release directory is kept. |
| The page shows "server restarting" | Normal during an upgrade; it recovers by itself within a few minutes. |

## Billing

| Symptom | Action |
|---|---|
| Usage is `unrated` | No active card or rule matches (check the scope, direction, leg and prefix; remember the longest prefix wins). Create or activate a card, then "Run rating now". Re-rating existing usage needs the Ledger tab's re-rate and a period without an issued statement. |
| Usage stays `provisional` | Waiting for the CDR. A trunk leg without a CDR becomes final after the grace period with the flag `no_cdr`; check that CDR ingestion works (Calls > CDR). |
| Flag `billsec_mismatch` | Runtime and CDR durations differ by more than the tolerance. The CDR value is used for trunk legs. |
| `not_retroactive` | A card cannot start in the past. |
| `card_not_draft` | Active and retired cards cannot be edited; clone to a new draft. |
| `period_open` | The month has not ended. |
| `unrated_usage` | The period still has provisional or unrated records; fix them or issue with "anyway". |
| `invoice_exists` | A statement is already issued for that application, period and currency. Void it first. |
| `period_invoiced` | Re-rating is refused for periods with an issued statement. |

## Compliance

| Symptom | Action |
|---|---|
| `destination_opted_out` (403) from `/v1/calls` | The number is on the opt-out list. Remove it in Compliance if that was a mistake (needs a fresh verification). |
| A SIP phone's outbound call is refused with "opt out" | The entry has scope "all". |
| Erasure is `partial` | A recording could not be deleted (Asterisk unreachable). The next retention run retries. |

## WhatsApp calling

| Symptom | Likely cause and fix |
|---|---|
| Connection shows BLOCKED rows | Each blocker names the fix and who acts (you, Meta, server). Run **Run checks** on the connection after fixing one. |
| `token_invalid` | Meta rejected the token (expired, revoked, wrong app). Create a new system-user token and store it again. |
| `permission_missing` | The token lacks `whatsapp_business_management` or `whatsapp_business_messaging`, or the app has no Advanced access yet (Meta review). |
| `not_cloud_api` | The number is on the WhatsApp Business app, not the Cloud API. Migrate it at Meta. |
| `can_receive_call_sip_blocked`, Meta codes 138024 / 138025 | SIP is not enabled for the number, or the app has no SIP server for it. Configure SIP at Meta, then run the checks again. |
| Webhook verification fails at Meta | The callback URL must be the public HTTPS address with a valid certificate, and the verify token must match (reveal it again). |
| Meta webhook answers 503, or the `/v1` relay answers `meta_not_ready` | The connection's app secret is not stored (Meta retries 503 by itself). Enter it under WhatsApp calling > the connection (app secret step), then run **Run checks**. |
| Webhook events arrive but "rejected signatures" grows | The app secret stored here is not the secret of the Meta app that sends the events. Store the right secret. |
| Calls to the number never arrive | Calling disabled at Meta (**Enable calling**), the number not eligible, SIP not applied, Meta IP ranges not confirmed (firewall closed), or the sip-meta hostname does not resolve to this server. WhatsApp clients can take up to 7 days to show changes. |
| `407` repeats | Digest username or password mismatch. Use **Reset SIP password** (disables SIP for the number for a moment, then re-enables it), apply, and retry. If it persists, switch the username form (with or without `+`) and record which one Meta uses. |
| `488` | Media negotiation failed: use SDES (default) or, if Meta requires ICE, switch the connection to DTLS. |
| Audio stops after about 30 s, or a missing ACK | `rewrite_contact` must be `no` (it is in the generated trunk). Check the trunk was applied after any change and that nothing rewrites Meta's Record-Route. |
| Call refused with a header mismatch | `x-wa-meta-phone-number-id` differs from the connection: two connections share a trunk, or the wrong phone number ID was entered. |
| Incoming call ignored | The connection has no routing (`route_missing`), or the routed voice account is not active. The ring window is 25 s because Meta waits only 30 to 60 s. |
| Business-initiated call refused (`whatsapp_permission_required`) | No valid user permission: send a permission request (1 per 24 h, 2 per 7 days per user), wait for the reply. After 4 unanswered calls Meta revokes it. |
| `business_initiated_unavailable` | Meta does not offer business-initiated calling for numbers in the US, Canada, Egypt, Vietnam and Nigeria. |
| `qr_session_not_supported` | The WAapi application uses a QR-linked session. Use an official Cloud API number. |
| Bizenly token refused: `binding_mismatch`, `workstation_not_mapped` | The token is bound to another workstation, or the workstation is not in the mapping. Use the Bizenly tab's binding tester. |

## Phase 13 hardening

| Symptom | Cause and action |
|---|---|
| A WebRTC phone or the panel softphone fails to connect; the browser console shows a failed WebSocket handshake (401 or 403) | The access ticket is valid for 60 seconds and works once. Press Reconnect in the softphone, or let your backend call `POST /v1/webrtc/ws-ticket` and connect to the new `url`. A client that kept the old `wss://.../rtc/ws` address without a ticket is refused. While **monitor mode** is on (SIP security > WebSocket access, at most 7 days) requests without a ticket still pass and are counted; after the end date they are refused. |
| 403 on every WebSocket attempt from one address | Ten refused tickets in 5 minutes lock the address for 15 minutes. Wait, or restart `betazen-api` (the state is in memory) if it was an owner test. Check that the client really sends a fresh ticket. |
| A desk phone (UDP or TCP) cannot register through the WebSocket path | By design: only endpoints marked WebRTC may use it (ADR-60). Register the phone over UDP, TCP or TLS. |
| A SIP phone is banned (cannot register or call; others work) | SIP security > Bans: find its address and unban it. If it is a carrier, add the address to the ignore list. Check why it fails to register (wrong password, wrong domain) or the ban returns after 5 failures in 10 minutes. |
| Ban list in the panel is empty although `fail2ban-client status betazen-asterisk` shows bans | The panel mirrors fail2ban at most every 5 minutes; press Refresh. If the jail is off, run `fail2ban-client -t` and read the message; `install.sh` stage `s152_sip_guard` rewrites the default jail only when the file is missing. |
| A call is refused with `fraud_blocked` (403 on `/v1/calls`; cause 21 on a phone) | The destination is in a blocked prefix, outside the home country and not allow-listed, or a per-phone or per-application limit was hit. SIP security > Overview shows today's refusals by reason, phone and trunk (numbers appear only as a 6-character prefix). Change the destination policy or the limits if the use is legitimate. In direct dialplan mode only the concurrent-call limit exists. |
| A call is refused or ended with `spend_cap` | A daily cap (UTC day) was reached or the destination has no cost rule while a cap is on. SIP security > Spend shows the figures; raise the cap or enter a cost rate card (Billing). The page shows BLOCKED when a trunk has no active cost card. |
| `429 rate_limited` on `POST /v1/webrtc/session` or `ws-ticket` | The TURN credential or ticket quota of the application or the voice account was reached (WebRTC & Devices > Quotas). Reuse the credentials of a session (they last one hour) instead of requesting new ones for every reconnect. |
| An application is disabled but a phone still rings | The endpoints are switched off at the next Asterisk apply. Press Apply on the SIP page (or turn on auto-apply); the pending-apply banner shows when one is waiting. Live calls of the application end at once. |
| An endpoint is marked orphan and disabled | Its application or voice account no longer exists. SIP security > Orphans shows why. Delete it (step-up and the phrase `DELETE ORPHAN`) or fix the missing reference; the flag clears itself when the reference is back. |
| Backups fill the disk | Backups that are not off-site yet are held and never pruned. Enter off-site storage on the Backups page, or release the hold manually after downloading the archive. |
| Import or restore of an archive says it cannot be authenticated | The archive was not made by this server's key (a backup from another server in a disaster recovery, or a changed sidecar). Check where it came from; if you trust it, repeat the action and confirm the extra step-up and typed phrase. A sidecar whose `sha256` was changed is always refused. |
| AI agent or translation does not start: "circuit open" or "disclosure not approved" | An AI service failed repeatedly and is skipped for a short cool-down (the page shows which and until when), or the disclosure template the agent uses is not approved (AI agents > Disclosure templates). Application agents may only use approved templates. |
| A push to an iPhone is refused: APNs topic mismatch | The device registered a topic that is not `<bundleId>.voip` for the bundle id configured for the application. Update the bundle id or let the app register again. |
| After an upgrade a service is "active (exited)" or missing | `s155_hardening` removes its own drop-in and warns when a service fails to restart with it. Look in the installer log for "failed with the hardening drop-in"; remove `/etc/systemd/system/<unit>.d/20-betazen-hardening.conf`, run `systemctl daemon-reload` and restart the unit, then report the directive that failed. |
| nginx test fails after an upgrade with "unknown directive auth_request" | The installed nginx has no `http_auth_request_module`. Install the distribution package `nginx-full` or `nginx-core`, then run the installer again (stage `s152_sip_guard` checks this first). |
| A load script says "refusing" | It needs `BZ_PERF_ACK=dev-server-only`, `--local` for a loopback target, and it never accepts the production host of another product. This is deliberate. |

## Phase 15: setup, SSH, email OTP, drift, diagnostics

| Symptom | Cause and fix |
|---|---|
| Sign-in shows "The email could not be sent" | The SMTP account failed. Use the console code (`betazen-sip login-token`, Where: VPS SSH (root)). Fix SMTP on the Alerts page. If needed `betazen-sip email-otp off --confirm`. |
| Email OTP card is BLOCKED | SMTP is not configured or no test email succeeded yet. |
| Security keys are BLOCKED | Open the panel at its https hostname with a production certificate; keys do not work on an IP address. |
| SSH hardening says "no login seen yet" | The log has no key login for that user and key since verification started. Log in again with the key and check again. |
| SSH hardening was rolled back by itself | You did not confirm before the countdown ended, or you pressed roll back. Nothing is lost. If the rollback failed, use the provider web console ([recovery console](runbooks/recovery-console.md)). |
| Server page: "Privileged snapshot missing" | The agent is not running or the job failed. `systemctl status betazen-agent` (Where: VPS SSH (root)), then press Refresh. |
| Drift scan never ran | The hourly timer `betazen-drift.timer` is not active; run **Scan now** and check the timer. |
| A file shows "drifted" after an upgrade | The installer rewrote it. Accept the new state, or reconcile. |
| Diagnostics warn about a snapshot | The snapshot is older than 24 hours; refresh it on the Server page. |
| Documentation page is empty | The panel was built without the documents; rebuild from a full release bundle. |

## Network, VPN and MikroTik

Break-glass when you are locked out (runs on the **VPS**, provider console or SSH):

* Firewall: `sudo ufw disable`, fix the cause, then `sudo ufw enable`.
* Admin access restriction: `printf '# Managed by BetaZen SIP Controller\n' | sudo tee /etc/nginx/snippets/betazen-admin-access.conf && sudo nginx -t && sudo systemctl reload nginx`
* VPN: `sudo systemctl stop wg-quick@wg-bzmgmt` (SSH is never routed through WireGuard by this product).

| Symptom | Cause | What to do |
|---|---|---|
| VPN peer shows no handshake | Wrong key | Rotate the peer and re-import the file. |
| No handshake | UDP blocked on the client network | Try a phone hotspot; check the UDP port on the Firewall page. |
| Handshake works, then silence | NAT without keepalive, or MTU too high | Keepalive 25 s (set by default); set the interface MTU to 1380 and apply. |
| Handshake works, ping fails | Missing return route or allowed address | Check the peer's allowed addresses and the other side's route. |
| Planner refuses a range | It overlaps a known network | Read the findings; choose another range. |
| Office router has no handshake | Wrong VLAN or cable, or the router has no internet | Check link lights, the uplink and the router's default route. |
| Calls connect but no audio | RTP NAT rule or carrier media network missing | Compare the generated NAT with the handoff readiness list. |
| "A change rolled back unexpectedly" | You did not confirm in time, or a safety check failed | The banner and the change list name the reason (timer, owner, verify failed). |
| `change_pending` (409) | Another staged change is waiting | Confirm or roll it back first. |
| `lockout_risk` or `protected_port` | The change would cut SSH, your own session or a protected port | Adjust the rule or list; the server refuses it on purpose. |
| Secret download says it was consumed (410) | Private-key files can be taken once | Rotate the peer to get a new file. |
| RouterOS import error | Port names differ from the catalogue, or RouterOS older than 7.12 | Paste `/interface/print terse` on the Ports tab and regenerate; upgrade RouterOS. |
| Lost access to the CRS326 after stage 2 | VLAN filtering enabled from the wrong port | Safe Mode reverts; otherwise console or reset button and the pre-betazen backup. |

## Bizenly integration (release 0.9.0)

Start with Integrations, Bizenly integration, **Overview** (health badge with named issues), then **API Logs** (status and error code per request) and **Operations** (steps of an asynchronous action). Error codes are listed in [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

| Symptom | Likely cause and fix |
|---|---|
| `422 app_not_eligible` on `/v1/integrations/bizenly/*` | The application is not of kind `bizenly`. Only Bizenly applications may use the namespace |
| `403 insufficient_scope` on the new routes | An application created before 0.9.0 keeps its old scopes. Grant `integration:read`, `workstations:manage`, `numbers:manage`, `channels:manage` on the Permissions page (needs a fresh verification) |
| `403 ip_not_allowed` | The caller's address is outside the application's IP allow-list. Check the address in API Logs (the audit shows `api.ip_denied`), add it under the application's security settings or empty the list. Behind NAT or a proxy the address seen is the proxy's |
| `403 binding_mismatch` or `403 binding_not_allowed` | A workstation-bound token asked for another workstation, or for a management write. Use the unbound backend token for management and bound tokens for per-workstation reads |
| `404 workstation_not_mapped` / `403 agency_not_mapped` | With `workstationManagement: owner` the workstation must already be in the mapping with the right agency. Add it in the Bizenly tab, or set the entitlement to `application` |
| `409 workstation_decommissioned` | A decommissioned workstation id is final. Use a new id |
| `409 workstation_not_active` | The workstation is suspended or archived: reactivate it first |
| `403 suspended_by_owner` on `reactivate` | The owner (or the system) suspended or archived the workstation; only the owner can reactivate it (Workstations page). An application can only undo a suspension it made itself |
| `403 self_service_disabled` / `403 entitlement_exceeded` / `409 capacity_exceeded` | The owner has not allowed that self-service, or the request is above `maxDids`, `maxWorkstations`, the channel total and similar. Change the entitlement in Overview, Integration settings (step-up); the 409 on channels says how many are committed |
| `409 did_not_available`, `did_not_eligible` | The DID is taken, reserved by someone else, in quarantine, disabled, not `active` at the provider, or not offered to this application (offered DIDs, pool, operator or region filters). DID Inventory shows the three statuses |
| `409 did_busy` | Calls are live on the DID. Wait, or transfer or release with `activeCalls: terminate` |
| `409 reservation_expired` | The reservation ran out (default 15 minutes); reserve again |
| A released DID is not available again | It is in quarantine (`quarantineDays`), or its provider status is not `active`, or the owner retired it. Released DIDs shows the reason; the owner can **Force available** (step-up) |
| A DID release stays `waiting` | Live calls are still on it (policy `wait`). After 4 hours the job fails and the DID stays `release_pending`; in Released DIDs the owner can **Retry**, **Force** (terminate live calls) or **Cancel** it (before cleanup; the number returns to assigned) |
| A DID is missing from the available list although it is active | The owner may have put it into maintenance (DID detail, Maintenance switch); it is refused with `409 did_not_eligible` until switched off |
| A replacement failed | Read the failed step in Operations. Failed at `copy_routing`: nothing was moved, the unused new number was given back, start the replacement again. Failed at `release_old`: the workstation already runs on the new number and still holds the old one; release the old number yourself (or retry its release under Released DIDs) |
| An operation stays `running` after a restart | The scheduler resumes jobs on its next tick (30 s). If it stays, read the failed step in Operations and the audit |
| `409 version_conflict` | Someone changed the resource. Read it again, merge, and resend with the new `expectedVersion` |
| `422 field_not_writable` | You sent a controller-owned field (status, ids, counters). Remove it; change state with the lifecycle routes |
| `410 cursor_expired` on `sync/changes` | The cursor is older than 30 days. Take a new `sync/snapshot` and continue from its `snapshotCursor` |
| Sync shows stale or lag | Bizenly stopped reading changes. Check its consumer; **Reconcile** and **Resync** in Synchronization re-check the controller side |
| Integration health `degraded` or `down` | The Overview lists the cause: webhook failures, dead events, sync lag, runtime unreachable or the application disabled. Fix it; `integration.connected` is sent when it recovers |
| Webhook verification event not acknowledged | The receiver must answer 2xx within 10 seconds on the raw body check, not redirect (3xx is a failure), and be reachable from the server. Webhook Logs shows the status and the error |
| `422 webhook_host_not_allowed` | The owner must add the host to `webhookAllowedHosts` (FQDN only, lowercase) in Integration settings |
| A call is refused busy and `channel.limit.reached` arrives | The workstation reached its allocation (`workstation_channels`), the DID its concurrency (`did_concurrency`) or a direction limit. Channel Allocations shows usage; raise the allocation or wait. In direct runtime mode inbound limits are not enforced |
| `429 concurrency_limit` with quota `conference_legs` | The workstation's conference-leg limit is reached; remove a participant or raise `conferenceLegs`. `429 ai_capacity` or `429 ai_budget_exceeded` (`details.limit`: `ai_sessions`, `translation_sessions` or `ai_budget`) are the AI session and monthly budget limits |
| A channel allocation put AI, translation or conference limits to 0 | Fields you leave out keep their current value; on a new allocation they are `null` (no limit of the workstation's own). Only an explicit `0` means none; send `null` (blank in the panel) to remove a limit |
| Inbound calls to a suspended workstation's DID are refused | By design: reactivate the workstation. A DID in `release_pending` or quarantine also refuses calls |
| A DID shows `degraded` or `unreachable` | The trunk is down or calls are failing; this is not `invalid`. Check the trunk on the SIP page and run **Verify** (no call is placed). Recovery after a successful call can take up to 5 minutes. Calls the controller refused itself (CPS, capacity, closed hours, cross-application) do not count against a DID |
| A DID shows `invalid` | The provider status is suspended, invalid or disconnected, or repeated provider rejections, or a configuration mismatch. Invalid DIDs shows the class and the affected workstations; fix the cause and verify, or run the replacement |
| SIP endpoint `registered` is `null` | Asterisk's ARI could not be read. It is not an error of the endpoint; check the Asterisk service |
| `sip.endpoint.registered` or `unregistered` events do not arrive | They come from a 30-second presence job and only for real transitions: the first look after a controller restart, and a look while Asterisk's ARI is unreadable, publish nothing. Subscribe the webhook to the event, check ARI, or poll `GET sip/endpoints`. `trunk.status.changed` is never emitted |
| `whatsapp.sip.activated` never arrives | It is sent once, when the owner activates the connection (state changes to `active`), for a Bizenly application. Subscribe the endpoint to it; a connection that was already active produces nothing |
| `422 validation_failed` on a voice account with `dtmfMode` | A WebRTC account must use `rfc4733`. Choose `rfc4733` or switch WebRTC off. A changed mode shows the account as `pending_apply` until the owner applies the SIP configuration |
| `422 idempotency_key_reused` although the body is identical | The key was first used by a token with another binding. Keys are per binding: use a new key |
| A recording route answers `403 binding_required` or an application cannot pause or stop a recording (`409 conflict`) | Recording routes need a bound token when the application requires binding. A recording that the owner policy makes mandatory cannot be paused or stopped by an application |
| Package or prompt shows the default API host | The downloads from the panel use the active API host of Domains; the public portal pages always show the default host `sip-api.betazeninfotech.com` |
| Documentation portal 404, or no CSP | nginx has not been updated: re-run the upgrade so `betazen-public-api.conf` gets the `/docs/bizenly` location, then `nginx -t` and reload; check the API host exists in Domains |
| Documentation portal asks for a password | `docsAccess` is `basic` (user `bizenly-docs`). The owner can generate a new password in the Documentation section (shown once) |
| Package or prompt shows `<CLIENT_SECRET>` | Correct: downloads contain placeholders only. The real secret is shown once when the credential is created |

## One-command install and installer reliability (release 0.9.1)

The messages below come from the online mode of `install.sh` (`curl ... | sudo bash`, [INSTALLATION.md](INSTALLATION.md) section 0) and from the installer stages. Where: VPS SSH (root). The installer log is `/var/log/betazen-sip/install.log`.

| Message or symptom | Meaning and action |
|---|---|
| `release X is not signed (--require-signature / --key-sha256): nothing was installed` | You asked for a signed release and this one has no `release-manifest.json.sig`. Releases are unsigned until the repository secret `RELEASE_SIGNING_KEY` is set. Run again without the option to accept SHA-256 checking only, or wait for a signed release. Nothing was changed. |
| `release X is not signed, and this server accepts only releases signed by <fingerprint>` | This server already pins a release key, so an unsigned release is refused. Install a signed release, or (owner decision, console only) pin another key with `sudo bash install.sh --release-key=FILE`. |
| `release X is signed with the key A, but the expected key is B: nothing was installed` | The release key is not the one this server expects (the pinned key, else `--key-sha256`, else the one built into the installer). If the key was rotated on purpose, follow [DEPLOYMENT.md](DEPLOYMENT.md) section 13 (pin the new key first). If you did not expect a rotation, stop: do not install, and check the release page and the repository. |
| `this server pins the release key A, not the one given with --key-sha256` | The fingerprint you typed differs from the pinned key. Check the value; nothing was changed. |
| `the manifest signature of release X is NOT valid` or `the archive SHA-256 does not match the manifest` | The files do not match what was signed or listed. Do not install. Run the command again (a download may have been cut off; a retry fetches fresh files); if it repeats, report it. |
| `this server runs N, which is newer than release X: nothing was changed` | The one-command install never replaces an installed release by an older one (the database may be ahead of it). Remove `--release=` to take the newest release, or go back with `sudo bash /root/betazen-sip-N/install.sh --rollback` (the Update Center rules apply, [DEPLOYMENT.md](DEPLOYMENT.md) section 6). |
| `another BetaZen installer run is in progress (lock /run/betazen-sip-install.lock)` | An installer run holds the lock. Wait for it. If you started it with `--detach` or `systemd-run`, run the same command again: it attaches to the running unit `betazen-install` and shows its log (`systemctl status betazen-install`). The lock is released when the run ends, also after a crash. |
| `another one-command install is running on this server` | A second `curl ... \| sudo bash` was started while the first is still downloading or installing (lock `/run/betazen-sip-online.lock`). Wait for the first one; nothing was changed. |
| `no published release found for BetaZen-InfoTech/sip-server` | No stable release exists yet, or GitHub answered 404. A new version is published by the release workflow only after its commit passed CI (about half an hour after the push). Check the Releases page of the repository. |
| `the newest published release is X, older than Y which this installer expects` | The newest release on GitHub is older than `ONLINE_MIN_RELEASE` in this `install.sh`. Either the release of the current version has not been published yet (wait for CI), or the release files were replaced by older ones: do not install; check the Releases page. `--release=X` installs that version on purpose. |
| `download failed: <url> (...)` or the latest release cannot be looked up | GitHub or the network was not reachable, or the release does not exist (HTTP 404). Check outbound HTTPS: `curl -I https://github.com`, DNS in `/etc/resolv.conf`, the clock (`timedatectl`), and that the version given with `--release=` was published. Downloads are retried three times already; run the command again. A proxy or provider firewall that blocks `github.com` or `objects.githubusercontent.com` must allow them. For a network without GitHub, use a mirror ([INSTALLATION.md](INSTALLATION.md) section 2a) or copy the tarball ([INSTALLATION.md](INSTALLATION.md) section 3). |
| `/root/betazen-sip-<v> exists and was not created by this installer: move it away first` | The directory has no `.bootstrap-verified` marker, so the installer will not delete it. Look at it, then `mv /root/betazen-sip-<v> /root/betazen-sip-<v>.old` and run again. |
| `Waiting for cache lock` or a long pause at the package stage | A new server runs `unattended-upgrades` or `apt-daily` for the first minutes and holds the apt lock. Every `apt-get` call of the installer waits up to 10 minutes for it. See what holds it: `ps aux \| grep -E 'apt\|dpkg'`. Do not kill dpkg. If it is still locked after 10 minutes the stage fails: wait for the other process to finish and run the installer again. |
| `the package index could not be updated ... trying again in 20 s` | `apt-get update` failed (lock, or the mirror did not answer). It is tried up to 10 times, about three minutes. If it keeps failing, check DNS and outbound HTTPS to the Ubuntu mirrors. |
| `dpkg could not finish configuring packages` | An earlier run was interrupted in the middle of a package configuration. The installer runs `dpkg --configure -a` at the start of the package stage; when that fails, read its message, fix it, run the installer again. |
| The Asterisk build seems stuck (no output for minutes) | The compile is the long step, usually 10 to 30 minutes, and writes only to `/var/log/betazen-sip/asterisk-build.log`. The installer prints `still compiling Asterisk (N so far)` every minute: if you see it, the build is running. Watch it with `tail -f /var/log/betazen-sip/asterisk-build.log`. If the line stops too, check `ps aux \| grep -E 'make\|cc1'` and `free -m`. When the build fails, the last 40 lines of the build log are printed; `Killed` or `internal compiler error` means out of memory: add RAM or swap, then run the installer again (completed stages are skipped). |
| `swap file not created` / `no swap and only N GB free` / `/swapfile exists already: left as it is` | A 2 GB `/swapfile` is created only when the server has under 6 GB RAM, no active swap, no existing `/swapfile` and at least 16 GB free disk. Otherwise the build runs with fewer jobs and may be slow or run out of memory. Create swap yourself (`fallocate -l 2G /swapfile2; chmod 600 /swapfile2; mkswap /swapfile2; swapon /swapfile2`) and run again. If it says the swap file "could not be activated", the server (some containers) does not allow swap files. The swap file stays after an uninstall; remove it by hand if you do not want it (`swapoff /swapfile; rm /swapfile`, and delete its line in `/etc/fstab`). |
| `sudo: unable to resolve host` | The hostname is missing in `/etc/hosts`. The installer adds `127.0.1.1 <hostname>` itself at the start of a run. |
| The SSH session dropped during the install | A run started with `--detach` continues. Otherwise the process stops; run the same command again: finished stages are skipped. |
| The panel opens on the server but not from outside | The provider has its own firewall (AWS, GCP, Oracle, Azure security groups) that the installer cannot change. Open there the ports `ufw status` lists. |
