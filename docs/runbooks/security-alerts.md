# Security alert emails

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Get an email for new sign-ins, failed verification and security-relevant configuration changes.

## Prerequisites

- An SMTP account (Alerts page).

## Where it runs

Panel page: Security, card "Security alert emails".

## Steps

1. Choose which events to mail and the recipient (empty means the owner email). Save (asks to confirm it is you).
2. Press **Send test alert** and check the history table.

## Expected result

The test alert shows "sent". Without SMTP it shows "blocked smtp" and the card says what to fix.

## Validation button

The history table lists every alert with its state.

## Common errors

| Error | What to do |
|---|---|
| Alerts stay "blocked smtp" | Configure and verify SMTP on the Alerts page. |
| State "suppressed" | At most 30 mails per hour are sent; the rest are recorded as suppressed. |

## Rollback

Switch alerts off in the settings.

## Evidence to export

The alert history. Mails never contain codes, tokens or call content.
