# Application API (`/v1`)

The API that Bizenly, WAapi and other applications call. It is served by the controller on
`127.0.0.1:3000` and published by nginx at `https://sip-api.<domain>/v1/`, or at
`https://<server-ip>/v1/` until a domain is active. It is a separate application from the owner admin
API: admin routes do not exist on this listener.

## Authentication: OAuth 2.0 client credentials

The owner creates the application and a credential in the admin panel (Applications → Create
credential). The client secret is shown once. The server stores only a keyed hash of it.

```http
POST /v1/auth/token
Authorization: Basic base64(client_id:client_secret)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials[&scope=calls:read calls:write]
```

The client ID and secret can also go in the body (`client_id`, `client_secret`). JSON bodies are
accepted too.

```json
{ "access_token": "bzt_…", "token_type": "Bearer", "expires_in": 3600, "scope": "calls:read calls:write" }
```

- Tokens last 1 hour. Request a new one before `expires_in` runs out. There are no refresh tokens.
- Without `scope`, the token carries every scope granted to the application. A requested scope that
  is not granted returns `invalid_scope`.
- Errors use the OAuth format: `{"error":"invalid_client","error_description":"…"}`. Bad credentials
  return 401 `invalid_client`, a disabled application 400 `unauthorized_client`, an unsupported grant
  400 `unsupported_grant_type`.
- Revoking the credential, disabling the application or changing its scopes ends its tokens at once.
- Rate limit: 30 token requests per minute per IP (nginx: 20 per minute with a burst of 10).

Call every other endpoint with `Authorization: Bearer <access_token>`.

## Endpoints (v0.4.0)

| Method | Path | Scope | Purpose |
|---|---|---|---|
| GET | `/v1/health` | none | Liveness |
| POST | `/v1/auth/token` | client credentials | Issue a token |
| GET | `/v1/me` | any valid token | The application, its mapping and its token scopes |
| GET | `/v1/webhooks` | `webhooks:manage` | The application's webhook endpoints (read-only) |

The call, number, endpoint and recording endpoints from blueprint §19 are added with the telephony
phases. They will use the scopes below, so credentials issued now keep working.

## Scopes

| Scope | Grants |
|---|---|
| `calls:read` | Call state and history |
| `calls:write` | Originate calls |
| `calls:control` | Answer, reject and control live calls |
| `numbers:read` | DIDs assigned to the application |
| `recordings:read` | Recordings of the application's calls |
| `sip:endpoints` | Dedicated SIP/WebRTC endpoints |
| `meta:provision` | WhatsApp Business Calling SIP configuration |
| `webhooks:manage` | The application's webhook endpoints |
| `usage:read` | Channel usage and quotas |

## Errors

```json
{ "error": { "code": "insufficient_scope", "message": "this token lacks the webhooks:manage scope" }, "requestId": "…" }
```

| Status | Code | Meaning |
|---|---|---|
| 401 | `unauthenticated` / `invalid_token` | Missing, unknown or expired token (`WWW-Authenticate` explains which) |
| 403 | `insufficient_scope` | The token lacks the endpoint's scope |
| 404 | `not_found` | |
| 422 | `validation_failed` | `fields[]` lists the problems |
| 429 | `rate_limited` | Respect `Retry-After` |

Every response carries `X-Request-Id`. Quote it when reporting a problem.

## Tenant identity

The application's identity and its mapping (Bizenly application / agency / workstations, WAapi
account, WABA and phone number IDs) are bound to the credential. They are never taken from a request
body. See [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) and [WAAPI_INTEGRATION.md](WAAPI_INTEGRATION.md).
