# Setup wizard

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Walk from a fresh server to a production-ready controller in 14 steps. Every step shows evidence from real checks on this server.

## Prerequisites

- The controller is installed and you can sign in to the panel.

## Where it runs

Panel page: Setup Center, tab Wizard.

## Steps

1. Open **Setup Center**. The wizard checks all steps once when it opens.
2. Read the first step that is not green (marked "next step"). Open it to see the evidence, what the server does by itself, and what only you or a provider can do.
3. Do the listed action on the linked page, then press **Check again** on that step.
4. Optional steps (management VPN, hardware, operator VPN, applications, AI and Meta, mobile) can be deferred with a reason and resumed later.
5. When all required steps are green, the production gate also needs a recent diagnostics run without critical failures, a backup less than 24 hours old, hardened SSH, active email OTP and no configuration drift.

## Expected result

Required steps show "Ready" and the header says "Ready for production".

## Validation button

Press **Check all**. Steps whose module is not installed in this release show "Not installed yet" and do not count as failures.

## Common errors

| Error | What to do |
|---|---|
| A step stays "Waiting for you or a provider" | It needs something outside this server (for example a DNS record or an SMTP account). The step says what. Items you tick as "confirmed by you" are recorded but never turn a check green. |
| "Checks just ran" | Check all is limited to once every 10 seconds. Wait and press it again. |

## Rollback

The wizard only reads and records. Deferring a step is undone with Resume.

## Evidence to export

Download the readiness report (JSON or Markdown) from the Readiness report tab. It contains no secrets.
