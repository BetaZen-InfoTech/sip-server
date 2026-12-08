# BetaZen SIP Controller — Master Development & Deployment Specification v2.0

**Revision mandate:** This is the consolidated, frontend-first specification. Sections 29–43 are mandatory implementation requirements and override any earlier wording that implies routine manual server configuration. All original functional requirements remain in scope. No second SIP server is required.

**Company:** Betazen Infotech Private Limited  
**Project:** `betazen-sip-controller`  
**Status:** Implementation specification for Claude / engineering team; not an installed or tested product.  
**Deployment:** One owner, one VPS or dedicated server, multiple authorized application integrations.

## 1. Mandatory instructions for the implementation agent

Build a complete working repository, not a dashboard mockup. Implement frontend, backend, database migrations, telephony configuration, local privileged agent, installer, API documentation, tests and operational documentation. Inspect the existing repository before modifying it; preserve working integrations and migrate data safely. Never invent provider credentials, claim a provider is connected without a real test, or replace unfinished functionality with fake success responses. Mark unavailable integrations as pending configuration. Use English for code, UI and documentation. Deliver in independently testable phases. Do not introduce multiple SIP servers, Kubernetes or a distributed cluster in the current release. Bizenly and WAapi remain independent existing applications. External AI, SMTP, Meta, FCM/APNs and optional backup storage are external services, not additional SIP servers.

## 2. Product scope and ownership

The SIP Controller is a private infrastructure control plane, not a public customer portal. Only the company owner may access its administration interface. No public registration, reseller, agency, staff or customer admin accounts. External applications receive scoped service credentials and tenant-specific resources, never root, database, ARI, AMI or admin access. Bizenly workstations, WAapi accounts and standalone calling applications consume a common Voice API. Customer-facing IVR/AI builders can live in those applications; this server validates, versions and executes their published configurations. Support manual owner configuration as well.

## 3. Single-server topology

```mermaid
flowchart TD
 J[Jio ONT] --> SW[CRS326 VLAN switch]
 A[Airtel ONT] --> SW
 V[Vi ONT] --> SW
 B[BSNL ONT] --> SW
 SW --> R[CCR2004 routing and VPN]
 R --> S
 M[Meta official WhatsApp Calling] --> S
 X[Authorized external SIP peers] --> S
 subgraph VPS[One Ubuntu VPS]
 S[SIP ingress: Asterisk or optional gateway] --> P[Asterisk PJSIP and media]
 P --> C[Local call runtime ARI]
 C --> I[IVR and AI media adapter]
 C --> D[PostgreSQL and Redis]
 C --> O[Recording storage]
 C --> E[API and durable event outbox]
 U[Private owner admin] --> G[Restricted local system agent]
 G --> S
 G --> P
 end
 I <--> AI[External AI APIs]
 E <--> BI[Bizenly backend]
 E <--> WA[WAapi backend]
 E <--> CA[Calling application backend]
 BI --> PUSH[FCM / APNs]
 WA --> PUSH
 CA --> PUSH
 PUSH --> PHONE[Mobile app]
 PHONE <-->|WebRTC media and signaling| P
```

Control traffic uses HTTPS; SIP signaling and RTP/SRTP media do not travel through the REST API. Keep local services on loopback or private sockets. Use one node identifier for future compatibility; no remote node orchestration now.

## 4. Server procurement and capacity

| Item | Initial target |
|---|---|
| OS | Ubuntu 24.04 LTS, fresh minimal x86_64 |
| CPU | 16 vCPU, preferably dedicated cores |
| RAM | 64 GB |
| Disk | 500 GB NVMe minimum; separate recording volume if available |
| Network | 1 Gbps, preferably unmetered; verify actual throughput and UDP support |
| IP | Dedicated static public IPv4; IPv6 optional only if fully configured |
| Location | Indian data center, subject to operator approval |
| Access | Provider console and owner SSH key / sudo |
| GPU | Not needed initially when using external AI APIs |

These are starting specifications, not a guaranteed 1,000-channel rating. Track operator channels, SIP legs, bridges, CPS, media bandwidth, transcoding CPU, AI sessions, translation streams, disk and provider rate limits separately. Load test with SIPp and controlled media endpoints; increase limits only after measurement. Single VPS is a single point of failure. Off-site encrypted backup is mandatory for disaster recovery; it is not a second live SIP node.

## 5. Technology and local service layout

React + Vite + TypeScript + Tailwind admin; Node.js/NestJS backend; PostgreSQL migrations; Redis/BullMQ jobs; Python/FastAPI streaming media adapter; Asterisk 22 LTS with current supported security patch, PJSIP, ARI, CEL/CDR; Nginx; coturn; WireGuard; FFmpeg; systemd; optional Docker Compose for application services; optional Kamailio/RTPengine on the same host only when needed. Prometheus metrics and local monitoring; structured logs and rotation. Use supported pinned versions and a lockfile. Verify actual Asterisk build modules and WebSocket media support before selecting transport; use ARI External Media RTP or supported media WebSocket with a tested adapter. Do not assume Ubuntu default Asterisk package is version 22.

| Service | Binding / exposure |
|---|---|
| Nginx HTTPS | public API/WSS, private admin vhost |
| API backend | 127.0.0.1:3000 (example) |
| AI adapter | 127.0.0.1:8000 (example) |
| PostgreSQL | loopback:5432 |
| Redis | loopback:6379 |
| ARI | loopback:8088 or TLS/private equivalent |
| AMI | loopback:5038, least privilege if required |
| Privileged agent | local Unix socket, authenticated caller |
| Asterisk SIP | approved operator VPN/peer interfaces |
| RTP | configured UDP range and authorized media peers |

If Kamailio is enabled, allocate separate listener addresses/ports for gateway and Asterisk; do not bind both to the same IP:port. Disable direct media where recording, AI or translation requires anchored audio. Use native systemd for telephony where appropriate; containers must not accidentally expose private ports or bypass firewall rules.

## 6. DNS, domains and public IP — DNS-only mandatory

Use the following proposed names under `betazeninfotech.com`; owner must confirm ownership and availability. Replace `<PUBLIC_IPV4>` with actual static server IP. At the authoritative DNS provider create these records. Cloudflare users must set Proxy status **DNS only (grey cloud)** for every SIP platform hostname. Do not use orange-cloud HTTP proxy, CDN proxy, tunnel or shared proxy IP for SIP/RTP. DNS-only returns the actual server IP and exposes it; firewall and provider DDoS protection are essential.

| Name | Type | Value | TTL | Purpose |
|---|---|---|---|---|
| sip-admin | A | `<PUBLIC_IPV4>` | 300 | Owner admin, VPN/firewall restricted |
| sip-api | A | `<PUBLIC_IPV4>` | 300 | HTTPS application API |
| sip | A | `<PUBLIC_IPV4>` | 300 | Generic SIP endpoint |
| sip-meta | A | `<PUBLIC_IPV4>` | 300 | Official Meta SIP endpoint |
| rtc | A | `<PUBLIC_IPV4>` | 300 | WebRTC WSS signaling |
| turn | A | `<PUBLIC_IPV4>` | 300 | TURN/STUN |
| sip-events | A | `<PUBLIC_IPV4>` | 300 | Optional WSS event endpoint |
| sip-media | A | `<PUBLIC_IPV4>` | 300 | Optional authenticated media HTTP endpoint |

Do not create AAAA records unless IPv6 is configured end-to-end. Optional SIP SRV records only if clients/providers require them, e.g. `_sips._tcp.sip` SRV priority 10 weight 10 port 5061 target `sip.betazeninfotech.com.`; provider requirements override. Do not modify existing website or MX records. SMTP sender SPF/DKIM/DMARC must follow chosen email provider; merge SPF rather than create duplicate records. PTR/rDNS is set by VPS provider when needed, not ordinary A records.

### Authoritative DNS / PowerDNS distinction

