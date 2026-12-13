# Command Center (jobs, runs and manual commands)

Panel page: **Jobs** (Command Center).

## Purpose

Every change that needs root runs as a privileged job through the restricted agent. The Command Center shows each job with its exact parameters, its output and its audit entries, lists the long-running work that has its own page, and offers a catalog of commands you can copy into your own shell.

## Tabs

| Tab | What it shows | Starts anything? |
|---|---|---|
| Privileged jobs | Jobs, newest first, filtered on the server by operation, status and date, 25 per page ("Load more"). Open a job for its live log and the audit entries written for it. | No |
| Upgrades, restores and changes | Upgrade, restore, backup, SSH and staged network runs side by side, each linking to the page that manages it. | No (read-only) |
| Manual commands | Copyable commands for your own SSH or MikroTik session, each with where it runs, the expected output and its risk. | No (the panel never runs them) |

## Live log

The log follows the job over a server-sent event stream. If the stream cannot be held (a proxy that buffers, a browser without EventSource), the panel says "refreshing every few seconds" and polls instead. Nothing is lost either way: the stored output is the same.

## Redaction

Output is redacted before it is stored: `key=value` secrets, `--password X` style options (not short ones such as `-p X`), bearer tokens, credentials in URLs, age identities, JWTs and PEM private-key blocks are replaced by `[redacted]`. This is a safety net; the helper does not print secrets in the first place.

## Admin API (for scripts)

- `GET /admin/v1/openapi.json` (owner session): every admin route, with step-up and idempotency flags.
- `GET /admin/v1/jobs?op=&status=&from=&to=&cursor=&limit=` returns `{ jobs, nextCursor }`.
- `GET /admin/v1/jobs/:id/events` (server-sent events: `line`, `status`, `end`; `Last-Event-ID` resumes). When the owner session ends, the stream stops with an `end` event that carries `reason: "session_ended"`; the job itself keeps running.
- `Idempotency-Key: <8-128 characters>` on job-starting POSTs (TLS, backups, updates, configuration apply and rollback, SIP and WebRTC apply, recovery): a repeat returns the first response with `Idempotent-Replayed: true`. If the first request started a job but then failed, the repeat returns that job with `warning.code` `request_incomplete`: check the audit log, its entry may be missing.
- `If-Match: "cfg-asterisk-<n>"` on `POST /config/sets/asterisk.generated/apply`: take the value from the `ETag` of `GET /config/sets/asterisk.generated`; a stale value gives 412 `precondition_failed` and nothing runs.
- `GET /admin/v1/audit?beforeId=` pages the audit log by cursor (`nextBeforeId`).

## Common errors

| Message | Meaning | Fix |
|---|---|---|
| `another privileged job is still running` (409) | One job runs at a time. | Wait for it to finish. |
| `agent not reachable` | `betazen-agent` is stopped. | Manual commands, "Restart the privileged agent". |
| `idempotency_key_reused` (422) | The key was used for a different request. | Use a new key. |
| `precondition_failed` (412) | The configuration changed since you read it. | Reload the set, review the diff, apply again. |
