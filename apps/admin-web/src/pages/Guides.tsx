import { useState, type ReactNode } from 'react';
import { CodeBlock, PageHeader } from '../ui';

const GUIDES = [
  { id: 'api', title: 'API quick start' },
  { id: 'webhooks', title: 'Verifying webhooks' },
  { id: 'bizenly', title: 'Bizenly' },
  { id: 'waapi', title: 'WAapi' },
  { id: 'meta', title: 'WhatsApp Business Calling (Meta)' },
  { id: 'dns', title: 'DNS & SSL' },
] as const;
type GuideId = (typeof GUIDES)[number]['id'];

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
  const [id, setId] = useState<GuideId>('api');
  const api = `${window.location.origin}/v1`;
  return (
    <>
      <PageHeader title="Integration guides" description="Step-by-step setup for the applications that use this server. Commands use this server's own address." />
      <div className="grid gap-6 lg:grid-cols-[14rem_1fr]">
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
        <article className="card p-6">
          {id === 'api' && (
            <>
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
                HMAC-SHA256(signing secret, <code>timestamp + "." + raw body</code>).
              </p>
              <Steps>
                <li>Read the raw request body exactly as received (before JSON parsing).</li>
                <li>Reject if the timestamp is more than 5 minutes from your clock.</li>
                <li>Compute the HMAC and compare in constant time. Answer 2xx within 10 seconds; do slow work afterwards.</li>
              </Steps>
              <CodeBlock
                title="Node.js (Express)"
                code={`import crypto from 'node:crypto';\napp.post('/betazen/webhook', express.raw({ type: 'application/json' }), (req, res) => {\n  const ts = req.get('X-BetaZen-Timestamp');\n  const sig = req.get('X-BetaZen-Signature') ?? '';\n  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.sendStatus(400);\n  const expected = 'v1=' + crypto.createHmac('sha256', process.env.BZ_WEBHOOK_SECRET)\n    .update(ts + '.' + req.body.toString('utf8')).digest('hex');\n  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));\n  if (!ok) return res.sendStatus(401);\n  const event = JSON.parse(req.body.toString('utf8'));\n  res.sendStatus(204); // acknowledge first\n  queue.add(event);    // then process (idempotent by event.eventId)\n});`}
              />
              <CodeBlock
                title="Python (Flask)"
                code={`import hmac, hashlib, os, time\nfrom flask import request, abort\n\n@app.post('/betazen/webhook')\ndef hook():\n    ts = request.headers.get('X-BetaZen-Timestamp', '')\n    sig = request.headers.get('X-BetaZen-Signature', '')\n    if not ts.isdigit() or abs(time.time() - int(ts)) > 300: abort(400)\n    raw = request.get_data()\n    mac = hmac.new(os.environ['BZ_WEBHOOK_SECRET'].encode(), ts.encode() + b'.' + raw, hashlib.sha256)\n    if not hmac.compare_digest(sig, 'v1=' + mac.hexdigest()): abort(401)\n    return '', 204`}
              />
              <CodeBlock
                title="PHP"
                code={`$raw = file_get_contents('php://input');\n$ts  = $_SERVER['HTTP_X_BETAZEN_TIMESTAMP'] ?? '';\n$sig = $_SERVER['HTTP_X_BETAZEN_SIGNATURE'] ?? '';\nif (!ctype_digit($ts) || abs(time() - (int)$ts) > 300) { http_response_code(400); exit; }\n$expected = 'v1=' . hash_hmac('sha256', $ts . '.' . $raw, getenv('BZ_WEBHOOK_SECRET'));\nif (!hash_equals($expected, $sig)) { http_response_code(401); exit; }\nhttp_response_code(204);`}
              />
              <CodeBlock
                title="Envelope"
                code={`{\n  "eventId": "evt_…", "event": "call.incoming", "timestamp": "2026-12-09T10:00:00.000Z",\n  "schemaVersion": 1, "sequence": 42, "applicationId": "…", "tenantId": null,\n  "data": { … }\n}`}
              />
              <Note>
                Rotating the signing secret (Applications → webhook → Rotate secret) takes effect immediately: update the receiver right away. <code>sequence</code>{' '}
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
              </Steps>
              <H>Rules that keep tenants apart</H>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                <li>The workstation and agency come from this mapping, which is bound to the credential. A workstation ID in a request body is never trusted on its own.</li>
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
                <li>To place or receive WhatsApp calls, also follow the WhatsApp Business Calling guide for that number.</li>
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
                <li>Digest authentication: username = the business phone number, password generated by Meta (read once with the settings API, store it in the vault).</li>
                <li>Firewall: allow Meta's webhook IP ranges for SIP signalling and media (Meta lists them under Cloud API webhooks → IP addresses).</li>
              </ul>
              <H>Enable SIP on the number (Graph API)</H>
              <CodeBlock
                title="POST https://graph.facebook.com/<VERSION>/<PHONE_NUMBER_ID>/settings"
                code={`{\n  "calling": {\n    "status": "ENABLED",\n    "sip": {\n      "status": "ENABLED",\n      "webhook_delivery": "ENABLED",\n      "servers": [{ "hostname": "sip-meta.<your-domain>", "port": "5061" }]\n    },\n    "srtp_key_exchange_protocol": "DTLS"\n  }\n}`}
              />
              <CodeBlock title="Read the SIP password Meta generated" code={`GET https://graph.facebook.com/<VERSION>/<PHONE_NUMBER_ID>/settings?include_sip_credentials=true\n# → calling.sip.servers[0].sip_user_password`} />
              <Note tone="warn">
                Status of this server: the hostname, DNS check and certificate for <code>sip-meta</code> are ready now. The SIP TLS listener, SRTP/Opus media and the
                WhatsApp call routing arrive with the Meta calling phase. Register the application (kind <em>WhatsApp Business Calling</em>) now; enable SIP on Meta's
                side only once this server shows WhatsApp calling as available in the Setup Center, otherwise calls to the number will fail.
              </Note>
            </>
          )}

          {id === 'dns' && (
            <>
              <Steps>
                <li>Domains & SSL → enter your base domain → Save. The page lists one A record per service.</li>
                <li>Create the records at your DNS provider with this server's public IPv4, TTL 300. On Cloudflare: DNS only (grey cloud). No AAAA records.</li>
                <li>Check DNS now. Every hostname must show "Points here" (public resolvers and your own name servers agree).</li>
                <li>
                  Run the Let's Encrypt <strong>staging</strong> test first, then issue the trusted certificate. Port 80 must stay open: Let's Encrypt validates through
                  it and renewals use it every ~60 days (automatic).
                </li>
                <li>Open <code>https://sip-admin.&lt;domain&gt;/</code>. The panel stays reachable on the server IP as a fallback.</li>
              </Steps>
              <Note>Your website, email (MX, SPF, DKIM) and other existing records are never changed by this server.</Note>
            </>
          )}
        </article>
      </div>
    </>
  );
}