DNS-only is a record/proxy policy, not a requirement to install PowerDNS. Prefer existing authoritative DNS provider; it avoids adding a critical service to this single VPS. If owner explicitly uses PowerDNS, implement optional authoritative DNS adapter (API token restricted to zone/records, audit and dry run), not a recursive public resolver. Self-hosting authoritative DNS requires registrar delegation, glue where applicable, TCP/UDP 53 and resilient authoritative nameservers; do not change delegation automatically. No requirement for local PowerDNS in phase one. Provide manual DNS mode plus optional Cloudflare DNS API or PowerDNS API adapter; never request unrestricted account tokens.

### DNS validation

```bash
dig +short A sip-api.betazeninfotech.com
dig +short A sip-meta.betazeninfotech.com
dig +short AAAA sip.betazeninfotech.com
dig +short NS betazeninfotech.com
```

Admin DNS wizard must compare returned addresses against configured public IP, flag unexpected proxy IPs, missing records and stale AAAA, show exact copyable records, test authoritative and recursive answers, and prevent activation until required checks pass. DNS propagation may take time. Do not claim DNS was changed without provider confirmation.

## 7. SSL/TLS activation and frontend domain wizard

Owner UI: Settings > Domains & SSL. Fields: hostname, service role, public IP, DNS provider, record status, certificate issuer, expiry, renewal status, last error. Actions: add/edit hostname, verify DNS, issue certificate, renew, test TLS, view sanitized logs. Nginx vhosts for HTTPS/WSS; SIP TLS certificate configured separately in Asterisk/Kamailio; coturn TLS separately. Certificate SAN must match endpoint hostname. Use ACME/Let's Encrypt with DNS-01 for private admin and optionally all domains; HTTP-01 requires reachable port 80 and correct challenge routing. Use restricted DNS token or manual challenge. Renew automatically, deploy cert with restricted key permissions, validate configuration then reload affected services safely. Never expose private keys via API. Avoid disrupting active calls; test reload behavior and schedule disruptive changes. HTTPS uses modern TLS; SIP TLS and SRTP per provider profile; WebRTC uses DTLS-SRTP.

```bash
openssl s_client -connect sip-api.betazeninfotech.com:443 -servername sip-api.betazeninfotech.com </dev/null
openssl s_client -connect sip-meta.betazeninfotech.com:5061 -servername sip-meta.betazeninfotech.com </dev/null
```

## 8. cPanel-style online installation — mandatory deliverable

Build a versioned, signed, idempotent online installer for a clean Ubuntu VPS. This is an independent installer inspired by cPanel, not a cPanel plugin; do not install on an existing cPanel production server without explicit compatibility assessment. Proposed release URL `https://install.betazeninfotech.com/sip/install.sh` is a placeholder until owner publishes the real signed artifact. It may be hosted on existing company release hosting; no extra SIP server required. Do not present the example as a currently working URL.

Target operator experience: one SSH command downloads a release bootstrap and runs it after verification. Prefer verified download over blind `curl | bash`. Example release workflow (replace URL/version and provision trusted signing key through an independent trusted channel):

```bash
curl --fail --show-error --location --proto '=https' https://install.betazeninfotech.com/sip/install.sh -o /tmp/betazen-install.sh && curl --fail --show-error --location --proto '=https' https://install.betazeninfotech.com/sip/install.sh.sig -o /tmp/betazen-install.sh.sig && gpgv --keyring /etc/betazen/release-signing.gpg /tmp/betazen-install.sh.sig /tmp/betazen-install.sh && sudo bash /tmp/betazen-install.sh
```

Installer must support `--version`, `--check`, `--resume`, `--dry-run`, `--upgrade`, `--rollback` and noninteractive configuration with protected input files. Release key fingerprint must be pinned independently; never trust a key downloaded alongside unverified code. No credentials in command arguments, shell history or logs.

Installation stages:
1. Check OS, architecture, root/sudo, disk, RAM, CPU, time sync, network, public IP, existing services/ports, provider console access; refuse destructive conflicts.
2. Obtain deployment lock; create timestamped backup of touched configs; record install journal and release version.
3. Install pinned packages, build verified Asterisk release if needed, verify modules, create service users and directories.
4. Install PostgreSQL/Redis, generate unique secrets, apply migrations, configure loopback bindings and least-privilege DB roles.
5. Deploy signed application bundle, build frontend or use verified build artifact, install backend/AI adapter dependencies, systemd units and health checks.
6. Configure Asterisk, ARI, SIP transports, RTP, local runtime, coturn and optional gateway profile. No real trunk activated without credentials.
7. Configure WireGuard and firewall in staged manner; preserve SSH access until owner confirms VPN and provider console recovery. Avoid flushing existing rules blindly.
8. Bootstrap single owner using one-time local-console token, expiring enrollment, password, SMTP OTP and independent MFA. Never ship default password.
9. Launch private setup wizard for DNS, TLS, SMTP, VPN, provider settings, AI keys, app credentials and recording policy. Admin accessible via VPN or SSH tunnel during bootstrap.
10. Run health checks, synthetic call tests, migration checks, TLS/DNS checks; print actual status, setup URL and next actions. Redact secrets.

Implement uninstall with explicit confirmation and preserve data by default. Updates must verify signatures, backup, run migration compatibility checks, drain active calls for disruptive updates, validate and rollback where safe. Database rollback requires compatible migration or documented restore; never promise arbitrary downgrade. Provide installation log `/var/log/betazen-sip/install.log` with secret redaction and root-only permissions.

## 9. Repository and filesystem structure

```text
betazen-sip-controller/
  apps/admin-web/                 # React frontend
  apps/api/                       # NestJS modules and OpenAPI
  apps/call-runtime/              # ARI state machine
  apps/ai-media/                  # Python streaming adapter
  apps/system-agent/              # restricted local privileged operations
  packages/contracts/             # schemas, SDK, events
  packages/provider-adapters/     # Jio Airtel Vi BSNL Meta generic SIP
  telephony/asterisk/templates/
  telephony/kamailio/              # optional
  telephony/rtpengine/             # optional
  telephony/coturn/
  provisioning/bootstrap/
  provisioning/ansible/
  provisioning/systemd/
  provisioning/nginx/
  provisioning/firewall/
  database/migrations/
  tests/unit/
  tests/integration/
  tests/e2e/
  tests/load/
  docs/
  install.sh
  README.md
```

Runtime: `/opt/betazen-sip/releases/<version>`, `/opt/betazen-sip/current`, `/etc/betazen-sip` (protected configs), `/var/lib/betazen-sip` (persistent state), `/var/lib/betazen-sip/recordings`, `/var/log/betazen-sip`, `/run/betazen-sip` (sockets). Use appropriate OS ownership and permissions. Never store secrets in Git or frontend bundles.

## 10. Owner admin frontend — complete navigation

Every page must implement real API-backed loading, empty/error states, pagination, filters, validation, permission checks, audit history and confirmation for destructive actions. No fake metrics.

