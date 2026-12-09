# Bizenly integration

Bizenly is an independent application. It uses this server as a client of the `/v1` API: it never
receives trunk credentials, server access or the owner's admin session.

## Register

1. Admin panel → **Applications** → New application → kind **Bizenly**.
2. Mapping:
   - **Bizenly application ID** (required): the Bizenly installation that will call this server.
   - **Agency ID**: set it when the installation is agency-scoped.
   - **Workstation IDs**: the workstations allowed to use voice. Leave it empty to allow none.
   - **Backend URL** (optional, https): where Bizenly's backend runs, for reference.
3. Scopes: the defaults for Bizenly are `calls:read calls:write calls:control numbers:read
   recordings:read sip:endpoints usage:read`. Remove what is not needed.
4. **Create credential** (needs a fresh verification). Store `client_id` and `client_secret` in
   Bizenly's server environment, for example `BETAZEN_CLIENT_ID` and `BETAZEN_CLIENT_SECRET`. Never put
   them in the storefront, the CMS or the mobile app.
5. **Webhooks** → add `https://<bizenly-backend>/integrations/betazen/webhook` with the call events.
   Store the signing secret as `BETAZEN_WEBHOOK_SECRET` and press **Send test**.
6. **Activate**.

## In Bizenly's backend

```js
// token (cache it until shortly before expiry)
const r = await fetch(`${BETAZEN_URL}/v1/auth/token`, {
  method: 'POST',
  headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
             'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'grant_type=client_credentials',
});
const { access_token } = await r.json();
// verify the setup
await fetch(`${BETAZEN_URL}/v1/me`, { headers: { Authorization: `Bearer ${access_token}` } });
```

`GET /v1/me` returns the mapping the owner configured. Bizenly can use it to confirm that it is
talking to the right server with the right identity.

## Isolation rules

- The workstation and agency always come from the authenticated mapping. A `workstationId` in a
  request body is only accepted if it is in the mapping. Ownership is never inferred from a
  workstation ID alone.
- Bizenly storefront and CMS hostnames, and their isolation, are unchanged by this server.
- Agent phones and browsers get short-lived call sessions, which Bizenly requests on their behalf.
  They never get the client secret.

## Incoming call flow (when telephony is live)

This server sends a signed `call.incoming` webhook. Bizenly pushes it to eligible agents. An agent
accepts in the app, then Bizenly calls `/v1/calls/:id/answer` (atomic: the first agent wins), and
the agent's device joins over WebRTC. See blueprint §18 and
[WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md).
