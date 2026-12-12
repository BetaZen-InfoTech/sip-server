# Recovery through the provider console

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Regain access when SSH or the panel does not work.

## Prerequisites

- Access to the provider web console.

## Where it runs

Where: provider panel (web console).

## Steps

1. Open the console and log in as root (use the provider reset if needed).
2. Check services: `systemctl status betazen-api nginx asterisk`.
3. If an SSH hardening run is pending, wait for its timer: the old SSH settings come back automatically.
4. If sign-in fails: `betazen-sip login-token` gives a console code. If the email code does not arrive, `betazen-sip email-otp off --confirm`.
5. Last resort: `betazen-sip owner reset --confirm`.

## Expected result

You can sign in again.

## Validation button

Setup Center > Check all.

## Common errors

| Error | What to do |
|---|---|
| Locked after too many attempts | Wait 15 minutes. |

## Rollback

Not applicable.

## Evidence to export

Audit entries with actor local-console.