| Menu | Required functionality |
|---|---|
| Dashboard | CPU/RAM/disk/network, active calls, trunks, channels, AI usage, alerts |
| Setup wizard | Installation status, DNS, TLS, SMTP, VPN, first trunk, test call |
| Server | OS, interfaces, uptime, disk, processes, service status, safe restart/reboot |
| SSH/root | Owner key fingerprints, rotation, access logs, secure console instructions |
| Software | Installed versions, signed updates, deployment logs, rollback |
| Domains & SSL | DNS-only records, verification, ACME, renewal and service reload |
| Network & VPN | WireGuard peers, routes, allowed IPs, operator network profiles |
| Firewall | Rule preview, staged apply, timed rollback, blocked IPs |
| Operators | Jio/Airtel/Vi/BSNL/Meta/generic profiles |
| SIP trunks | Peer, transport, auth, codecs, RTP, health, inbound/outbound rules |
| DID inventory | Import, assign, release, ownership, caller ID restrictions |
| Channels | Pools, concurrent limits, CPS, reservations, usage |
| SIP endpoints | Extensions, credentials, registration status, rotate/revoke |
| Routing | DID mapping, time rules, fallback, permitted destinations |
| Live calls | Source/destination/DID/operator/legs/status/duration, authorized controls |
| Conferences | Create, merge, add/remove, mute, participant records |
| Recordings | Search, playback, tracks, retention, consent, authorized export |
| CDR/CEL | Per-session and per-leg history, causes, cost, reconciliation |
| IVR | Versioned flow import/editor, prompts, language, runtime tests |
| AI providers | API key references, models, voice, quotas, fallback, test |
| AI agents | Versioned prompts, knowledge/tools, language, handover |
| Translation | Directional streams, language pairs, latency, fallback |
| Applications | Bizenly/WAapi/other app clients, scopes, quotas, mappings |
| Meta Calling | WABA/phone mapping, provider SIP settings, test/activation status |
| WebRTC | Endpoint config, ICE/TURN, device sessions, media tests |
| Webhooks | URLs, signing keys, events, deliveries, retries, dead letters |
| Push notifications | FCM/APNs integration status or app-owned push routing |
| API explorer | OpenAPI docs, scoped test credentials, redacted request logs |
| Billing | Telecom/AI usage, rate cards, limits, ledger, reconciliation |
| Email & OTP | SMTP config, test email, OTP policy, security alerts |
| Security | MFA, sessions, IP rules, fraud limits, secrets rotation |
| Backup | Encrypted backup, restore test, retention, export status |
| Audit & logs | Owner actions, security events, SIP traces with redaction |

## 11. Operator connectivity and MikroTik

Jio/Airtel/Vi/BSNL ONT Ethernet ports connect to separate CRS326 access VLANs (example 101/102/103/104). Tagged uplink to CCR2004; separate routing tables/VRFs for overlapping operator subnets. Internet WAN and management network separate. WireGuard site-to-site tunnel from CCR2004 to VPS; illustrative tunnel 10.77.0.1/30 VPS and 10.77.0.2/30 router. Route only approved operator networks through tunnel. Avoid bridging operator networks together. If overlapping destinations exist, use isolated routing namespaces/VRFs and operator-approved address mapping; ordinary routes alone cannot disambiguate identical prefixes. Operator may require local CPE/SBC or prohibit remote extension; obtain written approval before VPN carriage. Do not invent operator IPs, VLAN requirements, authentication or NAT rules. Record actual handoff parameters per operator: local IP/mask, gateway, peer IP/port, RTP ranges, auth, caller ID, DID format, codecs, DTMF, concurrent channels, CPS, registration, failover, permitted topology. Test signaling and bidirectional media for each trunk independently.

## 12. SIP configuration and media runtime

Generate versioned templates for `pjsip.conf`, `extensions.conf`, `rtp.conf`, `ari.conf`, `http.conf`, `manager.conf`, `cdr.conf`, `cel.conf`, `confbridge.conf`, `queues.conf`, `features.conf`, `logger.conf`, `modules.conf`, `musiconhold.conf`, `voicemail.conf`. Validate before apply; atomic file replacement, backup, safe reload and health check. Do not allow arbitrary shell or unrestricted config injection from API clients.

Illustrative IP-auth trunk (documentation IP only):

```ini
[jio-aor]
type=aor
contact=sip:192.0.2.10:5060
qualify_frequency=30
[jio-endpoint]
type=endpoint
transport=transport-udp
context=from-jio
disallow=all
allow=alaw
allow=ulaw
aors=jio-aor
direct_media=no
dtmf_mode=rfc4733
[jio-identify]
type=identify
endpoint=jio-endpoint
match=192.0.2.10
```

Transport section, interface binding, outbound identity, registration/auth and dialplan must be generated from verified provider profile. Example incoming context routes only authorized DID patterns to `Stasis(voice-runtime)`; unknown destinations rejected. Support E.164 normalization and preserve raw signaling identifiers. Asterisk ARI owns call channels/bridges; AMI only for necessary management/events. CEL plus runtime events reconstruct legs; CDR alone is insufficient for transfers/conferences. Reconcile runtime after restart and release stale reservations. Existing calls cannot be guaranteed across host/Asterisk restart.

## 13. Call lifecycle and complete control

State machine: created → routing → ringing/early-media → answered → active/held/transferring/conference → completed/failed/canceled. Use unique session ID, leg IDs, SIP Call-ID, linked ID, bridge ID and conference ID. Track original and presented caller ID, source/destination, DID, operator, trunk, tenant, application, workstation, direction, mode, timestamps, talk/billable duration, SIP response/hangup cause, quality, recording, transcript, cost. Each external PSTN leg consumes applicable operator capacity. DID concurrency depends on operator contract, not number count.

Implement originate, answer, reject, cancel, hangup, hold/resume, mute/unmute, DTMF, play audio/TTS, blind/attended transfer, park/retrieve, queue, ring group, merge/split, conference participant controls, recording start/pause/stop, authorized listen/whisper/barge, AI handover, translation enable/disable. Recording/listening require appropriate consent and access policy. Cross-network bridging only when permitted. Merge requires compatible sessions, same authorized tenant and atomic bridge updates. Never allow arbitrary caller ID spoofing.

## 14. Recording, transcription and storage

Use Asterisk MixMonitor/ARI and directional capture as appropriate. Store mixed, separate caller/agent original tracks and optional translated tracks. Conference participant tracks require explicit media design. Encrypt at rest; authenticated playback via short-lived scoped URLs; no public directory. Track checksum, codec, duration, size, consent, retention, access audit. Pause sensitive segments; redact transcripts and logs; do not record payment secrets. Async transcription and summaries with retries; mark AI output as generated. Disk watermarks, retention, archive and admission controls must prevent disk exhaustion. Example: 100 concurrent calls × 40% utilization × 10 hours/day × 30 days × two 32 kbps tracks ≈ 345.6 GB decimal, excluding OS/backups. 500 GB is not enough for arbitrary retention or 1,000 channels. Optional external object storage is storage only, not another SIP node.

## 15. IVR, AI and voice translation

IVR versioned graph: answer, greeting, language selection/detection, audio/TTS, DTMF, speech input, condition, business hours, API tool, queue, transfer, AI agent, translation, conference, voicemail, callback, authorized WhatsApp/SMS, end. Validate graph, timeout, retries, loop limits and fallback. Pre-generate static multilingual prompts. Pin published version per call.

AI media path: Asterisk ARI External Media or supported media WebSocket → local Python adapter → streaming STT → LLM/tool execution → streaming TTS → audio injection. Optional realtime speech-to-speech provider adapter. Support provider profiles for OpenAI, Gemini, Azure, Google, Deepgram, ElevenLabs and other verified services; capabilities and credentials vary. No hard-coded provider assumptions. Handle codec conversion, resampling, jitter, VAD, barge-in, cancellation, backpressure, latency, provider failure and human fallback. Business tools use scoped Bizenly/WAapi APIs, schema validation, confirmation for consequential actions, timeouts and audit. Treat caller speech and retrieved content as untrusted input; no unrestricted shell or database access.

Human-to-human translation: capture each participant's inbound audio separately; STT → translate → TTS → inject only into opposite participant's channel. Use directional snoop/external media channels and separate bridges; do not feed synthesized output back into recognition. Original audio bypass must be controlled. Support agent fixed Bengali and customer auto-detected supported language, language switching, confidence fallback, glossary, bilingual transcripts, original/translated tracks. Handle overlap and echo. Translation has latency and accuracy limitations; do not promise all languages or zero delay. Multilingual AI responds in detected supported language; multilingual IVR uses localized prompts and explicit fallback. AI provider credentials stored encrypted; quotas, spend limits and usage tracking per application/tenant.

## 16. Application and tenant integration

Bizenly, WAapi and standalone calling apps register as independent service clients. Owner assigns allowed voice accounts, DIDs, scopes, channel quotas, allowed destinations and webhook URLs. Use OAuth2 client credentials or equivalent short-lived scoped tokens; rotate secrets and revoke immediately. Tenant identity derived from authenticated mapping, not trusted request body. Bizenly mapping includes applicationId, agencyId where relevant, workstationId, voiceAccountId and authorized business context. Never resolve ownership from workstation ID alone without application/tenant verification. Existing Bizenly CMS/storefront hostname isolation remains unchanged. WAapi maps account/WABA/phone number ID. External app never gets trunk credentials or root access; only its dedicated endpoint credential when needed. Mobile receives short-lived scoped session or dedicated endpoint credentials, not service client secret.

