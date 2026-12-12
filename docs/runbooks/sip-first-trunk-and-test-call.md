# First trunk and test call

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Configure a carrier trunk and a number and place a first test call.

## Prerequisites

- Operator data: trunk host, credentials or allowed IPs, and a number (the controller cannot create these).
- Your own SIP phone or softphone as an endpoint.

## Where it runs

Panel page: SIP, then your phone.

## Steps

1. Create an endpoint for your phone and register it.
2. Create the trunk with the operator data and the DID.
3. Preview and Apply the configuration.
4. Place an outbound call and an inbound call.

## Expected result

The trunk shows online and a test call has audio both ways.

## Validation button

Setup Center step 10 and the Diagnostics SIP tests.

## Common errors

| Error | What to do |
|---|---|
| The trunk is offline | Check that the operator allows your public IP and that the credentials are right. See [SIP_TRUNK_SETUP.md](../SIP_TRUNK_SETUP.md). |

## Rollback

SIP page > configuration history > roll back to the previous revision.

## Evidence to export

The configuration revision and the CDR of the test call. Live carrier calls stay BLOCKED until you have a trunk.
