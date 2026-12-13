# Logging

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Read the controller logs. They are JSON lines with secrets removed.

## Prerequisites

- Access to the server console.

## Where it runs

Where: VPS SSH (root).

## Steps

1. `journalctl -u betazen-api -o cat` shows the API logs; each line is JSON with ts, level, component, nodeId and msg.
2. Journald is capped by size and time; files in /var/log/betazen-sip are rotated weekly.

## Expected result

Lines never contain passwords, tokens, keys or one-time codes.

## Validation button

Search the output for a known secret value: it must not appear.

## Common errors

| Error | What to do |
|---|---|
| Logs are missing | Check the journald limits in /etc/systemd/journald.conf.d/90-betazen.conf. |

## Rollback

Not applicable.

## Evidence to export

Excerpts of the logs (already redacted).
