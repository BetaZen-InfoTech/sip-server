# WAapi integration

WAapi uses this server as an API client, in the same way as Bizenly (see
[API_DOCUMENTATION.md](API_DOCUMENTATION.md)).

## Two kinds of WhatsApp connection: only one can call

| Connection | What it is | Calls through this server |
|---|---|---|
| **QR session** | A WhatsApp account linked by scanning a QR code (a web/multi-device session) | **No.** It is messaging only, and there is no official calling interface. |
| **Official Cloud API** | A number registered on the WhatsApp Business Platform (WABA + phone number ID) | **Yes**, through WhatsApp Business Calling with SIP. See [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). |

The admin panel records which one each WAapi account uses, and does not offer calling for QR
sessions.

## Register

1. Applications → New application → kind **WAapi**.
2. Mapping: **WAapi account ID** and **connection type**. For an official number also enter the
   **WABA ID** and the **phone number ID** (WhatsApp Manager → Phone numbers). Both are required for
   the official type.
3. Default scopes: `calls:read calls:write calls:control numbers:read sip:endpoints meta:provision
   usage:read`.
4. Create a credential and store it in WAapi's backend configuration. Add a webhook to WAapi's
   backend, send a test, then activate.

## Calling on an official number

Also create a **WhatsApp Business Calling (Meta)** application for the number, or use the
`meta:provision` scope from WAapi once that endpoint exists. Then follow
[META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). Meta's call permission rules apply to
business-initiated calls, and this server enforces them. Do not advertise outbound WhatsApp calling
until the number's permissions and the destination country are confirmed.
