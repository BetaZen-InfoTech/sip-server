# DNS records

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Create the DNS records for the controller hostnames. SIP hostnames must not be proxied.

## Prerequisites

- A domain you control and access to its DNS provider.

## Where it runs

Panel page: Domains & SSL, then your DNS provider.

## Steps

1. Domains & SSL: enter the base domain and enable the hostnames you need.
2. Where: DNS provider. Create the A records shown by the panel, with the proxy off for SIP names.
3. Press verify. The panel checks the authoritative name servers.
4. Optional, DNS provider: PowerDNS installed on this same server is entered as exactly `http://127.0.0.1:8081` (set `webserver-address=127.0.0.1`, `webserver-port=8081`, `api=yes` and an API key in `pdns.conf`). No other loopback address or port is accepted, because the panel must never be able to call other local services; a remote PowerDNS uses `https://` or a private management address.

## Expected result

Each enabled hostname shows DNS ok.

## Validation button

Setup Center step 4 (Domain) turns green.

## Common errors

| Error | What to do |
|---|---|
| Record not found yet | Wait for propagation and verify again. |
| Provider: `unsafe_url` | Only `http://127.0.0.1:8081` is allowed on loopback; use https or a private management IPv4 for a remote PowerDNS. |

## Rollback

Remove the record at the provider.

## Evidence to export

The DNS check results on the page. Details: [DNS_SSL_SETUP.md](../DNS_SSL_SETUP.md).
