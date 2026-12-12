# Email code at sign-in

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Require a code sent to the owner email on every new sign-in, in addition to the authenticator app or a security key.

## Prerequisites

- An SMTP account entered on the Alerts page.
- A successful test email from that page (this verifies the account).

## Where it runs

Panel page: Security, card "Email code at sign-in".

## Steps

1. Alerts page: enter the SMTP settings and press **Send test email**. Wait for "Test email sent".
2. Security page: press **Send activation code**. A code arrives at the owner email.
3. Enter the code and press **Activate**. Both steps ask you to confirm it is you.
4. From now on every new sign-in asks for the email code, then the authenticator app or a security key.

## Expected result

The card shows "active". The next sign-in asks for an email code.

## Validation button

Sign in from a private window and receive the mail.

## Common errors

| Error | What to do |
|---|---|
| The card shows BLOCKED | Configure SMTP and send a successful test email first. |
| The email cannot be sent at sign-in | The sign-in switches to the console code so you are never locked out. Where: VPS SSH (root): `betazen-sip login-token`. The Security card shows the last fallback. Fix the SMTP account. |

## Rollback

Turn it off on the card (typed phrase TURN OFF EMAIL OTP). If you cannot sign in at all, Where: VPS SSH (root): `betazen-sip email-otp off --confirm`.

## Evidence to export

Audit entries security.email_otp.* and the alert history.
