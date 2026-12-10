import 'package:flutter_callkit_incoming/entities/entities.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';

import 'call_controller.dart';
import 'push_payload.dart';

/// The native incoming-call screen through `flutter_callkit_incoming`: CallKit on iOS, a full-screen
/// incoming-call notification on Android (which needs the full-screen-intent permission on Android 14+).
class CallKitUi implements CallUi {
  @override
  Future<void> showIncoming(IncomingCallPush push) {
    final ringMs = push.expiresAt.difference(DateTime.now().toUtc()).inMilliseconds.clamp(1000, 120000);
    return FlutterCallkitIncoming.showCallkitIncoming(CallKitParams(
      id: push.callId,
      nameCaller: push.from,
      appName: 'BetaZen sample',
      handle: push.from,
      type: 0,
      duration: ringMs,
      extra: <String, dynamic>{'applicationId': push.applicationId, 'voiceAccountId': push.voiceAccountId},
      android: const AndroidParams(isCustomNotification: true, isShowFullLockedScreen: true),
      ios: const IOSParams(handleType: 'generic', supportsVideo: false, audioSessionMode: 'voiceChat'),
    ));
  }

  @override
  Future<void> end(String callId) => FlutterCallkitIncoming.endCall(callId);

  @override
  Future<void> setConnected(String callId) => FlutterCallkitIncoming.setCallConnected(callId);

  /// Wires native accept/decline/end taps to the controller.
  static void listen(CallController controller) {
    FlutterCallkitIncoming.onEvent.listen((event) {
      switch (event) {
        case CallEventActionCallAccept():
          controller.accept();
        case CallEventActionCallDecline():
          controller.decline();
        case CallEventActionCallEnded():
          controller.hangup();
        default:
          break;
      }
    });
  }
}
