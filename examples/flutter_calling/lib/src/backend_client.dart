import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'media_session.dart';

class BackendException implements Exception {
  BackendException(this.status, this.code, this.message);
  final int status;
  final String code;
  final String message;
  bool get alreadyAnswered => status == 409 && code == 'already_answered';
  bool get ringNotActive => status == 409 && code == 'ring_not_active';
  @override
  String toString() => 'BackendException($status $code)';
}

class SipCredential {
  const SipCredential({required this.username, required this.password});
  final String username;
  final String password;
}

/// Client of the INTEGRATOR'S OWN backend, never of BetaZen directly. The backend holds the BetaZen client
/// secret, checks that this employee may answer, and calls BetaZen `/v1/calls/{id}/answer` for them.
class BackendClient {
  BackendClient({required this.baseUrl, required this.authToken, http.Client? client}) : _http = client ?? http.Client();

  final String baseUrl;
  final Future<String?> Function() authToken;
  final http.Client _http;

  Future<Map<String, dynamic>> _send(String method, String path, [Object? body]) async {
    final token = await authToken();
    final req = http.Request(method, Uri.parse('$baseUrl$path'))
      ..headers['Accept'] = 'application/json'
      ..headers['Content-Type'] = 'application/json';
    if (token != null) req.headers['Authorization'] = 'Bearer $token';
    if (body != null) req.body = jsonEncode(body);
    final res = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 15)));
    Map<String, dynamic> json = {};
    try {
      final d = res.body.isEmpty ? null : jsonDecode(res.body);
      if (d is Map<String, dynamic>) json = d;
    } on FormatException {
      /* not JSON */
    }
    if (res.statusCode >= 400) {
      final err = json['error'];
      final e = err is Map<String, dynamic> ? err : json;
      throw BackendException(res.statusCode, '${e['code'] ?? 'http_${res.statusCode}'}', '${e['message'] ?? 'Request failed'}');
    }
    return json;
  }

  /// Registers this installation for incoming-call notifications.
  Future<void> registerDevice({
    required String installationId,
    required String platform,
    required String pushKind,
    String? pushToken,
    String? pushEnvironment,
    String? label,
  }) =>
      _send('POST', '/devices/register', {
        'installationId': installationId,
        'platform': platform,
        'push': {'kind': pushKind, 'token': ?pushToken, 'environment': ?pushEnvironment},
        'label': ?label,
      });

  /// The employee accepted: the backend claims the call at BetaZen and returns the MediaSession.
  Future<MediaSession> accept(String callId, {String? deviceId}) async =>
      MediaSession.fromJson(await _send('POST', '/calls/$callId/accept', {'deviceId': ?deviceId}));

  Future<MediaSession> rejoin(String callId, {String? deviceId}) async =>
      MediaSession.fromJson(await _send('POST', '/calls/$callId/rejoin', {'deviceId': ?deviceId}));

  Future<void> decline(String callId, {String reason = 'declined'}) => _send('POST', '/calls/$callId/decline', {'reason': reason});

  /// The voice account's SIP credential, delivered over the app's own authenticated channel. Keep it in
  /// the Keychain/Keystore (flutter_secure_storage), never in preferences or logs.
  Future<SipCredential> sipCredential() async {
    final j = await _send('GET', '/me/sip-credential');
    final u = j['username'];
    final p = j['password'];
    if (u is! String || p is! String) throw BackendException(502, 'bad_credential', 'The backend returned an unexpected credential');
    return SipCredential(username: u, password: p);
  }

  void close() => _http.close();
}
