import 'dart:async';

import 'package:betazen_calling/src/backend_client.dart';
import 'package:betazen_calling/src/call_controller.dart';
import 'package:betazen_calling/src/media_session.dart';
import 'package:betazen_calling/src/push_payload.dart';
import 'package:flutter_test/flutter_test.dart';

const id1 = '3f1c2a9e-5b7d-4c11-9a0e-2d6b8f4a7c10';
const id2 = '4a2d3b0f-6c8e-4d22-8b1f-3e7c9a5b8d21';
const va = '9b2e7c4a-1d3f-4e58-8a6b-0c5d7e9f1a23';
final fixedNow = DateTime.utc(2030, 1, 1);

Map<String, dynamic> pushFor(String callId, {int ttlSeconds = 30}) => {
      'type': 'bz.incoming_call',
      'callId': callId,
      'applicationId': 'app-1',
      'voiceAccountId': va,
      'from': '+91999',
      'expiresAt': fixedNow.add(Duration(seconds: ttlSeconds)).toIso8601String(),
    };

MediaSession session(String callId, {String joinExpires = '2030-01-01T00:00:20Z'}) => MediaSession.fromJson({
      'callId': callId,
      'state': 'claimed',
      'join': {'token': 'bzj_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'header': 'X-BZ-Join', 'extension': 'bzjoin', 'expiresAt': joinExpires},
      'sip': {'wssUrl': 'wss://h/rtc/ws', 'domain': 'd', 'username': 'u', 'extension': '2001', 'certificateTrusted': true},
      'iceServers': <dynamic>[],
      'iceTransportPolicy': 'all',
      'credentialsExpireAt': '2030-01-01T04:00:00Z',
    });

class FakeBackend implements BackendClient {
  final calls = <String>[];
  Object? acceptError;
  Object? rejoinError;
  @override
  String get baseUrl => 'x';
  @override
  Future<String?> Function() get authToken => () async => null;
  @override
  Future<MediaSession> accept(String callId, {String? deviceId}) async {
    calls.add('accept:$callId');
    if (acceptError != null) throw acceptError!;
    return session(callId);
  }

  @override
  Future<MediaSession> rejoin(String callId, {String? deviceId}) async {
    calls.add('rejoin:$callId');
    if (rejoinError != null) throw rejoinError!;
    return session(callId);
  }

  @override
  Future<void> decline(String callId, {String reason = 'declined'}) async => calls.add('decline:$callId:$reason');
  @override
  Future<SipCredential> sipCredential() async => const SipCredential(username: 'u', password: 'p');
  @override
  Future<void> registerDevice({required String installationId, required String platform, required String pushKind, String? pushToken, String? pushEnvironment, String? label}) async {}
  @override
  void close() {}
}

class FakeTransport implements JoinTransport {
  final lostCtl = StreamController<bool>.broadcast();
  int joins = 0;
  bool failJoin = false;
  @override
  Stream<bool> get lost => lostCtl.stream;
  @override
  Future<void> join(MediaSession s, SipCredential c) async {
    joins++;
    if (failJoin) throw StateError('refused');
  }

  @override
  Future<void> hangup() async {}
}

class FakeUi implements CallUi {
  final events = <String>[];
  @override
  Future<void> showIncoming(IncomingCallPush push) async => events.add('show:${push.callId}');
  @override
  Future<void> end(String callId) async => events.add('end:$callId');
  @override
  Future<void> setConnected(String callId) async => events.add('connected:$callId');
}

void main() {
  late FakeBackend backend;
  late FakeTransport transport;
  late FakeUi ui;
  late CallController c;

  setUp(() {
    backend = FakeBackend();
    transport = FakeTransport();
    ui = FakeUi();
    c = CallController(backend: backend, transport: transport, ui: ui, credential: () async => const SipCredential(username: 'u', password: 'p'), now: () => fixedNow);
  });
  tearDown(() => c.dispose());

  test('ring, accept and join: idle to ringing to active', () async {
    expect(await c.onPush(pushFor(id1)), isTrue);
    expect(c.snapshot.phase, CallPhase.ringing);
    await c.accept();
    expect(c.snapshot.phase, CallPhase.active);
    expect(backend.calls, ['accept:$id1']);
    expect(transport.joins, 1);
    expect(ui.events, ['show:$id1', 'connected:$id1']);
  });

  test('a duplicate push for the same call does not ring twice', () async {
    expect(await c.onPush(pushFor(id1)), isTrue);
    expect(await c.onPush(pushFor(id1)), isFalse);
    expect(ui.events.where((e) => e.startsWith('show')), hasLength(1));
  });

  test('a second call while busy is declined as busy', () async {
    await c.onPush(pushFor(id1));
    expect(await c.onPush(pushFor(id2)), isFalse);
    await Future<void>.delayed(Duration.zero);
    expect(backend.calls, contains('decline:$id2:busy'));
    expect(c.snapshot.callId, id1);
  });

  test('expired and malformed pushes are ignored', () async {
    expect(await c.onPush(pushFor(id1, ttlSeconds: -5)), isFalse);
    expect(await c.onPush({'type': 'bz.incoming_call'}), isFalse);
    expect(c.snapshot.phase, CallPhase.idle);
    expect(ui.events, isEmpty);
  });

  test('a cancel push ends only the ringing call it names', () async {
    await c.onPush(pushFor(id1));
    await c.onPush({'type': 'bz.call_cancelled', 'callId': id2, 'reason': 'caller_hangup'});
    expect(c.snapshot.phase, CallPhase.ringing);
    await c.onPush({'type': 'bz.call_cancelled', 'callId': id1, 'reason': 'answered_elsewhere'});
    expect(c.snapshot.phase, CallPhase.ended);
    expect(c.snapshot.reason, EndReason.answeredElsewhere);
    expect(ui.events.last, 'end:$id1');
  });

  test('losing the claim race (409 already_answered) ends the call quietly', () async {
    backend.acceptError = BackendException(409, 'already_answered', 'taken');
    await c.onPush(pushFor(id1));
    await c.accept();
    expect(c.snapshot.phase, CallPhase.ended);
    expect(c.snapshot.reason, EndReason.answeredElsewhere);
    expect(transport.joins, 0);
  });

  test('a refused join fails the call and clears the native screen', () async {
    transport.failJoin = true;
    await c.onPush(pushFor(id1));
    await c.accept();
    expect(c.snapshot.reason, EndReason.failed);
    expect(ui.events.last, 'end:$id1');
  });

  test('an expired join token is not used', () async {
    final custom = CallController(
      backend: backend,
      transport: transport,
      ui: ui,
      credential: () async => const SipCredential(username: 'u', password: 'p'),
      now: () => DateTime.utc(2030, 1, 1, 0, 0, 25), // past join expiry (…:20) but before the ring expiry we set below
    );
    addTearDown(custom.dispose);
    await custom.onPush({...pushFor(id1), 'expiresAt': '2030-01-01T00:10:00Z'});
    await custom.accept();
    expect(custom.snapshot.reason, EndReason.expired);
    expect(transport.joins, 0);
  });

  test('decline tells the backend and ends the call', () async {
    await c.onPush(pushFor(id1));
    await c.decline();
    await Future<void>.delayed(Duration.zero);
    expect(backend.calls, ['decline:$id1:declined']);
    expect(c.snapshot.reason, EndReason.declined);
  });

  test('a ringing call that passes its expiry ends as missed', () async {
    await c.onPush(pushFor(id1, ttlSeconds: 0) // expiresAt == now: rejected as expired
      ..['expiresAt'] = fixedNow.add(const Duration(milliseconds: 30)).toIso8601String());
    expect(c.snapshot.phase, CallPhase.ringing);
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(c.snapshot.phase, CallPhase.ended);
    expect(c.snapshot.reason, EndReason.missed);
  });

  test('transport loss re-joins once, a second loss ends the call', () async {
    await c.onPush(pushFor(id1));
    await c.accept();
    transport.lostCtl.add(true);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(backend.calls, ['accept:$id1', 'rejoin:$id1']);
    expect(c.snapshot.phase, CallPhase.active);
    transport.lostCtl.add(true);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(c.snapshot.phase, CallPhase.ended);
    expect(backend.calls.where((e) => e.startsWith('rejoin')), hasLength(1));
  });

  test('the remote side ending the call finishes it without a rejoin', () async {
    await c.onPush(pushFor(id1));
    await c.accept();
    transport.lostCtl.add(false);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(c.snapshot.phase, CallPhase.ended);
    expect(backend.calls.where((e) => e.startsWith('rejoin')), isEmpty);
  });
}
