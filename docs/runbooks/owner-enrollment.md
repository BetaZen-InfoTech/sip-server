# Owner enrollment and sign-in factors

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Create the single owner account with a password, an authenticator app and recovery codes.

## Prerequisites

- The one-time enrollment code from the installer output (Where: VPS SSH (root)).

## Where it runs

Panel page: first visit, then Security.

## Steps

1. Open the panel address. The enrollment form asks for the owner email, a long password and the console code.
2. Scan the QR code with an authenticator app and enter the 6-digit code.
3. Save the recovery codes in a safe place. They are shown once.
4. Later: Security page > Recovery codes can generate new codes (this invalidates the old ones).

## Expected result

You are signed in and the Security page shows your factors.

## Validation button

Sign out and sign in again: password, code, authenticator.

## Common errors

| Error | What to do |
|---|---|
| You lost the authenticator | Use a recovery code at the second step. |
| You lost everything | Where: VPS SSH (root): `betazen-sip owner reset --confirm`. This is the last resort and is audited. |

## Rollback

Not applicable. The owner account cannot be removed from the panel.

## Evidence to export

Audit log entries for enrollment and sign-in.
