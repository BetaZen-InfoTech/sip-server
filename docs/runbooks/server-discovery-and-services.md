# Server discovery and services

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

See the server facts and control the allowed services from the panel.

## Prerequisites

- The privileged agent is running (for the snapshot and service actions).

## Where it runs

Panel page: Server.

## Steps

1. Overview tab: press **Refresh (privileged)** to read a fresh snapshot (versions, ports, firewall).
2. Listening ports tab: databases, Redis, ARI, AMI and the API ports must be on loopback. A red row is a finding.
3. Services tab: choose an action. Restarting or stopping Asterisk while calls are connected asks for a typed phrase (RESTART ASTERISK or STOP ASTERISK). Restarting the API is scheduled so the job can finish.
4. MongoDB and the privileged agent are not controllable from the panel (console only).

## Expected result

The job log shows success and the service state updates.

## Validation button

The Services tab shows "active" for the service after the job.

## Common errors

| Error | What to do |
|---|---|
| "Privileged snapshot missing" | The agent is not running or the job failed. See [Troubleshooting](../TROUBLESHOOTING.md). |
| An nginx action is refused | The configuration test (nginx -t) failed; nothing was changed. |

## Rollback

A failed nginx test changes nothing. Other services can be started again from the same page.

## Evidence to export

Job outputs on the Jobs page.
