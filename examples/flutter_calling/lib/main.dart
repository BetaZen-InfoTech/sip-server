import 'dart:async';
import 'dart:io';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'src/backend_client.dart';
import 'src/call_controller.dart';
import 'src/callkit.dart';
import 'src/config.dart';
import 'src/sip_join.dart';

/// Background/terminated Android pushes arrive here (a separate isolate). A real app also shows the incoming
/// call screen from here; the sample keeps the wiring in one place, see README.md.
@pragma('vm:entry-point')
Future<void> firebaseBackgroundHandler(RemoteMessage message) async {
  if (!AppConfig.hasFirebase) return;
  await Firebase.initializeApp(options: _firebaseOptions());
  final ui = CallKitUi();
  final controller = _newController(ui);
  await controller.onPush(Map<String, dynamic>.from(message.data));
}

FirebaseOptions _firebaseOptions() => const FirebaseOptions(
      apiKey: AppConfig.firebaseApiKey,
      appId: AppConfig.firebaseAppId,
      messagingSenderId: AppConfig.firebaseSenderId,
      projectId: AppConfig.firebaseProjectId,
    );

const _storage = FlutterSecureStorage();

CallController _newController(CallKitUi ui) {
  final backend = BackendClient(baseUrl: AppConfig.backendUrl, authToken: () async => AppConfig.demoAuthToken.isEmpty ? null : AppConfig.demoAuthToken);
  return CallController(
    backend: backend,
    transport: SipJoin(),
    ui: ui,
    // Delivered once by the integrator backend, kept in the Keychain/Keystore, never in preferences or logs.
    credential: () async {
      final u = await _storage.read(key: 'sip_username');
      final p = await _storage.read(key: 'sip_password');
      if (u != null && p != null) return SipCredential(username: u, password: p);
      final c = await backend.sipCredential();
      await _storage.write(key: 'sip_username', value: c.username);
      await _storage.write(key: 'sip_password', value: c.password);
      return c;
    },
  );
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  CallController? controller;
  String status;
  if (!AppConfig.hasBackend) {
    status = 'Not configured: build with --dart-define=APP_BACKEND_URL=https://your-backend (see README).';
  } else if (!AppConfig.hasFirebase) {
    status = 'Firebase is not configured (FIREBASE_* dart-defines), so no push can arrive. The call logic still runs.';
  } else {
    await Firebase.initializeApp(options: _firebaseOptions());
    FirebaseMessaging.onBackgroundMessage(firebaseBackgroundHandler);
    status = 'Waiting for incoming calls.';
  }
  if (AppConfig.hasBackend) {
    final ui = CallKitUi();
    controller = _newController(ui);
    CallKitUi.listen(controller);
    if (AppConfig.hasFirebase) {
      FirebaseMessaging.onMessage.listen((m) => controller!.onPush(Map<String, dynamic>.from(m.data)));
      unawaited(_registerDevice(controller));
    }
  }
  runApp(SampleApp(controller: controller, status: status));
}

Future<void> _registerDevice(CallController controller) async {
  // ignore: deprecated_member_use -- firebase_messaging 17 deprecates getToken in favour of register()/onRegistered; update when adopting that API.
  final token = await FirebaseMessaging.instance.getToken();
  if (token == null) return;
  var id = await _storage.read(key: 'installation_id');
  if (id == null) {
    id = 'inst-${DateTime.now().microsecondsSinceEpoch}-${Platform.operatingSystem}';
    await _storage.write(key: 'installation_id', value: id);
  }
  final backend = BackendClient(baseUrl: AppConfig.backendUrl, authToken: () async => AppConfig.demoAuthToken.isEmpty ? null : AppConfig.demoAuthToken);
  // iOS would register the PushKit VoIP token (apns_voip) instead; see README.
  await backend.registerDevice(installationId: id, platform: Platform.isIOS ? 'ios' : 'android', pushKind: Platform.isIOS ? 'none' : 'fcm', pushToken: Platform.isIOS ? null : token);
}

class SampleApp extends StatelessWidget {
  const SampleApp({super.key, required this.controller, required this.status});
  final CallController? controller;
  final String status;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'BetaZen calling sample',
      home: Scaffold(
        appBar: AppBar(title: const Text('BetaZen calling sample')),
        body: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(status),
            const SizedBox(height: 16),
            if (controller != null)
              StreamBuilder<CallSnapshot>(
                stream: controller!.changes,
                initialData: controller!.snapshot,
                builder: (context, snap) => Text('Call: ${snap.data!.phase.name}${snap.data!.reason == EndReason.none ? '' : ' (${snap.data!.reason.name})'}'),
              ),
          ]),
        ),
      ),
    );
  }
}
