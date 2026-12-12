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

## Rollback

Unpublish the flow or roll back its version.

## Evidence to export

The session records.