## 17. Official Meta WhatsApp Calling

Separate official WhatsApp Business Calling from QR-linked whatsapp-web.js messaging; QR sessions do not provide official SIP calling. Verify current Meta documentation, eligibility, country/account restrictions, inbound/outbound permission, SIP transport, auth, codec and SRTP requirements before implementation. Build adapter with capability discovery and states pending/verified/configured/tested/active/error. WAapi or Bizenly backend requests dedicated SIP configuration through scoped API; returns hostname, transport, endpoint identifier and secret reference. Actual provider configuration uses supported Meta API or manual setup; never assume arbitrary username/password fields or that every account supports SIP. Store WABA ID, phone number ID, authorized business number, provider settings, permission status and route mapping. Outbound WhatsApp call permission and PSTN interconnection restrictions must be enforced. Meta calls and PSTN pools tracked separately. Use official Meta docs: https://developers.facebook.com/docs/whatsapp/ (verify current Calling documentation during implementation).

## 18. Incoming call, webhook and mobile ringing

```mermaid
sequenceDiagram
 participant C as Customer
 participant S as SIP runtime
 participant B as Bizenly or WAapi backend
 participant P as FCM or APNs
 participant M as Mobile app
 C->>S: Incoming SIP call
 S->>S: Validate DID and reserve capacity
 S->>B: Signed call.incoming webhook
 B-->>S: HTTP 2xx acknowledgement
 B->>P: Push to eligible agent devices
 P->>M: Incoming call notification
 M->>B: Accept call
 B->>S: Scoped answer request
 S->>S: Atomically claim call
 S-->>B: Short-lived media session
 B-->>M: Session details
 M->>S: WebRTC signaling and media
 S-->>C: Answer and bridge audio
 S-->>B: Call status and final CDR events
```

Webhook is notification, not a second customer call. Maintain original session; create agent leg only after authorized claim. First eligible agent wins; cancel other devices; handle caller hangup, expired invite, duplicate push, late accept, failed ICE and timeout. Use fallback IVR/AI/voicemail or reject according to policy. Application backend owns its employee routing and push credentials by default. Flutter Android FCM + Telecom/CallStyle subject to permissions and platform policies; iOS APNs PushKit + CallKit for genuine VoIP calls, comply with platform requirements. WebRTC via SIP.js/browser or compatible Flutter SIP/WebRTC client; WSS signaling, ICE/STUN/TURN, DTLS-SRTP. Push is not audio transport and cannot guarantee delivery on force-stopped/offline devices. Do not place secrets in push payloads. Device registration, token rotation, logout revocation and call cancellation events required.

Outgoing human call: app → backend → create call API → reserve capacity → establish agent leg → originate authorized DID to customer → bridge → events/CDR. AI/IVR call uses runtime instead of agent leg. Support idempotency key and asynchronous status.

## 19. REST API contract

Version `/v1`; OpenAPI 3.1 generated from actual implementation. JSON schema validation, request IDs, pagination, consistent error envelope, rate limits, idempotency for mutations, tenant scope and audit. Admin API separate private host and authentication. Public API never exposes infrastructure methods.

| Method | Path | Purpose |
|---|---|---|
| POST | /v1/auth/token | Service token |
| POST/GET | /v1/voice-accounts | Scoped account provisioning/list |
| POST/GET | /v1/sip/endpoints | Dedicated endpoint management |
| POST | /v1/sip/endpoints/:id/rotate | Rotate credential |
| POST | /v1/integrations/meta/provision | Provider-specific provisioning |
| GET | /v1/dids | Assigned numbers |
| GET | /v1/channels/usage | Capacity |
| POST | /v1/calls | Originate |
| GET | /v1/calls/active | Active sessions |
| GET | /v1/calls/:id | Details |
| POST | /v1/calls/:id/answer | Atomic claim/answer |
| POST | /v1/calls/:id/reject | Reject |
| POST | /v1/calls/:id/{hold,resume,mute,unmute,transfer,merge,hangup,dtmf,play} | Call control |
| POST | /v1/calls/:id/recordings/{start,pause,stop} | Recording control |
| POST | /v1/calls/:id/ai/{start,stop} | AI mode |
| POST | /v1/calls/:id/translation/{start,stop} | Translation mode |
| POST/GET | /v1/conferences | Conference |
| POST/DELETE | /v1/conferences/:id/participants | Participant management |
| POST/GET | /v1/ivr/flows | Versioned workflows |
| POST/GET | /v1/ai/agents | Versioned agents |
| GET | /v1/recordings | Authorized recordings |
| GET | /v1/cdr | Call history |
| GET | /v1/usage | Usage |
| POST/GET | /v1/webhooks | Webhook configuration |
| POST | /v1/devices/register | Device registration |
| POST | /v1/webrtc/session | Short-lived media session |

Braced paths denote separate endpoints, not literal URLs. Define precise request/response schemas and scope per endpoint. Example call request:

```json
{"voiceAccountId":"voice_001","fromDidId":"did_001","destination":"+91XXXXXXXXXX","mode":"ai_agent","aiAgentId":"agent_001","language":"auto","recordingPolicyId":"policy_001","metadata":{"leadId":"lead_001"}}
```

Return 202 with callId/status for asynchronous origination; 409 for state conflict, 429 for quota/rate limit, 403 for unauthorized resources. Never return success before actual operation accepted.

## 20. Webhook and realtime event contract

Events: call.incoming, call.created, call.ringing, call.answered, call.held, call.resumed, call.transferred, call.merged, call.missed, call.completed, call.failed, conference.participant.joined/left, recording.started/completed, transcript.ready, summary.ready, ai.started/completed, translation.started/completed, trunk.status.changed, channel.limit.reached.

Envelope: eventId, event, timestamp, schemaVersion, sequence, applicationId, tenantId, data. Sign exact raw body with HMAC-SHA256 over timestamp + delimiter + body; document canonical encoding, constant-time verification, replay window and key rotation. Transactional outbox in PostgreSQL; Redis/BullMQ delivery workers, exponential backoff, dead-letter queue, manual replay, idempotent consumer. Webhook URLs HTTPS only; prevent SSRF by validating DNS and destination IP on each delivery, blocking private/link-local/metadata endpoints unless explicitly approved via separate controlled policy, disallow unsafe redirects. WebSocket events authenticated and scoped; reconnect with cursor/resync. Never send unrelated tenant events.

## 21. Data model and billing

PostgreSQL tables: owner_account, admin_sessions, otp_challenges, audit_logs, secrets_metadata, server_settings, domains, certificates_metadata, deployment_jobs, config_versions, operators, trunks, did_numbers, did_assignments, channel_pools, channel_reservations, sip_endpoints, applications, api_clients, api_scopes, tenants, voice_accounts, tenant_mappings, meta_accounts, call_sessions, call_legs, call_events, bridges, conferences, conference_participants, recordings, recording_tracks, consent_records, ivr_flows, ivr_versions, ai_providers, ai_agents, ai_sessions, translation_sessions, transcripts, transcript_segments, summaries, rate_cards, usage_records, usage_ledger, webhook_endpoints, event_outbox, webhook_deliveries, devices, backup_jobs. Use foreign keys, unique constraints, tenant-scoped indexes and migrations. Store timestamps UTC; display local timezone. Redis is ephemeral state/cache, not sole billing source. Atomic reservations with durable reconciliation; idempotent ledger per leg/provider usage; decimal monetary values, currency, rate version, rounding rules. Separate operator rental/minutes, AI tokens/audio, translation and storage. No fabricated provider rates.

## 22. Security — mandatory acceptance gate

