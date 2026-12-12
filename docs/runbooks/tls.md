# TLS certificates

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Issue and renew certificates for the controller hostnames.

## Prerequisites

- DNS verified for the hostnames (see [dns](dns.md)).
- The provider firewall allows TCP 80 and 443.

## Where it runs

Panel page: Domains & SSL.

## Steps

1. Issue first with the staging option to test, then issue the production certificate.
2. The agent runs the issuance and reloads nginx. Renewal runs on a timer.

## Expected result

The served certificate is trusted and has at least 14 days left.

## Validation button

Setup Center step 5 (TLS) and the Diagnostics certificate tests.

## Common errors

| Error | What to do |
|---|---|
| Issuance fails | Read the job log; the usual cause is DNS or port 80 not reachable. |

## Rollback

Remove the hostname sites on the same page.

## Evidence to export

Job logs. Details: [DNS_SSL_SETUP.md](../DNS_SSL_SETUP.md).
