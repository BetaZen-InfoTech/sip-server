import 'dart:convert';

import 'package:crypto/crypto.dart';

class WebhookVerificationException implements Exception {
  /// One of: missing_header, bad_timestamp, stale_timestamp, bad_signature, bad_body, no_secret.
  final String reason;
  final String message;
  WebhookVerificationException(this.reason, this.message);
  @override
  String toString() => 'WebhookVerificationException($reason): $message';
}

/// `v1=` + hex HMAC-SHA256(secret, "$timestamp.$rawBody"), exactly what the server sends.
String signWebhook(String secret, int timestamp, String rawBody) {
  final mac = Hmac(sha256, utf8.encode(secret));
  return 'v1=${mac.convert(utf8.encode('$timestamp.$rawBody'))}';
}

bool _constantTimeEquals(String a, String b) {
  final x = utf8.encode(a);
  final y = utf8.encode(b);
  if (x.length != y.length) return false;
  var diff = 0;
  for (var i = 0; i < x.length; i++) {
    diff |= x[i] ^ y[i];
  }
  return diff == 0;
}

String? _header(Map<String, String> headers, String name) {
  for (final e in headers.entries) {
    if (e.key.toLowerCase() == name) return e.value;
  }
  return null;
}

/// Verifies X-BetaZen-Signature and X-BetaZen-Signature-Previous against every secret in constant time
/// and rejects timestamps outside [toleranceSec]. Returns the parsed JSON envelope.
/// [rawBody] must be the exact received text, not re-serialised JSON.
/// Envelope keys: eventId, event, timestamp, schemaVersion, sequence, applicationId, tenantId, data and, since 0.9.0, the
/// optional workstationId, agencyId, resource {type, id, version} and correlationId (absent when not set).
Map<String, dynamic> verifyWebhook({
  required String rawBody,
  required Map<String, String> headers,
  required List<String> secrets,
  int toleranceSec = 300,
  DateTime? now,
}) {
  // An empty secret (an unset environment variable, usually) would accept a signature anyone can compute.
  if (secrets.isEmpty || secrets.any((s) => s.isEmpty)) throw WebhookVerificationException('no_secret', 'no signing secret given, or one of them is empty');
  final ts = _header(headers, 'x-betazen-timestamp');
  final current = _header(headers, 'x-betazen-signature');
  final previous = _header(headers, 'x-betazen-signature-previous');
  if (ts == null || current == null) throw WebhookVerificationException('missing_header', 'signature or timestamp header missing');
  if (!RegExp(r'^\d{9,12}$').hasMatch(ts)) throw WebhookVerificationException('bad_timestamp', 'timestamp header is not a Unix time in seconds');
  final nowSec = (now ?? DateTime.now()).millisecondsSinceEpoch ~/ 1000;
  if ((nowSec - int.parse(ts)).abs() > toleranceSec) throw WebhookVerificationException('stale_timestamp', 'timestamp outside the allowed window');
  final offered = [current, if (previous != null) previous];
  var ok = false;
  for (final secret in secrets) {
    final expected = signWebhook(secret, int.parse(ts), rawBody);
    for (final o in offered) {
      if (_constantTimeEquals(expected, o)) ok = true;
    }
  }
  if (!ok) throw WebhookVerificationException('bad_signature', 'signature does not match');
  try {
    return jsonDecode(rawBody) as Map<String, dynamic>;
  } catch (_) {
    throw WebhookVerificationException('bad_body', 'body is not a JSON object');
  }
}
