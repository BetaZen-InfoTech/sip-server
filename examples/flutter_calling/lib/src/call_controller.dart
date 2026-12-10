import 'dart:async';

import 'backend_client.dart';
import 'media_session.dart';
import 'push_payload.dart';

enum CallPhase { idle, ringing, accepting, connecting, active, ended }

enum EndReason { none, declined, missed, cancelled, answeredElsewhere, failed, hungUp, expired }

/// The signalling and media leg to BetaZen (SIP over WSS with the join token). Implemented by `SipJoin`.
abstract class JoinTransport {
  /// Completes when the call is bridged; throws when it cannot be established.
  Future<void> join(MediaSession session, SipCredential credential);

  /// Emits `true` when an established call lost its transport, `false` when the remote side ended it.
  Stream<bool> get lost;
  Future<void> hangup();
}

/// The native incoming-call screen (CallKit on iOS, a full-screen notification on Android).
abstract class CallUi {
  Future<void> showIncoming(IncomingCallPush push);
  Future<void> end(String callId);
  Future<void> setConnected(String callId);
}

class CallSnapshot {
  const CallSnapshot(this.phase, {this.callId, this.reason = EndReason.none});
  final CallPhase phase;
  final String? callId;
  final EndReason reason;
}

/// One call at a time. Rules it enforces:
/// - a push for a call already handled (or seen ended) is ignored (dedupe by callId);
/// - a second call while one is in progress is declined as busy;
/// - an expired push is ignored, a ringing call that passes its expiry ends as missed;
/// - a cancel push ends only the call it names, and only before it was accepted;
/// - the join token is used once; after a transport loss the call is re-joined once.
class CallController {
  CallController({
    required this.backend,
    required this.transport,
    required this.ui,
    required this.credential,
    DateTime Function()? now,
    this.maxRejoins = 1,
  }) : _now = now ?? DateTime.now {
    _lostSub = transport.lost.listen(_onLost);
  }

  final BackendClient backend;
  final JoinTransport transport;
  final CallUi ui;
  final Future<SipCredential> Function() credential;
  final DateTime Function() _now;
  final int maxRejoins;

  final _changes = StreamController<CallSnapshot>.broadcast();
  late final StreamSubscription<bool> _lostSub;
  final Set<String> _seen = <String>{};
  CallSnapshot _snap = const CallSnapshot(CallPhase.idle);
  IncomingCallPush? _current;
  Timer? _expiry;
  int _rejoins = 0;

  Stream<CallSnapshot> get changes => _changes.stream;
  CallSnapshot get snapshot => _snap;

  void _set(CallPhase p, {EndReason reason = EndReason.none}) {
    _snap = CallSnapshot(p, callId: _current?.callId, reason: reason);
    _changes.add(_snap);
  }

  bool get _busy => _snap.phase != CallPhase.idle && _snap.phase != CallPhase.ended;

  /// A data push arrived (foreground, background handler or PushKit). Returns true when it started ringing.
  Future<bool> onPush(Map<String, dynamic> raw) async {
    final ParsedPush parsed;
    try {
      parsed = parsePush(raw, now: _now().toUtc());
    } on PushRejected {
      return false; // malformed or expired: ignore
    }
    switch (parsed) {
      case ParsedIncoming(:final push):
        return _onIncoming(push);
      case ParsedCancelled(:final push):
        await _onCancelled(push);
        return false;
      case ParsedTest():
        return false;
    }
  }

  Future<bool> _onIncoming(IncomingCallPush push) async {
    if (!_seen.add(push.callId)) return false; // duplicate delivery
    if (_busy) {
      unawaited(backend.decline(push.callId, reason: 'busy').catchError((Object _) {}));
      return false;
    }
    _current = push;
    _rejoins = 0;
    _set(CallPhase.ringing);
    await ui.showIncoming(push);
    _expiry?.cancel();
    final wait = push.expiresAt.difference(_now());
    _expiry = Timer(wait.isNegative ? Duration.zero : wait, () {
      if (_snap.phase == CallPhase.ringing && _current?.callId == push.callId) _finish(EndReason.missed, notifyUi: true);
    });
    return true;
  }

  Future<void> _onCancelled(CallCancelledPush c) async {
    if (_current?.callId != c.callId || _snap.phase != CallPhase.ringing) return;
    _finish(c.reason == 'answered_elsewhere' ? EndReason.answeredElsewhere : EndReason.cancelled, notifyUi: true);
  }

  /// The employee tapped Accept on the native screen.
  Future<void> accept() async {
    final call = _current;
    if (call == null || _snap.phase != CallPhase.ringing) return;
    _expiry?.cancel();
    _set(CallPhase.accepting);
    try {
      final session = await backend.accept(call.callId);
      await _join(session);
    } on BackendException catch (e) {
      _finish(e.alreadyAnswered ? EndReason.answeredElsewhere : EndReason.failed, notifyUi: true);
    } on MediaSessionException {
      _finish(EndReason.failed, notifyUi: true);
    }
  }

  Future<void> _join(MediaSession session) async {
    final call = _current!;
    if (session.joinExpired(_now())) {
      _finish(EndReason.expired, notifyUi: true);
      return;
    }
    _set(CallPhase.connecting);
    try {
      await transport.join(session, await credential());
    } catch (_) {
      _finish(EndReason.failed, notifyUi: true);
      return;
    }
    if (_current?.callId != call.callId || _snap.phase == CallPhase.ended) return;
    _set(CallPhase.active);
    await ui.setConnected(call.callId);
  }

  /// The employee tapped Decline.
  Future<void> decline() async {
    final call = _current;
    if (call == null || _snap.phase != CallPhase.ringing) return;
    unawaited(backend.decline(call.callId).catchError((Object _) {}));
    _finish(EndReason.declined, notifyUi: true);
  }

  Future<void> hangup() async {
    if (_snap.phase == CallPhase.idle || _snap.phase == CallPhase.ended) return;
    await transport.hangup();
    _finish(EndReason.hungUp, notifyUi: true);
  }

  void _onLost(bool transportLost) {
    final call = _current;
    if (call == null || _snap.phase != CallPhase.active) return;
    if (!transportLost || _rejoins >= maxRejoins) {
      _finish(EndReason.hungUp, notifyUi: true);
      return;
    }
    _rejoins++;
    unawaited(() async {
      try {
        _set(CallPhase.connecting);
        await _join(await backend.rejoin(call.callId));
      } catch (_) {
        _finish(EndReason.failed, notifyUi: true);
      }
    }());
  }

  void _finish(EndReason reason, {required bool notifyUi}) {
    _expiry?.cancel();
    final id = _current?.callId;
    _set(CallPhase.ended, reason: reason);
    if (notifyUi && id != null) unawaited(ui.end(id));
    _current = null;
  }

  Future<void> dispose() async {
    _expiry?.cancel();
    await _lostSub.cancel();
    await _changes.close();
  }
}
