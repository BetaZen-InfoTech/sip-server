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

**Renew now** (visible while hostnames are served) re-issues the certificate immediately, even when it is not due. It asks for a confirmation and a step-up, uses the hostnames and the staging/production choice that are active (nothing is taken from the request), and runs as the same privileged job as the activation: the helper's `tls-issue` operation receives the literal first argument `--force-renewal` (validated there) and passes `--force-renewal` to certbot instead of `--keep-until-expiring`, then nginx is reloaded as usual. The request is audited (`domains.tls_renew_requested`, plus `job.requested`). Let's Encrypt allows 5 identical certificates per week, so use it after fixing a DNS or hostname problem, not routinely; the automatic renewal needs no action.

From the console, `sudo -u betazen-agent sudo -n /usr/lib/betazen-sip/helpers/bz-helper tls-status`
lists the certificates, their expiry dates and the renewal timer.

## 5. Optional: DNS provider (Cloudflare, PowerDNS)

**Status: IMPLEMENTED and covered by specs against fake provider APIs. Live use is BLOCKED until the owner enters a scoped token; it has not been run against a real provider.** Manual mode is the default and works exactly as in steps 1-4: nothing is sent to any provider until you choose one and store a token.

Domains & SSL → **Optional: let this panel create the records**. The token is optional.

| Provider | What you enter | What it can do |
|---|---|---|
| Cloudflare | API token | Talks only to `api.cloudflare.com` over HTTPS. Token scope: **Zone / DNS / Edit on the one zone only** (Include → Specific zone). Zone is found by name. |
| PowerDNS | Base URL + API key (+ server id, default `localhost`) | Authoritative HTTP API: reads one name and type at a time, writes `PATCH` with `REPLACE` of the A record set of a role hostname. |

What is touched: **only A (and, to switch off a proxy, AAAA) records of the eight hostnames of this product** (sip-admin, sip-api, sip, sip-meta, rtc, turn, sip-events, sip-media, enabled ones). MX, TXT, NS, CNAME, the zone apex and every other name are never requested, changed or deleted. Every write is `proxied: false` (DNS only); a proxied role record is shown as a problem and repaired on apply. A hostname with several wrong A records is shown as "Needs attention" and left alone.

Flow: **Test connection**, **Plan DNS changes** (per hostname: current records, wanted records, create / update / none), review the exact list, **Apply** (second factor required). The apply recomputes the plan and refuses it ("stale plan") if the provider or the wanted records changed since you looked. Each change is written to the audit log (without the token) and to the configuration history on the page. Afterwards run **Check DNS now**.

The token is stored encrypted in the secret vault, write-only (never returned, never in logs or audit entries). Saving, replacing or removing it, and applying, require a fresh second factor.

**Accepted PowerDNS base URL:** `https://<DNS name or IPv4>[:port]`, or `http://<private IPv4>[:port]` for a management address (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, for example over the WireGuard VPN). No credentials, path, query or IPv6 literal. Port 80, 443 or 1024-65535. Refused: loopback, link-local (including cloud metadata 169.254.x.x), unspecified, multicast and reserved addresses, and this server's own addresses. **One exception, for a PowerDNS installed on this same server:** exactly `http://127.0.0.1:8081` (PowerDNS's own default API address; set `webserver-address=127.0.0.1` and `webserver-port=8081` in `pdns.conf`). Nothing else on loopback is accepted: not `localhost`, `[::1]`, `127.0.0.2`, another port, `https://`, or a path. The connection for it is pinned to that one socket address and only the API calls of the adapter (`/api/v1/servers/<id>/zones/...`, GET and the A-record PATCH) are ever sent; the API key stays write-only and is sent only there. The address must also never be published: the PowerDNS web server has to listen on loopback only. DNS names are resolved at connect time and the connection is pinned to a checked address. Redirects are not followed, a call times out after 10 s and a response is cut at 1 MiB.

## 6. Test TLS and certificate monitoring

Next to every saved hostname the **Test TLS** button performs a real TLS handshake on the host's service port (443 for sip-admin, sip-api, rtc, sip-events, sip-media; 5061 for sip and sip-meta; 5349 for turn) and shows issuer, names, expiry, whether the name matches and whether a public CA chain validates. Only the hostnames saved in step 1 can be tested; the target is what the name resolves to in DNS, and loopback, link-local and reserved answers are refused.

The monitoring collector checks certificate expiry of every enabled hostname on its own port. A host is reported only when the listener presents a certificate that covers its name, so a service that is not installed or not yet set up raises no alert (TURN is probed only when it is enabled). The admin and API hostnames are probed on every sample (15 s); the other role hostnames open a TLS connection to Asterisk, nginx or coturn, so they are probed at most once every 10 minutes and the value in between is the cached expiry counted down. Expiry alerts use the existing `tls.expiry` rule (warning 14 days, critical 3 days).

Diagnostics (Diagnostics page, certificate category): `cert.sip_tls` checks, for every enabled `sip` and `sip-meta` hostname, the certificate on port 5061 with the saved hostname as server name (trusted chain and name match; fails on a bad certificate, warns when nothing answers TLS there), and `cert.hosts_expiry` reads the expiry of every enabled role hostname on its own port (fails under 14 days, warns under 30; hostnames whose service does not serve TLS yet are listed, not alarmed). Both contact only this server (127.0.0.1) and use only saved hostnames.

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
| Provider: `stale plan` | Records changed between plan and apply (or someone edited them): plan again |
| Provider: HTTP 401/403 | Token wrong or without Zone / DNS / Edit on this zone (PowerDNS: API key) |
| Provider: `unsafe_url` | The PowerDNS URL is loopback, link-local, own address, has a path, or is plain http to a non-private address |

## Release 0.9.0: the Bizenly documentation URL

The Bizenly documentation portal is served by the public API host, `sip-api.<domain>`, at `https://sip-api.<domain>/docs/bizenly` (and `/docs/bizenly/<page>`). It needs no new DNS record, hostname role or certificate: it uses the `sip-api` name and the certificate already issued for it, through the `location ^~ /docs/bizenly` block of the public API nginx snippet. Until the `sip-api` role is enabled and has a hostname, the panel shows "activate the API host first" instead of a URL (steps 3 and 4 of the Bizenly setup wizard wait for it). Like the API itself, the name must resolve directly (no HTTP proxy in front) and the page works only over HTTPS. The portal is public for contract content; the owner can put HTTP Basic in front of it (Integrations, Bizenly integration, Documentation). Keep the admin panel on `sip-admin` behind your VPN or access list as before: the documentation portal does not expose the panel.
