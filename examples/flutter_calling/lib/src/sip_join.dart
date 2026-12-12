import 'dart:async';

import 'package:sip_ua/sip_ua.dart';

import 'backend_client.dart';
import 'call_controller.dart';
import 'media_session.dart';

/// Joins the original BetaZen call: no REGISTER, one INVITE to `bzjoin` carrying `X-BZ-Join: <token>`,
/// authenticated with the voice account's own credential, over the secure WebSocket.
class SipJoin implements JoinTransport, SipUaHelperListener {
  SipJoin() : _helper = SIPUAHelper();

  final SIPUAHelper _helper;
  final _lost = StreamController<bool>.broadcast();
  Completer<void>? _joining;
  Call? _call;
  bool _established = false;

  @override
  Stream<bool> get lost => _lost.stream;

  @override
  Future<void> join(MediaSession session, SipCredential credential) async {
    final wss = session.wssUrl;
    if (wss == null) throw StateError('WebRTC is not available on the server');
    if (session.wsTicketExpired(DateTime.now().toUtc())) throw StateError('The WebSocket ticket expired; rejoin the call to get a new one');
    if (!session.certificateTrusted) throw StateError('The server certificate is not trusted; activate a domain certificate first');
    _helper.removeSipUaHelperListener(this);
    _helper.addSipUaHelperListener(this);
    final s = UaSettings()
      ..webSocketUrl = wss
      ..webSocketSettings.allowBadCertificate = false
      ..uri = 'sip:${credential.username}@${session.domain}'
      ..authorizationUser = credential.username
      ..password = credential.password
      ..displayName = credential.username
      ..userAgent = 'BetaZen sample'
      ..register = false
      ..dtmfMode = DtmfMode.RFC2833
      ..iceServers = [for (final i in session.iceServers) ...i.toMaps()]
      ..iceTransportPolicy = session.iceTransportPolicy == 'relay' ? IceTransportPolicy.RELAY : IceTransportPolicy.ALL;
    _established = false;
    final joining = _joining = Completer<void>();
    await _helper.start(s);
    final ok = await _helper.call(session.joinTarget, voiceOnly: true, headers: [session.joinHeaderLine]);
    if (!ok) throw StateError('Not connected to the signalling server');
    await joining.future.timeout(const Duration(seconds: 25));
  }

  @override
  Future<void> hangup() async {
    _established = false;
    _call?.hangup();
    _helper.stop();
  }

  @override
  void callStateChanged(Call call, CallState state) {
    _call = call;
    switch (state.state) {
      case CallStateEnum.CONFIRMED:
        _established = true;
        _joining?.complete();
        _joining = null;
      case CallStateEnum.FAILED:
        _joining?.completeError(StateError('Join refused: ${state.cause?.reason_phrase ?? 'failed'}'));
        _joining = null;
      case CallStateEnum.ENDED:
        if (_established) {
          _established = false;
          _lost.add(false);
        }
      default:
        break;
    }
  }

  @override
  void transportStateChanged(TransportState state) {
    if (state.state == TransportStateEnum.DISCONNECTED && _established) {
      _established = false;
      _lost.add(true);
    }
  }

  @override
  void registrationStateChanged(RegistrationState state) {}
  @override
  void onNewMessage(SIPMessageRequest msg) {}
  @override
  void onNewNotify(Notify ntf) {}
  @override
  void onNewReinvite(ReInvite event) {}
}
