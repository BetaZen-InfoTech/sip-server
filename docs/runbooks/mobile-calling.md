# Mobile incoming calls

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Connect the mobile app so employees get a native incoming call screen.

## Prerequisites

- Firebase (Android) and Apple push credentials owned by the app (you provide them).

## Where it runs

Panel page: WebRTC & Devices, and the app.

## Steps

1. Enable WebRTC and check the probes.
2. Register devices from the app.
3. Place a test call and answer on the phone.

## Expected result

The phone rings and the first accept wins.

## Validation button

The ring session list. See [MOBILE_CALLING_INTEGRATION.md](../MOBILE_CALLING_INTEGRATION.md).

## Common errors

| Error | What to do |
|---|---|
| No push arrives | Push credentials are missing; this is BLOCKED until you provide them. |

## Rollback

Disable WebRTC on the page.

## Evidence to export

The ring session history.