Single owner account; no public signup. Argon2id password hash, mandatory email OTP every new admin login plus independent TOTP or WebAuthn security key. OTP cryptographic random, keyed hash, single use, 3-minute expiry, five attempts, resend cooldown 60 seconds, rate limits. Email alone is not sufficient MFA. Owner recovery via offline recovery codes and provider console; no insecure email-only reset. Admin VPN-only, secure HttpOnly SameSite cookies, CSRF protection, CSP, session rotation, 15-minute idle/8-hour maximum proposed, revocation and alerts. Critical actions require recent MFA. SMTP TLS and encrypted credentials; test email without logging secrets.

Owner retains root/sudo through SSH key and provider console; disable password SSH and direct root SSH after verified alternate access. No arbitrary browser root shell by default. Local privileged agent exposes allowlisted typed actions via Unix socket, validates parameters, uses minimal sudo/systemd privileges, logs every action. Do not run Node/Python as root. Restrict config editor paths, prevent command injection, symlink traversal and unsafe reloads. Encrypt secrets with protected master key, rotate and back up securely; no plaintext secrets in logs/UI. Use per-app scopes, tenant checks, short token TTL, SIP ACL, TLS/SRTP where supported, strong endpoint secrets, destination allowlists, CPS/concurrency/spend limits, fraud alerts and emergency outbound kill switch. Patch dependencies and OS, run vulnerability scans. No system is hack-proof.

### Firewall baseline (adjust to verified provider requirements)

| Port | Exposure |
|---|---|
| TCP 22 | Owner VPN / temporary approved bootstrap IP |
| TCP 80 | ACME HTTP-01 only if used; otherwise optional redirect |
| TCP 443 | API/WSS public; admin vhost VPN restricted |
| UDP/TCP 5060 | Approved SIP peers/VPN only if required |
| TCP 5061 | Approved TLS SIP peers |
| UDP 10000–20000 | Example RTP range; restrict peers where feasible, WebRTC ICE policy |
| UDP 51820 | WireGuard |
| UDP/TCP 3478, TCP 5349 | Authenticated TURN/STUN as required |
| UDP TURN relay range | Explicit bounded range, e.g. 49152–49999; size by tests |
| 5432,6379,8088,5038 | Never public |

Default deny inbound; permit established traffic; rate limit where compatible. Do not indiscriminately block dynamic WebRTC media peers; use authenticated ICE/TURN and explicit tested rules. Prevent open TURN relay. Separate public API and private admin access even on same IP. Validate IPv6 firewall if enabled.

## 23. Operational monitoring and recovery

Metrics: host CPU/RAM/disk/network, Asterisk channels/bridges/CPS, SIP response codes, trunk OPTIONS, RTP jitter/loss/RTT where available, call setup latency, recording failures, AI latency/error/cost, queue depth, webhook delivery, TLS expiry, backup age, OTP abuse. Alerts via configured email; no sensitive audio in alerts. Health endpoints liveness/readiness with minimal public information. Encrypted off-site DB/config/recording backups according to retention; restore drills, documented RPO/RTO based on measured recovery. No backup stored solely on same VPS. Log rotation and retention; restricted SIP traces. Single host failure interrupts all services; do not claim HA.

## 24. Compliance and provider approval

Before production, verify Indian DoT/TRAI requirements, operator contract, commercial resale/VNO applicability, outbound telemarketing rules, consent, caller ID, recording/privacy, data retention and cross-border AI processing. Do not assume a SIP trunk permits resale, VPN extension, cross-operator/WhatsApp bridging or automated campaigns. Only monitor calls traversing authorized infrastructure, not unrelated SIM calls. Provide recording/AI disclosure where required, opt-out, access/deletion controls and retention policy. Obtain legal/provider review; this document is technical design, not regulatory approval.

## 25. Implementation phases and acceptance tests

1. Repository audit, architecture decisions, clean VPS installer, owner bootstrap, DNS/TLS/SMTP/VPN wizard. Test clean install twice, interrupted resume, signed upgrade, rollback and no public private ports.
2. Asterisk core, one authorized test trunk, DID/channel/routing, inbound/outbound audio, CDR/CEL. Test busy, no-answer, invalid DID, quota, concurrent calls and hangup cleanup.
3. Live call controls, conference, recordings, storage and audit. Test transfer/merge, per-leg billing, consent pause, recording integrity and disk thresholds.
4. Scoped API, app mapping, webhooks, WebRTC, mobile push. Test duplicate events, replay, SSRF, tenant isolation, first-answer race, background/foreground calls, ICE/TURN and cancellation.
5. IVR, AI agent, multilingual prompts, translation. Test DTMF, workflow versioning, provider failure, barge-in, directional audio isolation, language fallback, latency and spend limits.
6. Meta official adapter and Bizenly/WAapi integration SDK. Test actual eligible account, permissions, inbound/outbound supported modes and provider restrictions; pending until credentials supplied.
7. Security hardening, backups, load testing, operational documentation. Test MFA bypass resistance, secret redaction, unauthorized admin/API access, SIP fraud, restore and resource limits.

Definition of done: actual code, migrations, signed installer/release procedure, working admin pages, OpenAPI, SDK examples, automated tests, deployment runbook, troubleshooting guide, provider onboarding forms, security checklist and measured capacity report. Each feature must have implementation status and evidence; no placeholder success. Deliver sample `.env.example` without secrets. Provide commands to run locally, build, deploy, update, backup and restore.

## 26. Required owner inputs before live deployment

Actual VPS IP/provider console, owner SSH public key, confirmed domain names and DNS provider access, SMTP sender/credentials, owner email and MFA enrollment, operator handoff sheets and permission, Meta eligible account configuration, AI provider keys/models, Bizenly/WAapi API/webhook contracts, mobile app push credentials, recording consent/retention policy, approved initial capacity and budget. Collect secrets through secure deployment channels, not chat or source code. Until supplied, implement adapters and local test fixtures with explicit pending status.

## 27. Future extension (not current scope)

Keep `nodeId=primary-node`, provider adapters, versioned contracts and service boundaries so future multi-node deployment is possible. Current release must run fully on one VPS; do not provision additional SIP nodes or require cluster dependencies. Future HA, separate media/AI nodes and regional routing require separate design and approval.

## 28. Final instruction to Claude

Use this specification as the source of truth for the current single-server release. Begin with repository inspection and a concrete implementation plan, then implement phase by phase with tests. Resolve provider-specific unknowns from current official documentation and actual owner-supplied parameters. Do not silently change the deployment model, security boundary or tenant ownership rules. Report completed, tested, pending and blocked features separately. The final deliverable must be deployable through the verified online installer and manageable through the private owner admin panel, with Bizenly, WAapi and other authorized applications connected only through documented API, SIP, webhook and WebRTC interfaces.


## 29. Frontend-first operating contract (mandatory)

After the initial SSH bootstrap, the owner must be able to operate the entire supported system from the private browser-based admin panel. Do not require routine SSH, manual editing of configuration files, manual calculation of private IP addresses, manual certificate renewal, or reading external documentation to complete a supported workflow. Provide a guided wizard, embedded instructions, validation, generated artifacts, execution status, test results and recovery for every operation. External actions that cannot be performed by the VPS (physical cabling, registrar delegation, provider provisioning, router login, mobile OS permissions) must be explicitly identified and guided; never pretend they were automated. Owner retains independent SSH root access and provider console recovery. The web application must not run as root or expose a general-purpose root shell. Provide constrained operations through the local privileged agent; advanced unsupported commands are shown for manual SSH execution, with risks and expected results. No third-party admin accounts.

### Required frontend navigation additions

