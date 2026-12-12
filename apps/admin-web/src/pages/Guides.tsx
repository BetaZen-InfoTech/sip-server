import { useEffect, useState, type ReactNode } from 'react';
import { api as request, type TlsState } from '../api';
import { Badge, CodeBlock, PageHeader } from '../ui';
import { publicEndpoint } from '../public-endpoint';
import { DomainSetup } from './Domains';
import { AiIvrGuide } from './guides/AiIvrGuide';
import { SecurityGuide } from './guides/SecurityGuide'; // Phase 13
import { isOpsGuide, OPS_GUIDES, OpsGuide } from './guides-ops';
import { isNetworkGuide, NETWORK_GUIDES, NetworkGuide } from './guides/NetworkGuides';

const GUIDES = [
  { id: 'dns', title: 'Domain & SSL setup' },
  { id: 'api', title: 'API quick start' },
  { id: 'webhooks', title: 'Verifying webhooks' },
  { id: 'bizenly', title: 'Bizenly' },
  { id: 'waapi', title: 'WAapi' },
  { id: 'meta', title: 'WhatsApp Business Calling (Meta)' },
  { id: 'webrtc', title: 'WebRTC calling' },
  { id: 'mobile', title: 'Mobile incoming calls' },
  { id: 'ai', title: 'IVR, AI agents and translation' },
  { id: 'security', title: 'Security and testing' }, // Phase 13
  ...OPS_GUIDES,
  ...NETWORK_GUIDES,
] as const;
type GuideId = (typeof GUIDES)[number]['id'];

