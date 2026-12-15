# Bizenly Flutter example (code only, no app scaffold)

Shows how a Bizenly mobile app handles an incoming call without ever holding the controller's client secret.
Flow: the controller sends the `call.incoming` webhook to YOUR backend (see `../bizenly-backend-ts`), your backend sends a
push (FCM / APNs PushKit), the app shows the native call screen and, when the user accepts, asks YOUR backend
(`POST /calls/:id/answer`) which calls the controller. The app then joins with the answer's single-use join token.

- `lib/incoming_call.dart`: parse the push payload, ignore duplicates, answer/reject through your backend, request a WebRTC session.

The app authenticates to your backend with the user's own session token. Never put `BETAZEN_CLIENT_SECRET`, SIP trunk
details or webhook secrets in the app. For the full sample wiring (FCM, CallKit, media) see `../flutter_calling`.
