# IVR and AI calling

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Create IVR flows, AI agents and translation sessions with your provider keys.

## Prerequisites

- AI provider API keys (you provide them).

## Where it runs

Panel pages: IVR, AI providers, AI agents, Translation.

## Steps

1. Add a provider and its key (confirm it is you). Without a key it shows BLOCKED.
2. Create and publish a flow or agent, then bind it to a number.
3. Place a test call.

## Expected result

The call is answered by the flow or agent.

## Validation button

The AI sessions page shows the session and its usage. See [AI_INTEGRATION.md](../AI_INTEGRATION.md).

## Common errors

| Error | What to do |
|---|---|
| The provider shows BLOCKED | Enter the key for the provider. |

## IVR nodes beyond menus (AI-01)

Build these on the IVR page, "Add a node". A failure of any of them goes to the node's "failure" target, so give every node a failure path.

| Node | What it does | Notes |
|---|---|---|
| Translated call | Rings one person and starts live voice translation when they answer. | Needs a published translator. |
| Conference | Rings up to 8 people at once; everyone who answers joins the caller in one conference. | Later answers still join while the ring time lasts. |
| Ring group (queue) | Rings up to 10 people at once; the first to answer takes the caller, the others stop ringing. | A voice account that rings by push is offered the call and the offer is withdrawn when someone else answers. |
| API tool | Sends a signed request to a webhook endpoint of the flow's application and keeps the returned values as variables. | Application flows only. The request is `POST` JSON with `X-BetaZen-Event: ivr.tool`, `X-BetaZen-Timestamp` and `X-BetaZen-Signature` (`v1=` HMAC-SHA256 of `<timestamp>.<body>` with the endpoint's signing secret, the same scheme as webhooks, so the same receiver code verifies it). The answer must be `{"variables": {"name": "value"}}`: only the names you declare, plain text up to 64 characters each, whole answer under 512 characters, answered within the node's time limit (1 to 10 s). Anything else counts as a failure. The endpoint must be public HTTPS; private and reserved addresses are refused (SSRF guard). Each call is audited (outcome only, never the values). Variables collected as sensitive are never sent. |
| Voicemail | Plays an optional greeting, then records the caller (up to 300 s, 10 s of silence or `#` ends it). | The result is a recording marked as voicemail (it follows the retention policy) and a `voicemail.ready` event with the recording id. Say in the greeting that the caller is being recorded. Works when the recording volume has free space. |
| Call-back request | Stores a request to call the caller back on the number they are calling from, after a delay. | Your application receives `callback.requested` and places the call itself (do-not-call and calling rules apply then). Hidden or internal numbers cannot be called back: the node takes its failure path. |

Blocked until you provide the input: speech input (needs a speech-to-text provider key under AI providers), WhatsApp and SMS message nodes (need the WAapi and carrier message contracts). They show as disabled in the builder and a flow that contains one cannot be published.

The simulator on the IVR page accepts "Tool / voicemail / call-back succeeds" and "fails" steps to try both paths without placing a call.

## Handover to a voice account that rings by push (AI-07)

When an AI agent hands over to a voice account, or an IVR node transfers to one, and that account takes calls by push (claim mode), the call is offered through the normal ring session instead of being dialled: your application gets `call.ringing` with `ring.handover: true`, the employee's phone shows the incoming call, and answering uses the same `/v1/calls/{id}/answer` and `X-BZ-Join` path as any ringing call. The caller hears hold music (AI handover) or ring tone (IVR transfer) meanwhile. If nobody answers before the ring time ends, or the account declines, the call follows the node's failure path (IVR) or the agent's "unavailable" ending (AI handover). Accounts in SIP mode are dialled to their registered devices as before and still fail with "not registered" when offline.

## Rollback

Unpublish the flow or roll back its version.

## Evidence to export

The session records.
