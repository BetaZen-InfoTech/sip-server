# Domains, DNS and SSL

Admin panel → **Domains & SSL**, or **Integration guides → Domain & SSL setup** (the same live setup next to the
guides). Everything below can be done from the browser. Nothing is assumed:
each status shown is the result of a live check.

## 1. Choose the hostnames

Enter the base domain (for example `betazeninfotech.com`) and save. Saving requires a fresh
verification (step-up). The server suggests one hostname per service:

| Role | Default name | Used for | Ports |
|---|---|---|---|
| sip-admin | `sip-admin.<domain>` | This admin panel | 443 (80 for certificate validation) |
| sip-api | `sip-api.<domain>` | Application API `/v1` | 443 |
| sip | `sip.<domain>` | SIP over TLS for trunks and devices | 5061 |
| sip-meta | `sip-meta.<domain>` | WhatsApp Business Calling (Meta SIP) | 5061, RTP |
| rtc | `rtc.<domain>` | Reserved name for WebRTC. In release 0.7.0 WebRTC signalling is served at `https://sip-api.<domain>/rtc/ws` | 443 |
| turn | `turn.<domain>` | TURN/STUN. The `turn` name enables TURN over TLS (5349); without it UDP/TCP 3478 still work | 3478, 5349 |
| sip-events | `sip-events.<domain>` | Inbound provider callbacks | 443 |
| sip-media | `sip-media.<domain>` | Recording downloads | 443 |

`sip-admin` and `sip-api` are enabled by default. Use **Customise hostnames** to enable more roles,
or to give a role a name outside the base domain. If you change the base domain later, hostnames
that followed the old default move to the new one. Names you customised stay as they are.

The public IPv4 is detected from the server's interfaces. A server behind 1:1 NAT asks OpenDNS
(`myip.opendns.com`) instead. You can override the detected address.

**WebRTC and TURN (0.7.0).** Mobile apps refuse the self-signed certificate of the server IP, so they need the `sip-api` hostname with a trusted certificate. The installer includes `turn.<domain>` in the same certificate when its DNS record (DNS only, no proxy) points here; the certificate is copied to coturn and renewed by a deploy hook. Without that record TURN over TLS stays off and the WebRTC page says so.

## 2. Create the records

Create one **A** record per enabled hostname, with value = the server IPv4 and TTL 300. The page
shows each name with a copy button. It also offers the full set as a BIND zone fragment, CSV or JSON
(`GET /admin/v1/domains/zone?format=bind|csv|json`).

- **Cloudflare:** set every record to **DNS only (grey cloud)**. A proxied (orange) record resolves
  to Cloudflare's addresses. SIP, RTP and TURN do not work through it, and the server's certificate
  cannot be validated.
- **Do not create AAAA records.** IPv6 is not configured end to end.
- Existing website, MX, SPF and DKIM records are never touched.

## 3. Verify

**Check DNS now** resolves every enabled hostname in two ways:

- through four public resolvers: Cloudflare 1.1.1.1, Google 8.8.8.8, Quad9 9.9.9.9 and OpenDNS
  208.67.222.222;
- directly at the domain's own authoritative name servers, found by walking up the name.

| Status | Meaning |
|---|---|
| Points here | Every resolver returns exactly this server |
| No record | No A record anywhere |
| Wrong IP | It points somewhere else |
| Proxied | It resolves to a Cloudflare edge address (orange cloud) |
| Propagating | The authoritative servers or some resolvers are correct, others still have the old answer |
| Propagating · certificate OK | Every authoritative name server already returns this server; only public caches lag |
| Check failed | No resolver answered (check outbound DNS from the server) |

A cache that looked the name up before the record existed keeps "no record" for the zone's
negative TTL (the SOA minimum: 30 minutes on Cloudflare), so "Propagating" right after adding a
record is normal. Let's Encrypt resolves from the authoritative servers, so it is not affected.

Warnings are shown for extra A records, stale AAAA records, resolvers that did not answer, and CAA
records that do not allow Let's Encrypt (the record to add is named). Each check is stored and
recorded in the audit log.

## 4. Certificate

**From the installer (0.6.1 and later):** `install.sh --domain=<domain>` does steps 1–4 below on its own. It runs at the end of every installer run and upgrade, but only when `sip-admin` already points at this server. See [INSTALLATION.md](INSTALLATION.md).

**From the panel:**

When `sip-admin` shows **Points here** or **Propagating · certificate OK**, the **Trusted
certificate** section becomes available. A DNS change of a hostname or of the server address resets
its status until the next check.

1. Run the **staging test** first. It uses the Let's Encrypt staging CA: the whole flow is
   exercised, but browsers do not trust the result, and no production rate limit is used.
2. Then **Issue trusted certificate**.

Both steps run as a privileged job, with live output on the page and under **Jobs**. The job runs
these steps in order:

1. Checks locally that nginx serves `/.well-known/acme-challenge/` for each name.
2. Runs `certbot certonly --webroot -w /var/www/betazen-acme` for `sip-admin` (plus `sip-api` if its
   DNS is verified), with ECDSA P-256 and `--keep-until-expiring`.
3. Writes `/etc/nginx/sites-available/betazen-domains` (the admin panel on `sip-admin`, `/v1` on
   `sip-api`), runs `nginx -t`, restores the previous file on failure, and reloads nginx.
4. Connects to itself with SNI and confirms that each name presents its certificate.

Renewal is automatic (`certbot.timer`). A deploy hook reloads nginx after each renewal. Port 80 must
stay open, because HTTP-01 validation uses it. The admin panel stays reachable on the server IP with
the self-signed certificate as a fallback. **Stop serving hostnames** removes the hostname sites.

From the console, `sudo -u betazen-agent sudo -n /usr/lib/betazen-sip/helpers/bz-helper tls-status`
lists the certificates, their expiry dates and the renewal timer.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Proxied | Cloudflare: set the record to DNS only (grey cloud) |
| Propagating for long | Lower the TTL, wait for the old TTL to expire. The authoritative row shows what is published |
| CAA warning | Add `<domain> CAA 0 issue "letsencrypt.org"` next to the existing CAA records |
| certbot `CAA record ... prevents issuance` | Same as the CAA warning |
| `nginx does not serve the ACME challenge directory` | Re-run the installer (0.4.0+), which writes the port-80 challenge location |
| certbot `Connection refused` / `Timeout during connect` | Port 80 is blocked upstream (provider firewall) or DNS points elsewhere |
| `too many certificates already issued` | Production rate limit: wait, and use staging for tests |