function guideFromHash(): GuideId | null {
  const sub = window.location.hash.replace(/^#\/?/, '').split('/')[1];
  return GUIDES.find((g) => g.id === sub)?.id ?? null;
}

function DomainStatusBar({ tls, onSetup }: { tls: TlsState | null; onSetup: () => void }) {
  if (!tls) return null;
  const d = tls.activeDomains;
  if (d && !d.staging) {
    return (
      <div className="card mb-6 flex flex-wrap items-center gap-3 p-4 text-sm" data-testid="domain-status">
        <Badge tone="green">Domain & SSL active</Badge>
        <span>
          Admin panel <span className="font-mono">{d.adminHost}</span>
          {d.apiHost && (
            <>
              {' '}
              · API <span className="font-mono">{d.apiHost}</span>
            </>
          )}
          . The commands below use the trusted hostname.
        </span>
        <button className="btn btn-secondary ml-auto" onClick={onSetup}>
          Manage
        </button>
      </div>
    );
  }
  return (
    <div className="card mb-6 flex flex-wrap items-center gap-3 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" data-testid="domain-status">
      <Badge tone="amber">{d?.staging ? 'Staging certificate only' : 'No domain yet'}</Badge>
      <span>
        Applications should call this server on a hostname with a trusted certificate. Until then the commands below use the server IP, whose certificate is
        self-signed.
      </span>
      <button className="btn btn-primary ml-auto" onClick={onSetup}>
        Set up domain & SSL
      </button>
    </div>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">{children}</ol>;
}
function H({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-6 font-medium first:mt-0">{children}</h3>;
}
function Note({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: ReactNode }) {
  return <div className={`my-3 rounded-lg p-3 text-sm ${tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`}>{children}</div>;
}

export function Guides() {
  const [tls, setTls] = useState<TlsState | null>(null);
  const [id, setIdState] = useState<GuideId>(() => guideFromHash() ?? 'api');
  const setId = (g: GuideId) => {
    setIdState(g);
    window.history.replaceState(null, '', `#/guides/${g}`);
  };
  useEffect(() => {
    request<TlsState>('GET', '/tls')
      .then((t) => {
        setTls(t);
        // Without a trusted hostname the first thing to do is the domain setup.
        if (!guideFromHash() && !publicEndpoint(t).trusted) setIdState('dns');
      })
      .catch(() => setTls(null));
    const onHash = () => {
      const g = guideFromHash();
      if (g) setIdState(g);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const base = publicEndpoint(tls);
  const api = base.url;
  return (
    <>
      <PageHeader
        title="Integration guides"
        description="Set up the domain and certificate, then connect your applications. Commands use this server's own address."
      />
      <DomainStatusBar tls={tls} onSetup={() => setId('dns')} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav className="card self-start p-2" aria-label="Guides">
          {GUIDES.map((g) => (
            <button
              key={g.id}
              className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${id === g.id ? 'bg-slate-900 text-white' : 'hover:bg-slate-100'}`}
              onClick={() => setId(g.id)}
              aria-current={id === g.id ? 'page' : undefined}
            >
              {g.title}
            </button>
          ))}
        </nav>
        <article className={id === 'dns' ? 'min-w-0' : 'card p-6'}>
          {id === 'api' && (
            <>
              {!base.trusted && (
                <Note tone="warn">
                  These commands use the server IP, whose certificate is self-signed, so HTTPS clients reject it unless told to trust it. Finish{' '}
                  <button className="underline" onClick={() => setId('dns')}>
                    Domain & SSL setup
                  </button>{' '}
                  first; the commands then switch to the trusted API hostname.
                </Note>
              )}
              <H>1. Register the application</H>
              <Steps>
                <li>Applications → New application. Choose the kind and fill in its mapping (who the app is on its own side).</li>
                <li>Pick only the scopes it needs. Every /v1 endpoint checks one scope.</li>
                <li>Create a credential and copy the client ID and secret into the app's server-side configuration (never into a mobile or browser app).</li>
              </Steps>
              <H>2. Exchange the credential for a token (OAuth 2.0 client credentials)</H>
              <CodeBlock title="shell" code={`curl -s ${api}/auth/token \\\n  -u "$BZ_CLIENT_ID:$BZ_CLIENT_SECRET" \\\n  -d grant_type=client_credentials\n# {"access_token":"bzt_…","token_type":"Bearer","expires_in":3600,"scope":"calls:read …"}`} />
              <CodeBlock
                title="Node.js (18+)"
                code={`const res = await fetch('${api}/auth/token', {\n  method: 'POST',\n  headers: { 'Content-Type': 'application/x-www-form-urlencoded',\n             Authorization: 'Basic ' + Buffer.from(\`\${process.env.BZ_CLIENT_ID}:\${process.env.BZ_CLIENT_SECRET}\`).toString('base64') },\n  body: 'grant_type=client_credentials',\n});\nconst { access_token, expires_in } = await res.json();\n// Cache the token and request a new one shortly before expires_in runs out.`}
              />
              <H>3. Call the API</H>
              <CodeBlock title="shell" code={`curl -s ${api}/me -H "Authorization: Bearer $TOKEN"\n# {"application":{"id":"…","kind":"bizenly","mapping":{…}},"scopes":[…]}`} />
              <Note>
                Available now: <code>POST /v1/auth/token</code>, <code>GET /v1/me</code>, <code>GET /v1/health</code>, <code>GET /v1/webhooks</code>. Call control,
                numbers and recordings endpoints are added with the telephony phases; your credentials and scopes stay the same.
              </Note>
              <H>Errors</H>
              <p className="text-sm text-slate-700">
                Token endpoint: OAuth errors (<code>invalid_client</code>, <code>invalid_scope</code>, <code>unauthorized_client</code>). Other endpoints:{' '}
                <code>{'{ "error": { "code", "message" }, "requestId" }'}</code> with 401 (token missing/expired), 403 (<code>insufficient_scope</code>), 404, 422,
                429 (rate limit; respect <code>Retry-After</code>).
              </p>
            </>
          )}

          {id === 'webhooks' && (
            <>
              <p className="text-sm text-slate-700">
                Every delivery is a <code>POST</code> with a JSON envelope and these headers: <code>X-BetaZen-Event</code>, <code>X-BetaZen-Delivery</code> (event
                ID, use it to drop duplicates), <code>X-BetaZen-Timestamp</code> (Unix seconds) and <code>X-BetaZen-Signature: v1=&lt;hex&gt;</code> where hex =
                HMAC-SHA256(signing secret, <code>timestamp + "." + raw body</code>), plus <code>X-BetaZen-Attempt</code>. While you rotate a secret with an overlap, each delivery also carries{' '}
                <code>X-BetaZen-Signature-Previous</code> signed with the old secret.
              </p>
              <Steps>
                <li>Read the raw request body exactly as received (before JSON parsing).</li>
                <li>Reject if the timestamp is more than 5 minutes from your clock.</li>
                <li>
                  Compute the HMAC with every secret you accept (the current one, and the previous one during a rotation overlap) and compare in constant time against both signature headers.
                  Answer 2xx within 10 seconds; do slow work afterwards.
                </li>
              </Steps>
              <CodeBlock
                title="Node.js (Express)"
                code={`import crypto from 'node:crypto';\n// Accept the current secret and, during a rotation overlap, the previous one.\nconst SECRETS = [process.env.BZ_WEBHOOK_SECRET, process.env.BZ_WEBHOOK_SECRET_PREVIOUS].filter(Boolean);\nconst same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));\napp.post('/betazen/webhook', express.raw({ type: 'application/json' }), (req, res) => {\n  const ts = req.get('X-BetaZen-Timestamp');\n  const sigs = [req.get('X-BetaZen-Signature'), req.get('X-BetaZen-Signature-Previous')].filter(Boolean);\n  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.sendStatus(400);\n  const body = req.body.toString('utf8');\n  const ok = SECRETS.some((secret) => {\n    const expected = 'v1=' + crypto.createHmac('sha256', secret).update(ts + '.' + body).digest('hex');\n    return sigs.some((sig) => same(sig, expected));\n  });\n  if (!ok) return res.sendStatus(401);\n  const event = JSON.parse(body);\n  res.sendStatus(204); // acknowledge first\n  queue.add(event);    // then process (idempotent by event.eventId)\n});`}
              />
              <CodeBlock
                title="Python (Flask)"
                code={`import hmac, hashlib, os, time\nfrom flask import request, abort\n\nSECRETS = [v for v in (os.environ.get('BZ_WEBHOOK_SECRET'), os.environ.get('BZ_WEBHOOK_SECRET_PREVIOUS')) if v]\n\n@app.post('/betazen/webhook')\ndef hook():\n    ts = request.headers.get('X-BetaZen-Timestamp', '')\n    sigs = [request.headers.get('X-BetaZen-Signature', ''), request.headers.get('X-BetaZen-Signature-Previous', '')]\n    if not ts.isdigit() or abs(time.time() - int(ts)) > 300: abort(400)\n    raw = request.get_data()\n    ok = False\n    for secret in SECRETS:\n        expected = 'v1=' + hmac.new(secret.encode(), ts.encode() + b'.' + raw, hashlib.sha256).hexdigest()\n        ok = any(hmac.compare_digest(sig, expected) for sig in sigs if sig) or ok\n    if not ok: abort(401)\n    return '', 204`}
              />
              <CodeBlock
                title="PHP"
                code={`$raw = file_get_contents('php://input');\n$ts  = $_SERVER['HTTP_X_BETAZEN_TIMESTAMP'] ?? '';\n$sigs = array_filter([$_SERVER['HTTP_X_BETAZEN_SIGNATURE'] ?? '', $_SERVER['HTTP_X_BETAZEN_SIGNATURE_PREVIOUS'] ?? '']);\n$secrets = array_filter([getenv('BZ_WEBHOOK_SECRET'), getenv('BZ_WEBHOOK_SECRET_PREVIOUS')]);\nif (!ctype_digit($ts) || abs(time() - (int)$ts) > 300) { http_response_code(400); exit; }\n$ok = false;\nforeach ($secrets as $secret) {\n  $expected = 'v1=' . hash_hmac('sha256', $ts . '.' . $raw, $secret);\n  foreach ($sigs as $sig) { if (hash_equals($expected, $sig)) { $ok = true; } }\n}\nif (!$ok) { http_response_code(401); exit; }\nhttp_response_code(204);`}
              />
              <CodeBlock
                title="Envelope"
                code={`{\n  "eventId": "evt_…", "event": "call.incoming", "timestamp": "2026-12-09T10:00:00.000Z",\n  "schemaVersion": 1, "sequence": 42, "applicationId": "…", "tenantId": null,\n  "data": { … }\n}`}
              />
              <Note>
                Rotating the signing secret (Applications → Webhooks → Rotate secret) lets you keep the old secret valid for an overlap (default 24 hours): the new secret signs{' '}
                <code>X-BetaZen-Signature</code> and the old one <code>X-BetaZen-Signature-Previous</code>, so deploy the new secret to the receiver, then press <strong>End overlap now</strong> (or wait).
                With 0 hours the switch is immediate. Failed deliveries are retried up to 15 times and then kept as dead deliveries you can replay (Applications → Deliveries). <code>sequence</code>{' '}
                increases per application; use it to detect gaps, not to order processing strictly.
              </Note>
            </>
          )}

          {id === 'bizenly' && (
            <>
              <Steps>
                <li>
                  Applications → New application → kind <strong>Bizenly</strong>. Enter the Bizenly application ID, the agency ID if the installation is agency-scoped,
                  and the workstation IDs allowed to use voice.
                </li>
                <li>Create a credential and store it in Bizenly's server configuration (environment variables), not in the storefront or the mobile app.</li>
                <li>
                  Add a webhook pointing to Bizenly's backend (for example <code>https://&lt;bizenly-backend&gt;/integrations/betazen/webhook</code>) with{' '}
                  <code>call.incoming</code>, <code>call.answered</code>, <code>call.completed</code>, <code>call.missed</code>, <code>call.failed</code>. Put the
                  signing secret in Bizenly's configuration and press <strong>Send test</strong>.
                </li>
                <li>Activate the application.</li>
                <li>
                  Open the <strong>Bizenly</strong> tab of the application: set the profile (require token binding per workstation), edit agencies, workstations and
                  storefront hostnames in the mapping, and check each workstation with the binding tester. Bizenly then requests tokens bound to a workstation.
                </li>
              </Steps>
              <H>Rules that keep tenants apart</H>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                <li>The workstation and agency come from this mapping, which is bound to the credential. A workstation ID in a request body is never trusted on its own.</li>
                <li>A token bound to a workstation is re-checked against the mapping on every request: removing a workstation from the mapping stops its tokens on the next call.</li>
                <li>Bizenly storefront and CMS hostnames stay as they are; nothing here changes them.</li>
                <li>Agent phones get short-lived call sessions through Bizenly's backend, never the client secret.</li>
              </ul>
            </>
          )}

          {id === 'waapi' && (
            <>
              <Note tone="warn">
                A WAapi number connected by scanning a QR code (a linked WhatsApp session) can send messages but has <strong>no official calling</strong>. WhatsApp
                calls through this server need the official WhatsApp Cloud API with SIP enabled on the number.
              </Note>
              <Steps>
                <li>Applications → New application → kind <strong>WAapi</strong>. Enter the WAapi account ID and the connection type.</li>
                <li>For an official number also enter the WABA ID and the phone number ID (WhatsApp Manager → Phone numbers).</li>
                <li>Create a credential; add a webhook to WAapi's backend; send a test; activate.</li>
                <li>
                  To place or receive WhatsApp calls, set the number up on the <a className="underline" href="#/whatsapp">WhatsApp calling</a> page. Only official Cloud API
                  numbers can be connected; QR-linked sessions are refused.
                </li>
              </Steps>
            </>
          )}

          {id === 'meta' && (
            <>
              <p className="text-sm text-slate-700">
                WhatsApp Cloud API calling can deliver calls to your own SIP server. Facts below are from Meta's documentation (Cloud API → Calling → SIP); Meta changes
                these pages, so check them before going live.
              </p>
              <H>Requirements on Meta's side</H>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                <li>The number uses the Cloud API (not the WhatsApp Business app) and the business has a messaging limit of at least 2,000 unique recipients per day.</li>
                <li>A Meta app in Live mode with <code>whatsapp_business_management</code> (and messaging) permission for the number.</li>
                <li>
                  User-initiated calls (customer calls the business) work wherever the Cloud API is available. Business-initiated calls need the user's call permission
                  and are not available in the United States, Canada, Egypt, Vietnam and Nigeria.
                </li>
                <li>When SIP is enabled the number uses SIP exclusively for call signalling (the Graph calling endpoints no longer apply to it).</li>
              </ul>
              <H>What Meta expects from this server</H>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                <li>
                  SIP over <strong>TLS</strong> (mandatory), default port <strong>5061</strong>, a certificate valid for the hostname you register (the{' '}
                  <code>sip-meta</code> hostname on Domains & SSL). Meta's side is <code>wa.meta.vc</code>.
                </li>
                <li>
                  Media: SRTP with DTLS key exchange (default) or SDES; codec Opus (PCMA/PCMU optional, with transcoding). Your side sends the first SRTP packet.
                </li>
                <li>Digest authentication: username = the business phone number, password generated by Meta (the wizard reads it with the settings API and stores it encrypted).</li>
                <li>Firewall: allow Meta's webhook IP ranges for SIP signalling and media (Meta lists them under Cloud API webhooks → IP addresses).</li>
              </ul>
              <H>Enable SIP on the number (Graph API)</H>
              <CodeBlock
                title="POST https://graph.facebook.com/<VERSION>/<PHONE_NUMBER_ID>/settings"
                code={`{\n  "calling": {\n    "status": "ENABLED",\n    "sip": {\n      "status": "ENABLED",\n      "webhook_delivery": "ENABLED",\n      "servers": [{ "hostname": "sip-meta.<your-domain>", "port": "5061" }]\n    },\n    "srtp_key_exchange_protocol": "DTLS"\n  }\n}`}
              />
              <CodeBlock title="Read the SIP password Meta generated" code={`GET https://graph.facebook.com/<VERSION>/<PHONE_NUMBER_ID>/settings?include_sip_credentials=true\n# → calling.sip.servers[0].sip_user_password`} />
              <Note tone="warn">
                Status of this server (0.8): the SIP TLS listener, SDES/DTLS media, call routing, call permissions and Meta webhooks are implemented and covered by
                automated tests. Nothing has been tested against a real Meta account yet: that needs your Meta Business account, token and a number that meets Meta's
                eligibility rules. Use the <a className="underline" href="#/whatsapp">WhatsApp calling</a> page: its wizard does the settings above for you, shows
                every blocker with its fix and marks a connection as tested only after a real answered WhatsApp call.
              </Note>
            </>
          )}

          {id === 'webrtc' && (
            <>
              <H>What you get</H>
              <p className="text-sm text-slate-700">
                A browser or app connects over secure WebSocket (<code>wss://…/rtc/ws</code> on the normal HTTPS port) and sends audio through the TURN relay on this server. Install status, relay ports and
                live connectivity checks are on <a className="underline" href="#/webrtc">WebRTC &amp; Devices</a>.
              </p>
              <H>Browser test</H>
              <Steps>
                <li>SIP page: create an endpoint with <strong>WebRTC (browser/app)</strong> ticked and apply the configuration.</li>
                <li>WebRTC &amp; Devices, Status: press <em>Run checks</em>. All four checks must be ok.</li>
                <li>Softphone (test): choose the endpoint, enter its password, Connect &amp; register, then call 600 (echo test). Bytes received must grow.</li>
                <li>Tick <em>Force TURN relay</em> and call again: the path must show <code>relay</code>.</li>
              </Steps>
              <H>Get connection details for an application's voice account</H>
              <CodeBlock
                title="shell"
                code={'curl -s -X POST ' + api + '/webrtc/session \\\n  -H "Authorization: Bearer $BZ_TOKEN" -H "Content-Type: application/json" \\\n  -d \'{"voiceAccountId":"<uuid>"}\'\n# returns sip.domain, sip.username, iceServers[] (time-limited TURN credentials), iceTransportPolicy and\n# wsTicket.url: the wss URL with a single-use ticket (about a minute). Connect to wsTicket.url, not sip.wssUrl.\n# For every reconnect request a new one: POST ' + api + '/webrtc/ws-ticket with the same body'}
              />
              <CodeBlock
                title="TypeScript (SIP.js in the browser)"
                code={'const s = await (await fetch("/your-backend/webrtc-session")).json(); // your backend calls POST /v1/webrtc/session\nconst ua = new UserAgent({\n  uri: UserAgent.makeURI("sip:" + s.sip.username + "@" + s.sip.domain)!,\n  reconnectionAttempts: 0, // a ticket works once: on a dropped connection ask your backend for a new session or ticket\n  transportOptions: { server: s.wsTicket.url }, // single-use ticket, not s.sip.wssUrl\n  authorizationUsername: s.sip.username,\n  authorizationPassword: sipPassword, // the voice account credential your backend stored\n  sessionDescriptionHandlerFactoryOptions: {\n    peerConnectionConfiguration: { iceServers: s.iceServers, iceTransportPolicy: s.iceTransportPolicy },\n  },\n});\nawait ua.start();'}
              />
              <Note tone="warn">
                A WebSocket connection without a valid ticket is refused (401/403) before it reaches the SIP server. Request a new ticket for every connection attempt. The SIP password is never returned by the session call. Mobile apps refuse the self-signed certificate of the server IP, so a trusted domain certificate (Domains &amp; SSL) is required for
                them. Servers whose public IPv4 is not on a network interface (1:1 NAT) are not supported in this release.
              </Note>
              <H>If something fails</H>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                <li>Registration refused (401/403): wrong password, endpoint not applied yet, or endpoint disabled.</li>
                <li>WSS failed: the nginx WSS probe on the Status tab shows why; with the IP address the browser must have accepted the self-signed certificate first.</li>
                <li>ICE failed or no audio: check the TURN probes, and that UDP/TCP 3478 reach this server from the client network.</li>
                <li>Microphone blocked: allow it for this site in the browser's address bar.</li>
              </ul>
            </>
          )}

          {id === 'mobile' && (
            <>
              <H>The call lifecycle</H>
              <Steps>
                <li>A call reaches a voice account whose incoming mode is <strong>claim</strong>. The caller keeps ringing and a webhook <code>call.ringing</code> with a <code>ring</code> object is sent.</li>
                <li>Your backend pushes to the employee's devices (Android FCM high priority, iOS PushKit VoIP).</li>
                <li>The employee accepts: your backend calls <code>POST /v1/calls/{'{id}'}/answer</code>. Exactly one device wins; the others get <code>409 already_answered</code>.</li>
                <li>The winner receives a one-time join token and TURN credentials, and places a SIP call to <code>bzjoin</code> over WSS with the header <code>X-BZ-Join</code>.</li>
                <li>Events: call.incoming, call.ringing, call.claimed, call.ring_cancelled, call.answered, call.completed. Dedupe pushes on <code>callId</code> and webhooks on <code>eventId</code>.</li>
              </Steps>
              <H>Backend sketch (Node.js)</H>
              <CodeBlock
                title="webhook handler"
                code={'app.post("/bz-webhook", async (req, res) => {\n  // 1. verify the signature (see "Verifying webhooks"), 2. dedupe on eventId\n  const ev = req.body;\n  if (ev.event === "call.ringing" && ev.data.ring) await pushToDevices(ev.data); // your FCM/APNs sender\n  if (ev.event === "call.ring_cancelled") await cancelPush(ev.data.call.id);\n  res.sendStatus(204);\n});\n\n// the employee accepted on a device:\nconst media = await bz.post("/calls/" + callId + "/answer", { voiceAccountId, deviceId });\n// send media (join.token, sip, iceServers) to that device over your own authenticated channel only'}
              />
              <H>Rules that matter</H>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                <li>Never put the BetaZen client secret in a mobile app. Devices talk to your backend; your backend talks to BetaZen.</li>
                <li>Android: data-only FCM message with high priority; show a full-screen incoming-call notification or a self-managed ConnectionService. Force-stopped apps get no push.</li>
                <li>iOS: report the call to CallKit inside the PushKit callback before it returns, or iOS may stop delivering VoIP pushes. A VoIP push cannot cancel a call; use your own channel.</li>
                <li>Missed pushes are normal: if nobody answers within the ring timeout the call falls back or ends as missed.</li>
              </ul>
              <Note>
                A Flutter sample app and full instructions are in the repository (examples/flutter_calling and docs/MOBILE_CALLING_INTEGRATION.md). Live push delivery needs your own Firebase
                project and Apple developer keys; until you add them, direct push stays unavailable and your backend sends the push.
              </Note>
            </>
          )}
          {id === 'ai' && <AiIvrGuide />}
          {id === 'security' && <SecurityGuide />}
          {isOpsGuide(id) && <OpsGuide id={id} />}
          {isNetworkGuide(id) && <NetworkGuide id={id} />}

          {id === 'dns' && (
            <>
              <div className="card mb-6 p-6">
                <H>How it works</H>
                <Steps>
                  <li>Enter your base domain below and press Save. One A record per service appears (admin panel, API, SIP, Meta, WebRTC …).</li>
                  <li>Create those records at your DNS provider with this server's public IPv4, TTL 300. On Cloudflare: DNS only (grey cloud). No AAAA records.</li>
                  <li>Press "Check DNS now". Every hostname must show "Points here" (public resolvers and your own name servers agree), or "Propagating · certificate OK" while some public caches still hold an old answer.</li>
                  <li>
                    Run the Let's Encrypt <strong>staging</strong> test first, then issue the trusted certificate. Port 80 must stay open: Let's Encrypt validates
                    through it, and renewals use it every ~60 days (automatic).
                  </li>
                  <li>
                    Open <code>https://sip-admin.&lt;domain&gt;/</code>. The panel stays reachable on the server IP as a fallback, and the guides switch to the API
                    hostname.
                  </li>
                </Steps>
                <Note>Your website, email (MX, SPF, DKIM) and other existing records are never changed by this server.</Note>
              </div>
              <DomainSetup onTlsChanged={setTls} />
            </>
          )}
        </article>
      </div>
    </>
  );
}
