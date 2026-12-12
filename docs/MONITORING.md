# Monitoring, alerts and billing

Release 0.7.x (Phase 12). Status: **IMPLEMENTED**, tests written; live checks pending (see [TESTING.md](TESTING.md)).

## 1. Metrics

A collector inside the API process samples every 15 seconds and stores one snapshot per minute (kept 14 days). Each source has its own 3 second timeout. **A source that cannot be measured leaves its series absent; it is never reported as zero.** The panel shows "not measured" and lists the collector errors.

Groups: host (CPU from `/proc/stat` deltas, load, memory, swap, uptime, network counters), disks per mount, services, Asterisk (ARI reachable, channels, bridges), call runtime, calls (active by direction, started/answered/failed in 5 minutes, peak calls per second, average setup time, end causes derived from Q.850), trunks (registration state, active calls, channel limit), RTP quality, recordings, webhooks and outbox, CDR lag, sign-in failures, TLS certificate expiry (the admin and API host names and the IP certificate), backup age, billing backlog.

### RTP quality

Every 30 seconds, for up to 100 live call legs, the controller reads the RTCP statistics Asterisk keeps for the channel (jitter, loss, round trip). A leg is "poor" when jitter is above 30 ms, loss above 3 % or round trip above 300 ms. The exact RTCP value format must be confirmed on Asterisk 22 during the live test; the parser is written against the documented format and is listed as a live check.

### Prometheus endpoint (loopback only)

```bash
curl http://127.0.0.1:9464/metrics
```

It listens on `127.0.0.1` only, is **not** proxied by Nginx and is not opened in the firewall. Requests that carry `X-Forwarded-For`, `Forwarded` or `X-Real-IP`, or come from a non-loopback peer, are refused. It contains no phone numbers, caller addresses or tenant names (trunk and service names only). To scrape it from another machine, use an SSH tunnel or the management VPN. `BETAZEN_METRICS_PORT=0` turns it off.

## 2. Alerts

Alert rules are **built in**; the owner edits thresholds, hold time, repeat interval and on/off (**Alerts > Rules**, needs a fresh verification). There is no expression language.

Each rule and label set moves `pending > firing > resolved`:

- it fires only after the condition holds for the rule's hold time;
- it resolves after two clean evaluations (hysteresis);
- one open alert exists per rule and label set (no duplicates);
- a series that cannot be measured neither fires nor resolves an alert;
- during maintenance mode (restore, upgrade) service-down style rules do not open new alerts.

Rules: CPU, memory, disk free, service down, Asterisk down, call runtime disconnected, trunk down, poor RTP legs, call failure ratio, dead webhooks, webhook backlog, CDR lag, TLS expiry, backup age, off-site backup age, backup verification age, sign-in failures, recording failures, unrated billing usage.

### Email

**Alerts > Notifications** holds the recipient (empty = owner email), quiet hours (warnings are deferred and sent as one digest; critical alerts may bypass), the hourly cap (excess goes into the next digest) and the **SMTP account**.

SMTP is **BLOCKED until you enter an account**: host, port 465 (implicit TLS) or 587 (STARTTLS), user, password and sender. TLS with certificate verification is mandatory; if STARTTLS is not offered the send is aborted. The password is stored encrypted and is write-only. "Send test email" sends a real message (3 per 10 minutes). Until SMTP works, notifications are recorded as `blocked_smtp` and the alert is still listed in the panel.

Mail text holds the rule, severity, labels, value, threshold, time and the panel link. It never holds phone numbers, SIP credentials, audio or tokens.

This SMTP account is for alert emails. It does not switch the owner sign-in code from the console token to email.

## 3. Billing

Money is stored as integer micro-units (one millionth of a currency unit) and rounded half-up to the currency's minor unit only on statements and display. **No rate is pre-filled.**

- **Usage**: one record per call leg, per DID day and per recording-storage day. Trunk legs are confirmed by the operator CDR (`billsec`); a record is provisional until its CDR arrives or the grace period ends. Phone numbers are not stored: only the first digits and a keyed hash.
- **Rate cards**: *cost* cards per trunk (what the operator charges you) and *price* cards per application. Rules match by usage kind, direction, leg and the longest number prefix; rounding increment, minimum time and connect fee are per card. Active cards are immutable; activation cannot be back-dated; a new version replaces the old one from its start time.
- **Ledger**: insert-only. A correction is a reversal plus a new charge; retries are idempotent.
- **Usage statements** (not tax invoices): per application, closed month and currency; frozen with a checksum; can be voided and re-issued. CSV and JSON download.
- **Reconciliation**: computed operator cost versus the statement total you enter, with counts of missing CDRs, CDR-only calls, duration mismatches and unrated records.

Limits: DID and recording snapshots count current allocations only (history is not kept); AI usage kinds have a record format but no producer until Phase 10; amounts exist only after you enter rate cards and the operator tariff.

`/v1/billing/*` lets an application read its own price-side summary and statements (scope `billing:read`). Cost, margin and trunk data are never exposed.

## Phase 13 hardening gauges and alerts

| Alert rule (gauge) | Meaning | Warn / critical |
|---|---|---|
| `fraud.refusals` (`fraud.refusals_1h`) | calls refused by fraud protection in the last hour | 10 / 100 |
| `fraud.spend_cut` (`fraud.cuts_24h`) | live calls ended by a daily spend cap in 24 hours | 1 / none |
| `sip.bans` (`sip.bans_active`) | addresses currently banned for failed SIP authentication | 5 / 50 |
| `sip.orphans` | application endpoints without an application or voice account | 1 / none |
| `backup.offsite_pending` (`backup.offsite_pending_age`) | age of the oldest backup held until its off-site upload | 26 h / 72 h |
| `ai.circuit_open` (`ai.circuits_open`) | AI provider circuits currently open (for 2 minutes) | 1 / none |
| `rtc.ws_denied` (`rtc.ws_auth_denied_1h`) | WebSocket connections refused for a missing, used or expired ticket in the last hour | 50 / 500 |

Each has a Prometheus family and a rule whose thresholds can be tuned on the Alerts page. A source that cannot be read reports "not measured" and never fires.
