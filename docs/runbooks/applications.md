# Applications

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Register an application (Bizenly, WAapi or your own) with scoped access, never with server access.

## Prerequisites

- A name and a webhook URL for the application.

## Where it runs

Panel page: Applications.

## Steps

1. Create the application and copy the client credentials (shown once).
2. Create a tenant and a voice account, allocate a number, register the webhook endpoint.
3. Test the webhook delivery on the Webhooks tab.

## Expected result

The application can call /v1 with its token and receives signed webhooks.

## Validation button

The webhook delivery log and the usage tab. See [WEBHOOK_DOCUMENTATION.md](../WEBHOOK_DOCUMENTATION.md) and [API_DOCUMENTATION.md](../API_DOCUMENTATION.md).

## Common errors

| Error | What to do |
|---|---|
| A webhook is failing | The delivery log shows the response; fix the receiver and replay. |

## Rollback

Rotate or revoke the credentials on the application page.

## Evidence to export

Usage and delivery logs. Real Bizenly and WAapi backends are BLOCKED until their contracts are provided.