| Page | Mandatory capability |
|---|---|
| Setup Center | First-run checklist, prerequisites, dependencies, resume, readiness gates |
| Server Discovery | Detect interfaces, addresses, routes, OS, resources, ports, public IP candidate |
| Network Planner | CIDR allocation, conflict detection, routing preview, topology diagram |
| Hardware Connection Center | Device inventory, port mapping, wiring diagrams, operator handoff wizard |
| MikroTik Manager | RouterOS compatibility, configuration generation, import guidance, optional secure API |
| VPN Manager | Peer creation, downloadable configs, QR where appropriate, handshake and routing tests |
| DNS Center | DNS-only records, provider API, PowerDNS option, manual registrar steps, verification |
| SSL Center | Issue, renew, inspect, deploy, expiry alerts, TLS/SIP tests |
| Configuration Center | Validated editor, diff, version history, download, apply, rollback |
| Command Center | Approved jobs, live redacted output, copyable manual commands, audit |
| Downloads Center | Generated files, checksums, version, target device, expiration and instructions |
| Integration Center | Application, Meta, AI, SMTP, push, webhook and SDK onboarding |
| Help & Runbooks | Searchable contextual A–Z documentation, offline export, troubleshooting |
| Diagnostics Center | Network, SIP, media, API, DNS, certificate, storage and security tests |
| Recovery Center | Backup, restore, safe network rollback, owner recovery guidance |

All pages must have real backend functionality, empty/error/loading states, mobile-responsive layout, owner-only authorization, accessible forms, and contextual help. Never show mock metrics in production. Display status as not configured, awaiting external action, validating, ready, degraded, failed or rolled back, with last verified time and evidence.

## 30. Zero-to-ready setup wizard

Implement a persistent state machine with resumable steps, prerequisites and explicit completion evidence. First-run access must be through an SSH tunnel or temporary restricted management path, not an unauthenticated public setup page. The bootstrap creates a short-lived single-use enrollment token; owner sets password, enrolls MFA and verifies SMTP before public application endpoints are enabled. Show recovery instructions before restricting SSH.

| Step | UI action | Automatic action | Owner/external action |
|---|---|---|---|
| 1 | Server readiness | Detect OS, CPU, RAM, disk, interfaces, time sync | Buy VPS and obtain console/SSH |
| 2 | Owner enrollment | Create single owner, verify factors, revoke bootstrap token | Enroll email OTP and security key/TOTP |
| 3 | Public network | Discover candidate IP, check NAT and port reachability | Confirm provider static IP and security group |
| 4 | Domain planner | Generate records and verify authoritative answers | Authorize DNS API or add records at provider |
| 5 | TLS | ACME issuance, certificate deployment and renewal test | DNS challenge/delegation if needed |
| 6 | Management VPN | Allocate subnet, generate owner peer | Import client config and test access |
| 7 | Hardware | Generate cable map and RouterOS plan | Connect ONTs, switch, router, internet |
| 8 | Operator VPN | Generate peer and routes, check handshake | Import approved config on CCR2004 |
| 9 | SIP runtime | Install/validate services, allocate ports | Confirm operator handoff data |
| 10 | Trunk & DID | Generate PJSIP config, verify reachability | Operator activation and test numbers |
| 11 | Applications | Generate scoped API credentials, webhook tests | Configure Bizenly/WAapi backend |
| 12 | AI & Meta | Validate credentials and supported features | Obtain provider approval and keys |
| 13 | Mobile | Register devices, test push and WebRTC | Install app, grant OS permissions |
| 14 | Production gate | Run diagnostics, backup and security checks | Approve measured capacity and compliance |

The wizard must allow independent modules to remain pending. A working SIP core must not be blocked by optional AI or Meta credentials. Show a printable/exportable readiness report with no secrets.

## 31. Automatic IP discovery and network planner

Collect `ip -j address`, `ip -j route`, `ip -j rule`, interface state, resolver settings, WireGuard state and listening sockets through typed local agent operations. Distinguish actual interface addresses, provider-assigned public IP, NAT egress IP, advertised SIP/media IP, management VPN IP and operator private IP. A public IP discovery service is only a candidate; confirm inbound reachability and provider mapping. Never automatically overwrite the primary default route, SSH interface, cloud-init or provider network configuration.

Suggested initial address plan (examples only; wizard must check conflicts and allow changes):

| Purpose | Example |
|---|---|
| Owner management VPN | 10.240.10.0/24; VPS .1; owner peer .2 |
| Office SIP VPN | 10.240.20.0/30; VPS .1; CCR2004 .2 |
| Local services | 127.0.0.1 or Unix sockets |
| Operator networks | Exact carrier-supplied CIDRs; never guessed |
| Public endpoint | Confirmed VPS static IPv4 |

Check overlap with VPS private networks, office LAN, operator subnets, Docker networks and existing VPNs. Use deterministic address allocation with database uniqueness constraints and transactional reservations. Show calculated network, mask, usable range, gateway, peer routes, allowed IPs, NAT and firewall policy. Reject invalid or overlapping ranges unless an explicit supported VRF/network namespace plan is selected. For overlapping carrier networks, block activation until isolation is proven; do not silently route to the wrong operator. No full-tunnel default route unless explicitly required and approved. Preview and apply with timed rollback; verify owner connectivity through the new route before commit.

## 32. Hardware Connection Center: physical installation A–Z

Build an interactive topology editor and a guided connection checklist. Initial template: Jio/Airtel/Vi/BSNL ONT or carrier CPE Ethernet handoff -> MikroTik CRS326 managed switch -> MikroTik CCR2004 router -> separate internet uplink -> encrypted VPN -> single VPS. Carrier handoffs may be private SIP Ethernet, tagged VLAN, managed CPE or another approved model. Do not assume the ONT provides general internet. Verify exact CRS326/CCR2004 model, RouterOS version, port labels, supported transceivers, speed and carrier handoff before generating scripts. Support direct ONT-to-router connection if approved; switch is not itself a SIP engine.

```mermaid
flowchart LR
 J[Jio ONT] -->|Access port / carrier VLAN| S[CRS326]
 A[Airtel ONT] --> S
 V[Vi ONT] --> S
 B[BSNL ONT] --> S
 S -->|802.1Q trunk| R[CCR2004]
 R -->|Internet uplink| I[Internet]
 I -->|WireGuard| P[Single SIP VPS]
 R -->|Separate management LAN| O[Owner workstation]
```

Example logical port plan: CRS326 ether1 Jio VLAN101, ether2 Airtel VLAN102, ether3 Vi VLAN103, ether4 BSNL VLAN104, supported uplink port to CCR2004 tagged VLANs 101–104, separate management VLAN. These are examples, not a fixed physical wiring instruction; the UI must map actual discovered or manually confirmed interfaces. For tagged carrier handoff, preserve required tagging instead of blindly assigning an access VLAN. Do not bridge operator networks together or expose management on carrier ports. Show cable type, both port names, speed/duplex, VLAN tagging, link status if available, and expected LED/link indicators. Provide a printable port-label sheet and wiring diagram.

Per operator, collect handoff type, VLAN ID, IP/mask, gateway, SIP proxy/registrar, authentication type, signaling and media CIDRs, DNS, codecs, DTMF, DID range, CLI rules, channels, CPS, NAT policy, VPN permission and contact/reference. Validate fields and show which must be supplied by the carrier. Never invent values. Explain power-on, cable connection, router login, configuration backup, import, link test, route test, SIP test, audio test and rollback in that order. If carrier forbids VPN extension, stop activation and present approved alternative (direct carrier cloud SIP or carrier-approved local termination); do not silently add another server.

## 33. MikroTik configuration generator and device management

Support RouterOS v7 profiles initially; detect exact version or require owner confirmation. CRS326 may run SwOS or RouterOS; SwOS does not accept RouterOS scripts. Provide separate manual SwOS instructions or require RouterOS for automated profile. Device inventory stores model, serial if supplied, management IP, interface names, firmware, backup version and last verification. Do not assume VPS can reach a factory-default router behind NAT. First connection may require local WinBox/WebFig/SSH from owner workstation.

Generate separate versioned `.rsc` files for switch VLANs, router VLAN interfaces/routing, WireGuard peer, restricted firewall and rollback. Provide a dry-run/diff and per-device prerequisites. Avoid wholesale resets, broad firewall deletion, default route replacement or unreviewed changes to existing bridge/VLAN configuration. Preserve management access, use RouterOS Safe Mode where applicable, and require local console or recovery path before applying risky changes. Generate commands using validated typed fields, not arbitrary concatenation of user input. Never include private keys in ordinary switch/router scripts; prefer device-local key generation and exchange public keys. If secret-bearing import is unavoidable, require step-up authentication, encrypted delivery and immediate cleanup.

