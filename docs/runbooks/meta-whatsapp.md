# Meta WhatsApp Business Calling

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Prepare official WhatsApp Business Calling. This stays BLOCKED until Meta approves your account.

## Prerequisites

- An eligible Meta business account and calling permission (Meta side).

## Where it runs

Meta Business tools, then the panel.

## Steps

1. Follow [META_WHATSAPP_SETUP.md](../META_WHATSAPP_SETUP.md). Check the current Meta documentation for the settings; this controller does not guess them.

## Expected result

Not available until Meta approval and credentials exist.

## Validation button

Setup Center step 12 shows the status honestly.

## Common errors

| Error | What to do |
|---|---|
| Not installed yet | The wizard reports "not installed yet" for a part whose installer stage has not run (for example the sip-meta certificate); run the upgrade or issue the certificate from the panel. |

## Rollback

Not applicable.

## Evidence to export

Your Meta approval records.
