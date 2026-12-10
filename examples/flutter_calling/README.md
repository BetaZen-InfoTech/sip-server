# BetaZen calling sample (Flutter)

A **sample**, not a product. It shows how a mobile app takes an incoming call from the BetaZen SIP Controller. Read `docs/MOBILE_CALLING_INTEGRATION.md` first; this app implements the device side of that guide.

The app talks only to **your own backend** (`APP_BACKEND_URL`), never to BetaZen directly and never with the BetaZen client secret. Your backend uses these routes (you build them): `POST /devices/register`, `POST /calls/{id}/accept` (returns the BetaZen `MediaSession` JSON as is), `POST /calls/{id}/decline`, `POST /calls/{id}/rejoin`, `GET /me/sip-credential`.

## What is where

| File | Purpose |
|---|---|
| `lib/src/push_payload.dart` | Parses and validates the `bz.incoming_call`, `bz.call_cancelled` and `bz.test` pushes; rejects malformed or expired ones |
| `lib/src/media_session.dart` | The `MediaSession` returned by `answerCall`; builds `sip:bzjoin@<domain>` and the `X-BZ-Join` header; never prints the token |
| `lib/src/call_controller.dart` | One-call state machine: dedupe by call id, busy decline, expiry, cancel, claim race (`already_answered`), one rejoin after a transport loss |
| `lib/src/sip_join.dart` | `sip_ua` join over WSS: no REGISTER, one INVITE with the header, ICE servers and policy from the session |
| `lib/src/callkit.dart` | Native incoming-call screen (`flutter_callkit_incoming`) |
| `lib/src/backend_client.dart` | Client of your own backend |
| `android/app/src/main/AndroidManifest.xml`, `ios/Runner/Info.plist`, `ios/Runner/AppDelegate.swift` | Permissions, background modes, PushKit to CallKit report |

## Configuration (build-time, nothing secret is committed)

```bash
flutter run \
  --dart-define=APP_BACKEND_URL=https://backend.example.com \
  --dart-define=APP_DEMO_AUTH_TOKEN=<development token of your backend> \
  --dart-define=FIREBASE_API_KEY=... --dart-define=FIREBASE_APP_ID=... \
  --dart-define=FIREBASE_MESSAGING_SENDER_ID=... --dart-define=FIREBASE_PROJECT_ID=...
```

No `google-services.json` or `GoogleService-Info.plist` is committed. Without the Firebase defines the app starts and says that no push can arrive.

## What was actually run (on the build machine, Windows)

| Check | Result |
|---|---|
| `flutter pub get` | OK |
| `flutter analyze` | 0 issues |
| `flutter test` | 22 tests pass: push parsing, MediaSession shape, call controller with fakes |
| `flutter build apk --debug` | **Not completed here.** A first attempt was killed by a 280 s time limit (the Gradle daemon disappeared). A second attempt was still compiling when this README was written, so no APK exists and nothing is claimed about it. If it fails for unaccepted Android SDK licenses, run `flutter doctor --android-licenses` yourself; the licenses were deliberately not accepted for you. |
| iOS build | **Not possible on Windows** (needs macOS and Xcode). `AppDelegate.swift` was written from the plugin documentation and has never been compiled. |
| Run on a phone, real push, real call | **Not done.** Needs your Firebase project, an Apple Developer team with a VoIP-enabled bundle id and `.p8` key, and physical devices |

The tests prove the app's decision logic only. They do not touch SIP, CallKit, Firebase or audio.

## Known gaps in the sample

- The Android background handler (`firebaseBackgroundHandler`) creates its own controller; a real app shares state between the isolate that shows the call screen and the UI, and starts a foreground service of type `phoneCall` during the call.
- iOS registers no VoIP token with your backend in `main.dart`: read it with `FlutterCallkitIncoming.getDevicePushTokenVoIP()` and register it as `apns_voip` with your environment and topic.
- Microphone permission is not requested at runtime (add `permission_handler`).
- `FirebaseMessaging.getToken` is deprecated in the pinned version; one `ignore` marks the place to update.
- The SIP credential is fetched on first use and kept in `flutter_secure_storage`; rotating it on the server requires clearing it in the app.