Frontend actions: download device-specific file; copy exact import command (e.g. `/import file-name=betazen-ccr2004.rsc`, only after upload and review); show WinBox Files upload and Terminal instructions; display expected output and error recovery. Include pre-import export/backup instructions, encrypted backup handling, and restoration limitations across devices/versions. Optional direct device management via RouterOS API-SSL/SSH only over management VPN with certificate/host-key verification and least-privilege dedicated credentials. Never expose router management ports to the internet. Remote apply must be explicit, audited and recoverable; manual import remains supported. Do not claim success from file generation alone; verify actual device state and traffic.

## 34. VPN wizard, file downloads and routing tests

Provide separate owner management VPN and office carrier transport VPN profiles. Generate server keys locally with restrictive permissions. Prefer peer-local private keys; import peer public key, allocate unique tunnel IP, configure allowed routes and endpoint. If generating a client configuration centrally, treat it as a secret, deliver once over authenticated TLS with step-up MFA, and remove temporary copies. Never put server private key in client config or logs.

Artifacts: owner WireGuard `.conf`, optional client QR (secret-bearing, no caching), CCR2004 `.rsc`, public-key exchange instructions, route manifest, firewall diff, rollback instructions and sanitized diagnostic report. Each artifact records target device, profile version, checksum, creation time, expiration and whether secret-bearing. Show how to install WireGuard on Windows/macOS/Linux/Android/iOS, import, activate, verify handshake and open private admin URL. Show how to create/import the MikroTik peer and check `/interface/wireguard/peers/print detail` without exposing private keys. For NATed office routers use persistent keepalive only when appropriate. Restrict allowed IPs to approved subnets; configure return routes and carrier-approved NAT only if required.

Diagnostics: handshake age, bytes transferred, tunnel IP reachability, route lookup, carrier signaling reachability, SIP OPTIONS if supported, bidirectional RTP test and packet loss. ICMP failure alone is not proof of SIP failure. Explain no-handshake, wrong public key, blocked UDP, NAT, overlapping subnet, wrong VLAN, missing return route and MTU issues. Provide revoke/rotate peer workflow and emergency access recovery. Do not expose management VPN credentials to application API clients.

## 35. DNS and SSL self-service implementation

The DNS Center must show actual authoritative DNS answers, expected VPS IP, record type, TTL, propagation state and whether a proxy is detected or provider API reports proxy enabled. All SIP/application service hostnames in this project use direct DNS-only records; no HTTP proxy/CDN on SIP, RTP or TURN. DNS-only is not synonymous with PowerDNS: use existing authoritative provider by default, optionally integrate PowerDNS for a delegated zone. Do not migrate the entire corporate zone or disturb MX/TXT/DKIM/DMARC records. If PowerDNS is hosted on this same VPS, explain single-host DNS failure and registrar/secondary nameserver requirements; do not mandate self-hosted authoritative DNS or pretend two names on one IP provide redundancy. No open recursive resolver. Use scoped provider tokens; do not expose them to browser.

Wizard must generate A records for sip-admin, sip-api, sip, sip-meta, rtc, turn, sip-events and sip-media under confirmed domain; optional installer hostname if owner approves. AAAA only with verified IPv6 connectivity. Optional SRV/NAPTR only when peer specifications require them. Verify authoritative and public resolver responses and warn on stale records. Private admin hostname may resolve to public IP while firewall/VPN blocks public access; alternatively use split DNS with documented certificate validation. Public DNS visibility is not authorization.

SSL Center: ACME DNS-01 preferred for private admin; HTTP-01 only for appropriate public endpoints with challenge access. Generate certificates for selected hostnames, verify chain/SAN/expiry, deploy to Nginx and SIP/TURN listeners as needed, use atomic replacement and safe reload. Renewal scheduler, expiry alerts, staging mode, failure logs and rollback. Never disable certificate validation to make SIP work. TLS protects signaling, SRTP protects supported media; carrier private RTP may be unencrypted if contract requires, with clear warning. Verify actual TLS handshake on each service, not just certificate file existence.

## 36. Online installer, bootstrap and updates: frontend handoff

Deliver a real signed release pipeline and installer served from an owner-controlled HTTPS release location. Provide a single copyable SSH command after release publication. Example command shape (placeholder, not a live URL): download installer and detached signature, verify using a pinned independently trusted release key, then run installer with sudo. Never instruct blind `curl | bash` or accept an unsigned artifact. Release manifest includes version, hashes, supported OS, dependencies, migrations and rollback notes. Installer must work on clean Ubuntu 24.04 LTS, preflight disk/ports/OS/network, reject conflicting cPanel or existing workloads unless a supported migration is approved, install pinned packages, build/pull verified frontend/backend artifacts, initialize DB and services, create owner enrollment, output safe management access instructions and resume after interruption. No default passwords or secrets in shell history.

After bootstrap, the browser Setup Center takes over. Provide local installer logs and redacted UI logs, progress, job IDs, retry, cancellation only at safe checkpoints, health checks and recovery. Update Center fetches signed manifest, verifies signature, shows changelog and impact, takes backup, drains or schedules active calls, applies migrations, validates health, and rolls back when supported. Database rollback must account for irreversible migrations; never promise rollback without a tested recovery path. Owner can export offline recovery bundle and reinstall instructions. Do not require a second VPS for release hosting; use existing trusted repository/release hosting or static hosting.

## 37. Configuration Center and privileged execution architecture

Frontend -> authenticated owner API -> durable job queue -> local restricted system agent -> validated operation -> result/event -> frontend. Define an allowlist of typed operations such as discover_network, plan_vpn, apply_vpn, render_pjsip, validate_config, reload_asterisk, issue_certificate, deploy_certificate, backup_database, rotate_secret, update_service and rollback_config. Use Unix socket with restricted permissions or authenticated loopback; agent validates job identity, operation, parameters, revision and authorization independently. No arbitrary shell command, arbitrary filesystem path, arbitrary URL fetch or unbounded sudo from browser. Use argument arrays, fixed executable paths, timeouts, output limits, file ownership and atomic writes. Protect against shell injection, path traversal, symlink attacks, SSRF, CSRF and privilege escalation. Owner's independent SSH remains the break-glass path.

Configuration editor shows structured fields, generated read-only raw preview, optional advanced validated editor for supported files, syntax checks, diff, dependencies, affected services, active call impact, approval and rollback. Store versioned desired configuration and observed runtime state separately. Never overwrite unmanaged files silently. Detect drift and offer reconcile/import. Apply changes transactionally where possible; restore prior version if validation/reload fails. Asterisk reload may affect calls depending on change; show impact and schedule maintenance. Every privileged action requires audit and critical changes require fresh MFA/email OTP as defined in security policy.

## 38. Downloads, terminal instructions and embedded help content

Implement actual in-product documentation, not merely a Markdown file in repository. Maintain versioned Markdown/MDX runbooks in `docs/runbooks/` and render them safely in the frontend with search, table of contents, diagrams, copy buttons and contextual links. Sanitize rendered content; do not execute embedded HTML/scripts. Generate dynamic instructions from validated current configuration, with masked secrets. Every wizard must contain: purpose, prerequisites, exact device/OS target, where to click, what to enter, file name, where to upload/import, command if required, expected result, validation button, common errors, rollback and support evidence export.

| Download | Format | Target |
|---|---|---|
| Physical connection plan | PDF/HTML/Markdown | Owner / installer |
| Switch and router configuration | RSC | Confirmed RouterOS device |
| VPN peer configuration | CONF | Authorized WireGuard client |
| DNS records | CSV / zone snippet | DNS provider |
| SIP endpoint configuration | JSON / sanitized text | Authorized application backend |
| API documentation | OpenAPI YAML/JSON | Bizenly / WAapi / calling app |
| SDK examples | ZIP or source snippets | Application developer |
| Webhook verification examples | JS/TS/Python | Application backend |
| Diagnostics report | JSON / HTML | Owner |
| Configuration backup | Encrypted archive | Owner recovery |

