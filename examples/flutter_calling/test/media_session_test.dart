import 'package:betazen_calling/src/media_session.dart';
import 'package:flutter_test/flutter_test.dart';

const token = 'bzj_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/// Same shape as the MediaSession schema of the BetaZen OpenAPI document (answerCall / rejoinCall).
Map<String, dynamic> sample() => {
      'callId': '3f1c2a9e-5b7d-4c11-9a0e-2d6b8f4a7c10',
      'state': 'claimed',
      'join': {'token': token, 'header': 'X-BZ-Join', 'extension': 'bzjoin', 'expiresAt': '2030-01-01T00:00:20Z'},
      'sip': <String, dynamic>{'wssUrl': 'wss://sip-api.example.com/rtc/ws', 'domain': 'sip.example.com', 'username': 'va_001', 'extension': '2001', 'certificateTrusted': true},
      'iceServers': [
        {'urls': ['stun:turn.example.com:3478']},
        {'urls': ['turn:turn.example.com:3478?transport=udp', 'turn:turn.example.com:3478?transport=tcp'], 'username': '1893456000:va-1', 'credential': 'abc='},
      ],
      'iceTransportPolicy': 'all',
      'credentialsExpireAt': '2030-01-01T04:00:00Z',
    };

void main() {
  test('parses the MediaSession and builds the join target and header', () {
    final s = MediaSession.fromJson(sample());
    expect(s.joinTarget, 'sip:bzjoin@sip.example.com');
    expect(s.joinHeaderLine, 'X-BZ-Join: $token');
    expect(s.wssUrl, 'wss://sip-api.example.com/rtc/ws');
    expect(s.certificateTrusted, isTrue);
    expect(s.joinExpired(DateTime.utc(2030, 1, 1)), isFalse);
    expect(s.joinExpired(DateTime.utc(2030, 1, 1, 0, 0, 21)), isTrue);
  });

  test('turns ICE servers into one map per URL', () {
    final maps = MediaSession.fromJson(sample()).iceServers.expand((i) => i.toMaps()).toList();
    expect(maps, hasLength(3));
    expect(maps[1], {'urls': 'turn:turn.example.com:3478?transport=udp', 'username': '1893456000:va-1', 'credential': 'abc='});
    expect(maps[0].containsKey('username'), isFalse);
  });

  test('toString never prints the join token', () {
    expect(MediaSession.fromJson(sample()).toString(), isNot(contains(token)));
  });

  test('rejects a wrong token shape, header or policy', () {
    final bad = sample()..['join'] = {'token': 'nope', 'header': 'X-BZ-Join', 'extension': 'bzjoin', 'expiresAt': '2030-01-01T00:00:20Z'};
    expect(() => MediaSession.fromJson(bad), throwsA(isA<MediaSessionException>()));
    final badPolicy = sample()..['iceTransportPolicy'] = 'maybe';
    expect(() => MediaSession.fromJson(badPolicy), throwsA(isA<MediaSessionException>()));
    final missing = sample()..remove('sip');
    expect(() => MediaSession.fromJson(missing), throwsA(isA<MediaSessionException>()));
  });

  test('connects to the single-use WebSocket ticket URL when the server issued one', () {
    final j = sample()..['wsTicket'] = {'ticket': 'bzw_x', 'url': 'wss://sip-api.example.com/rtc/ws?bzt=bzw_x', 'expiresAt': '2030-01-01T00:01:00Z', 'ttlSeconds': 60};
    final s = MediaSession.fromJson(j);
    expect(s.wssUrl, 'wss://sip-api.example.com/rtc/ws?bzt=bzw_x');
    expect(s.wsTicketExpired(DateTime.utc(2030, 1, 1, 0, 0, 59)), isFalse);
    expect(s.wsTicketExpired(DateTime.utc(2030, 1, 1, 0, 1, 1)), isTrue);
    expect(s.toString(), isNot(contains('bzw_')));
    expect(MediaSession.fromJson(sample()).wsTicketExpired(DateTime.utc(2031)), isFalse);
  });

  test('accepts a null wssUrl (WebRTC not installed, plain SIP softphone)', () {
    final j = sample();
    (j['sip'] as Map<String, dynamic>)['wssUrl'] = null;
    expect(MediaSession.fromJson(j).wssUrl, isNull);
  });
}
