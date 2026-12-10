/// Parsing and validation of the data-only push messages the integrator's backend (or BetaZen direct push)
/// delivers. Payloads carry ids only: never a SIP password, API token or join token.
library;

final RegExp _uuid = RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');

class PushRejected implements Exception {
  PushRejected(this.reason);
  final String reason;
  @override
  String toString() => 'PushRejected($reason)';
}

class IncomingCallPush {
  const IncomingCallPush({
    required this.callId,
    required this.applicationId,
    required this.voiceAccountId,
    required this.from,
    required this.did,
    required this.expiresAt,
  });

  final String callId;
  final String applicationId;
  final String voiceAccountId;
  final String from;
  final String? did;
  final DateTime expiresAt;

  bool isExpired(DateTime now) => !expiresAt.isAfter(now);
}

class CallCancelledPush {
  const CallCancelledPush({required this.callId, required this.reason});
  final String callId;
  final String reason;
}

sealed class ParsedPush {
  const ParsedPush();
}

class ParsedIncoming extends ParsedPush {
  const ParsedIncoming(this.push);
  final IncomingCallPush push;
}

class ParsedCancelled extends ParsedPush {
  const ParsedCancelled(this.push);
  final CallCancelledPush push;
}

class ParsedTest extends ParsedPush {
  const ParsedTest();
}

String _str(Map<String, dynamic> m, String k) {
  final v = m[k];
  if (v is! String || v.isEmpty) throw PushRejected('missing_$k');
  return v;
}

/// Firebase and PushKit deliver every value as a string; this accepts any string-keyed map.
/// Throws [PushRejected] for anything malformed or (when [now] is given) already expired.
ParsedPush parsePush(Map<String, dynamic> raw, {DateTime? now}) {
  final data = raw['bz'] is Map ? Map<String, dynamic>.from(raw['bz'] as Map) : raw;
  final type = _str(data, 'type');
  if (data['v'] != null && data['v'].toString() != '1') throw PushRejected('unsupported_version');
  switch (type) {
    case 'bz.incoming_call':
      final callId = _str(data, 'callId');
      final va = _str(data, 'voiceAccountId');
      if (!_uuid.hasMatch(callId)) throw PushRejected('bad_callId');
      if (!_uuid.hasMatch(va)) throw PushRejected('bad_voiceAccountId');
      final expires = DateTime.tryParse(_str(data, 'expiresAt'));
      if (expires == null) throw PushRejected('bad_expiresAt');
      final p = IncomingCallPush(
        callId: callId.toLowerCase(),
        applicationId: _str(data, 'applicationId'),
        voiceAccountId: va.toLowerCase(),
        from: _str(data, 'from'),
        did: data['did'] is String && (data['did'] as String).isNotEmpty ? data['did'] as String : null,
        expiresAt: expires.toUtc(),
      );
      if (now != null && p.isExpired(now)) throw PushRejected('expired');
      return ParsedIncoming(p);
    case 'bz.call_cancelled':
      final callId = _str(data, 'callId');
      if (!_uuid.hasMatch(callId)) throw PushRejected('bad_callId');
      return ParsedCancelled(CallCancelledPush(callId: callId.toLowerCase(), reason: data['reason'] is String ? data['reason'] as String : 'unknown'));
    case 'bz.test':
      return const ParsedTest();
    default:
      throw PushRejected('unknown_type');
  }
}
