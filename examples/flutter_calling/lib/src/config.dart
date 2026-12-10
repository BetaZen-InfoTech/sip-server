/// Build-time configuration (`--dart-define=NAME=value`). Nothing secret is compiled in.
///
/// The app talks only to the integrator's own backend (APP_BACKEND_URL). That backend holds the BetaZen
/// client secret and calls the BetaZen /v1 API. Firebase options come from dart-defines so no
/// google-services.json or GoogleService-Info.plist has to be committed.
class AppConfig {
  const AppConfig._();

  static const backendUrl = String.fromEnvironment('APP_BACKEND_URL');

  /// A demo bearer token for the integrator backend. A real app obtains its own session token by signing the
  /// employee in; this define only lets the sample talk to a development backend.
  static const demoAuthToken = String.fromEnvironment('APP_DEMO_AUTH_TOKEN');

  static const firebaseApiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const firebaseAppId = String.fromEnvironment('FIREBASE_APP_ID');
  static const firebaseSenderId = String.fromEnvironment('FIREBASE_MESSAGING_SENDER_ID');
  static const firebaseProjectId = String.fromEnvironment('FIREBASE_PROJECT_ID');

  static bool get hasBackend => backendUrl.isNotEmpty;

  static bool get hasFirebase =>
      firebaseApiKey.isNotEmpty && firebaseAppId.isNotEmpty && firebaseSenderId.isNotEmpty && firebaseProjectId.isNotEmpty;
}