Use authenticated download endpoints with object ownership, short expiry, no-store headers, audit and safe filenames. Secret-bearing downloads require step-up authentication and must not be sent by email or embedded in ordinary reports. Provide checksum verification instructions. For manual terminal steps, distinguish VPS SSH, MikroTik Terminal, local Windows PowerShell, Linux/macOS terminal and application server shell. Never show a command without identifying where it runs. Provide expected output and warnings; do not use generic commands that could reset a router or delete data. Include copyable commands and downloadable files with actual values substituted only after validation.

## 39. Frontend integration onboarding and live test flows

Application wizard: create application, assign tenant/voice account/DID/channel quota, choose scopes, generate one-time secret, register signed webhook, verify endpoint ownership, send test event, validate response, create WebRTC test session and run authorized test call. Show sample code in Node.js/TypeScript and Flutter; generate OpenAPI and SDK from the same contract. Keep application secrets server-side. Bizenly mapping must be workstation-scoped and, when storefront context applies, resolve verified hostname to exact storefront and owning workstation before accessing voice resources. Never trust tenant/workstation IDs supplied by frontend alone.

Meta wizard: select official eligible WhatsApp Business account, phone number ID, supported calling mode and verified provider requirements; generate compatible SIP endpoint and credential reference; display exact provider-side instructions based on current official docs; test TLS/SRTP and inbound/outbound permissions; show pending if account or API access is missing. QR-based WAapi sessions are not official Meta Calling. Do not claim unsupported bridging or outbound permissions.

Incoming call test: receive real authorized SIP INVITE -> resolve DID/account -> create persistent call session -> signed webhook -> Bizenly/WAapi backend selects authorized agent -> FCM/APNs notification -> native incoming call UI -> answer claim atomically -> short-lived WebRTC credential -> bridge original call -> status events -> CDR/recording/transcript. Webhook is notification, not a second PSTN call. Handle cancellation, duplicate delivery, expired offer, offline device, first-answer race, no-answer fallback and provider timeout. Include test push and test webhook buttons with real results, and clearly label synthetic events. Push payload must not include long-lived SIP/API secrets. OS background delivery is not guaranteed.

AI wizard: provider key entry, model/voice/language capability validation, sample speech test, latency/cost estimate, agent configuration, IVR workflow validation, translation direction test, human handover and budget caps. External AI API keys encrypted; no GPU required for API-only processing. Bidirectional human translation requires isolated audio paths and measured latency; never promise all languages or perfect accuracy. Include recording consent and external processing disclosure configuration.

## 40. Additional internal API and database contracts

Owner-only API namespace separate from public application API. Implement `/admin/v1/setup/status`, `/admin/v1/setup/steps/:id`, `/admin/v1/system/discovery`, `/admin/v1/network/plan`, `/admin/v1/network/apply`, `/admin/v1/devices`, `/admin/v1/devices/:id/configurations`, `/admin/v1/vpn/peers`, `/admin/v1/dns/records`, `/admin/v1/dns/verify`, `/admin/v1/certificates`, `/admin/v1/configurations/:id/validate`, `/admin/v1/configurations/:id/apply`, `/admin/v1/jobs/:id`, `/admin/v1/jobs/:id/events`, `/admin/v1/artifacts/:id/download`, `/admin/v1/diagnostics`, `/admin/v1/updates`, `/admin/v1/runbooks` and `/admin/v1/recovery`. Define methods and schemas in OpenAPI; mutations use POST/PATCH/DELETE, idempotency keys and revision checks. GET never performs privileged changes. Use SSE/WebSocket for redacted job progress with polling fallback. Return structured error codes, field errors, remediation links and correlation IDs.

Add migrations for setup_steps, hardware_devices, hardware_ports, cable_links, network_interfaces, ip_allocations, vlan_profiles, route_plans, vpn_peers, dns_zones, dns_records, certificate_deployments, configuration_versions, configuration_drift, privileged_jobs, job_events, generated_artifacts, diagnostic_runs, release_manifests, runbook_versions and recovery_checks. Secret values stored separately encrypted with restricted access; metadata references only. Enforce unique peer addresses and configuration revisions. Maintain audit trail and retention. Store actual observations with timestamps; do not confuse desired state with verified state.

## 41. Frontend acceptance scenarios (release blocking)

1. Fresh VPS: owner runs verified bootstrap once, enrolls securely, completes supported configuration without editing server files manually.
2. IP planner detects actual interfaces, rejects overlap, generates correct peer addresses and preserves existing SSH access.
3. Hardware wizard produces device-specific wiring diagram and files for actual confirmed MikroTik models; instructions identify local versus VPS terminal.
4. Router import is not marked successful until observed connectivity and route checks pass; failed import has recovery instructions.
5. VPN peer download/import works, handshake verified, revoke blocks peer, no private keys in logs or reports.
6. DNS wizard detects wrong IP/proxy/stale records; ACME certificate issued and verified; renewal and reload tested.
7. Configuration apply validates, previews, audits, handles active calls and rolls back on supported failure.
8. Untrusted application cannot access admin routes, other tenants, downloads, system agent, ARI/AMI or root.
9. Email OTP and independent MFA required on new admin login; critical changes require step-up; recovery does not bypass ownership checks.
10. Actual authorized inbound/outbound call with two-way audio; webhook retry does not duplicate calls; mobile first-answer race handled.
11. Recording, conference, IVR, AI and translation each have real integration tests and provider-specific pending status when unavailable.
12. Installer upgrade and restore tested on disposable environment; no unsigned releases accepted.
13. In-product runbooks cover every supported setup and troubleshooting operation; novice owner can follow without external developer assistance except explicitly identified provider/physical actions.
14. Single-server load test measures CPU, memory, RTP quality, call setup, recording disk and AI latency; enforce safe measured limits rather than advertising 1,000 channels without evidence.
15. Security review tests CSRF, SSRF, injection, path traversal, secret leakage, replay, SIP fraud and privilege escalation. No claim of absolute hack-proof security.

## 42. Required repository deliverables for frontend-first operation

Extend existing structure with `web-admin/src/features/setup-center`, `network-planner`, `hardware-center`, `mikrotik-manager`, `vpn-manager`, `dns-center`, `ssl-center`, `configuration-center`, `command-center`, `downloads-center`, `integration-center`, `diagnostics-center`, `recovery-center`, `help-center`; backend modules matching those features; `system-agent/operations/` typed allowlist; `provisioning/templates/routeros/`, `wireguard/`, `dns/`, `asterisk/`; `docs/runbooks/` for VPS bootstrap, owner enrollment, DNS, TLS, CRS326, CCR2004, each carrier, VPN, SIP, Meta, Bizenly, WAapi, mobile, AI, recording, security, updates, backup and recovery; `tests/e2e/` for wizard flows and `tests/security/` for privileged boundaries. Include signed release tooling, sample non-secret fixtures, actual OpenAPI, generated SDK examples and a feature-to-test traceability matrix. Do not create empty folders as a substitute for implementation.

## 43. Final consolidated instruction to Claude Code

Read this entire document before editing. Treat sections 29–43 as mandatory refinements of the original specification. Inspect the repository and identify implemented, missing and conflicting features. Produce a phased plan and then implement real frontend, backend, privileged agent, database, telephony runtime, installer and embedded runbooks. The owner should need SSH only for initial bootstrap, independent root access or exceptional recovery; all supported day-to-day configuration must be available through the private admin UI. Automate discovery and generation, but do not fabricate provider data or claim physical actions are automated. Keep one SIP VPS only. Preserve independent Bizenly and WAapi integrations. Ask the owner for actual IP/domain/provider details only when required for live activation; use clearly labeled test fixtures during development. Deliver code, tests, signed release artifacts and measured readiness report. Report every blocker, untested provider capability and manual external dependency explicitly. No simulated success, no public admin registration, no arbitrary root shell exposed through the web, no secrets in source or documentation. This specification is a development blueprint, not proof of deployment or provider approval.
