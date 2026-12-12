# Security keys (WebAuthn)

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Register a hardware or phone security key as an additional second factor.

## Prerequisites

- The panel is opened at its https hostname with a production (not staging) certificate. Security keys are blocked on an IP address by design.
- A security key or a phone that supports passkeys.

## Where it runs

Panel page: Security, card "Security keys".

## Steps

1. Open the panel at https://your-admin-hostname.
2. Security page: enter a name and press **Add security key**, confirm it is you, and touch the key when the browser asks.
3. At the next sign-in the second step offers **Use security key**.

## Expected result

The key is listed with its creation time; sign-in with the key works.

## Validation button

Sign in once using the key, then check "last used".

## Common errors

| Error | What to do |
|---|---|
| BLOCKED: unavailable on this address | Activate a production certificate for the admin hostname on the Domains & SSL page and open the panel by that name. |
| The request was cancelled or timed out | Try again and touch the key when it blinks. |

## Rollback

Remove a key on the card (asks to confirm it is you). The authenticator app always remains.

## Evidence to export

Audit entries auth.webauthn.*. Live registration needs a real authenticator and a production hostname: it stays BLOCKED until you have them.
