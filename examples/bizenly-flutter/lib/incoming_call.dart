import 'dart:convert';

import 'package:http/http.dart' as http;

/// What your backend puts into the push `data` (derived from the `call.incoming` webhook; no secrets).
class IncomingCallPush {
  final String callId;
  final String from;
  final String? workstationId;
  IncomingCallPush(this.callId, this.from, this.workstationId);

  static IncomingCallPush? tryParse(Map<String, dynamic> data) {
    final id = data['callId'];
    if (id is! String || id.isEmpty) return null;
    return IncomingCallPush(id, (data['from'] ?? '').toString(), data['workstationId'] as String?);
  }
}

class MediaJoin {
  final Map<String, dynamic> raw;
  MediaJoin(this.raw);
}

/// Talks to YOUR backend with the user's session token, never to the controller directly.
class CallApi {
  final Uri backend;
  final Future<String> Function() sessionToken;
  CallApi(this.backend, this.sessionToken);
  final _handled = <String>{};

  /// A push can be delivered twice: handle one call id once.
  bool firstTime(IncomingCallPush p) => _handled.add(p.callId);

  Future<Map<String, dynamic>> _post(String path) async {
    final res = await http.post(backend.resolve(path), headers: {'authorization': 'Bearer ${await sessionToken()}', 'content-type': 'application/json'}, body: '{}');
    if (res.statusCode == 409) throw StateError('call already answered elsewhere or ended');
    if (res.statusCode < 200 || res.statusCode >= 300) throw StateError('backend answered ${res.statusCode}');
    return jsonDecode(res.body) as Map<String, dynamic>;
  }

  /// The user accepted on the native screen. The result holds the single-use join token: use it once, do not store it.
  Future<MediaJoin> answer(IncomingCallPush p) async => MediaJoin(await _post('/calls/${Uri.encodeComponent(p.callId)}/answer'));
  Future<void> reject(IncomingCallPush p) async => _post('/calls/${Uri.encodeComponent(p.callId)}/reject');
  /// Short-lived ICE servers and TURN credentials for the WebRTC leg.
  Future<Map<String, dynamic>> webrtcSession(IncomingCallPush p) => _post('/calls/${Uri.encodeComponent(p.callId)}/webrtc-session');
}
