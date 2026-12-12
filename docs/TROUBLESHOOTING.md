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
