# Diagnostics

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Run real tests of network, DNS, certificates, SIP, media, API, storage and security.

## Prerequisites

- None. Some tests need your input and report BLOCKED until you provide it (a trunk, SMTP, a domain).

## Where it runs

Panel page: Diagnostics.

## Steps

1. Press **Run all** or a single category. Results appear while the run progresses.
2. For each non-passing result read the evidence, the explanation and "What to do".
3. Download the report (no secrets) when you need to keep evidence.

## Expected result

No critical failure in the summary.

## Validation button

The summary line and the History list.

## Common errors

| Error | What to do |
|---|---|
| A result warns about a snapshot | The privileged snapshot is older than 24 hours. Refresh it on the Server page. |
| A run is already in progress | Only one run at a time. Wait for it to finish. |

## Rollback

Diagnostics only reads; there is nothing to roll back.

## Evidence to export

The downloaded report.
