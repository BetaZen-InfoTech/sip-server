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
3. To re-issue at once (after fixing DNS or a hostname problem): **Renew now** on the same page, confirm, step-up. It re-issues the active hostnames with `certbot --force-renewal`; Let's Encrypt allows 5 identical certificates per week, so do not repeat it. Test the staging certificate first if unsure.
4. **Test TLS** next to a hostname shows what the service on its port presents; the Diagnostics tests `cert.sip_tls` (port 5061) and `cert.hosts_expiry` check every role hostname.

## Expected result

The served certificate is trusted and has at least 14 days left.

## Validation button

Setup Center step 5 (TLS) and the Diagnostics certificate tests.

## Common errors

| Error | What to do |
|---|---|
| Issuance fails | Read the job log; the usual cause is DNS or port 80 not reachable. |
| `cert.sip_tls` warns: nothing answers on 5061 | SIP over TLS is not set up on Asterisk yet; apply the SIP settings after the certificate exists. |
| `cert.hosts_expiry` fails | A role host has under 14 days left: check `certbot.timer`, DNS and port 80, then **Renew now**. |
| Renew now: rate limit error in the job log | Let's Encrypt duplicate-certificate limit; wait, the existing certificate stays in use. |

## Rollback

Remove the hostname sites on the same page.

## Evidence to export

Job logs. Details: [DNS_SSL_SETUP.md](../DNS_SSL_SETUP.md).
