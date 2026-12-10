# betazen_sip (Dart)

Client for the BetaZen SIP Controller public API (`/v1`). Pure Dart (`dart:io`), one dependency (`crypto`).
Models in `lib/src/models.g.dart` are generated from `/v1/openapi.json` by `scripts/gen-sdk.sh`; do not edit them by hand.

```dart
final api = BetaZenClient(baseUrl: 'https://sip-api.example.com', clientId: id, clientSecret: secret);
final account = await api.createVoiceAccount(const CreateVoiceAccountRequest(tenantId: 't', displayName: 'Asha'));
// account.sip.password is shown once; store it in your own secret store.
final call = await api.createCall(CreateCallRequest(voiceAccountId: account.id, destination: '+911234567890'));
```

Features: client-credentials token cache (refresh 60 s before expiry), automatic `Idempotency-Key` on POSTs (reused by retries),
retry of 429/503 (twice, honouring `Retry-After`), `verifyWebhook` (HMAC, rotation header, replay window), `EventsConnection`
(WebSocket stream with cursor resume). Tests: `dart pub get && dart test`.
