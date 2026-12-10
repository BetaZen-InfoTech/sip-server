import 'package:betazen_calling/src/push_payload.dart';
import 'package:flutter_test/flutter_test.dart';

const callId = '3f1c2a9e-5b7d-4c11-9a0e-2d6b8f4a7c10';
const va = '9b2e7c4a-1d3f-4e58-8a6b-0c5d7e9f1a23';

Map<String, dynamic> incoming({String? expires, Map<String, dynamic>? extra}) => {
      'type': 'bz.incoming_call',
      'v': '1',
      'callId': callId,
      'applicationId': 'app-1',
      'voiceAccountId': va,
      'from': '+919876543210',
      'did': '+911234567890',
      'expiresAt': expires ?? '2030-01-01T00:00:30.000Z',
      ...?extra,
    };

void main() {
  final now = DateTime.utc(2030, 1, 1);

  test('parses an incoming call push (FCM data, all strings)', () {
    final p = parsePush(incoming(), now: now);
    expect(p, isA<ParsedIncoming>());
    final push = (p as ParsedIncoming).push;
    expect(push.callId, callId);
    expect(push.from, '+919876543210');
    expect(push.did, '+911234567890');
    expect(push.isExpired(now), isFalse);
  });

  test('parses the APNs shape where the fields sit under "bz"', () {
    final p = parsePush({'aps': <String, dynamic>{}, 'bz': incoming()}, now: now);
    expect(p, isA<ParsedIncoming>());
  });

  test('rejects an expired push', () {
    expect(() => parsePush(incoming(expires: '2029-12-31T23:59:59Z'), now: now), throwsA(isA<PushRejected>()));
  });

  test('rejects malformed ids, missing fields and unknown types', () {
    expect(() => parsePush(incoming(extra: {'callId': 'not-a-uuid'})), throwsA(isA<PushRejected>()));
    final noFrom = incoming()..remove('from');
    expect(() => parsePush(noFrom), throwsA(isA<PushRejected>()));
    expect(() => parsePush({'type': 'bz.something_else'}), throwsA(isA<PushRejected>()));
    expect(() => parsePush(incoming(extra: {'v': '2'})), throwsA(isA<PushRejected>()));
  });

  test('parses a cancel push and a test push', () {
    final c = parsePush({'type': 'bz.call_cancelled', 'callId': callId, 'reason': 'answered_elsewhere'});
    expect((c as ParsedCancelled).push.reason, 'answered_elsewhere');
    expect(parsePush({'type': 'bz.test'}), isA<ParsedTest>());
  });
}
