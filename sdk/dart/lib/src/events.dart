import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// Opens the event stream with the token in a subprotocol (never in the URL), reconnects with backoff,
/// resumes from the last delivered sequence and asks for a fresh token after each close.
/// Events are the same JSON envelopes the webhooks deliver.
class EventsConnection {
  final String url;
  final Future<String> Function() getToken;
  final void Function(Map<String, dynamic> event) onEvent;
  final void Function()? onResync;
  final void Function(Object error)? onError;
  final Duration baseDelay;
  final Duration maxDelay;
  int? _cursor;
  int _attempt = 0;
  bool _closed = false;
  WebSocket? _ws;
  Timer? _timer;

  EventsConnection({
    required this.url,
    required this.getToken,
    required this.onEvent,
    this.onResync,
    this.onError,
    int? cursor,
    this.baseDelay = const Duration(milliseconds: 500),
    this.maxDelay = const Duration(seconds: 30),
  }) : _cursor = cursor {
    _open();
  }

  /// Highest sequence delivered so far.
  int? get cursor => _cursor;

  void close() {
    _closed = true;
    _timer?.cancel();
    _ws?.close(1000, 'client closed');
  }

  void _schedule() {
    if (_closed) return;
    final ms = (baseDelay.inMilliseconds * (1 << (_attempt++).clamp(0, 20))).clamp(0, maxDelay.inMilliseconds);
    _timer = Timer(Duration(milliseconds: ms), _open);
  }

  Future<void> _open() async {
    if (_closed) return;
    String token;
    try {
      token = await getToken();
    } catch (e) {
      onError?.call(e);
      _schedule();
      return;
    }
    if (_closed) return;
    var u = Uri.parse(url);
    if (_cursor != null) u = u.replace(queryParameters: {...u.queryParameters, 'cursor': '$_cursor'});
    try {
      final ws = await WebSocket.connect(u.toString(), protocols: ['bz.events.v1', 'bz.bearer.$token']);
      _ws = ws;
      _attempt = 0;
      ws.listen(_onMessage, onError: (Object e) => onError?.call(e), onDone: () {
        final code = ws.closeCode;
        if (identical(_ws, ws)) _ws = null;
        if (_closed) return;
        if (code == 4400 || code == 4409) {
          _cursor = null;
          onResync?.call();
        }
        _schedule();
      });
    } catch (e) {
      onError?.call(e);
      _schedule();
    }
  }

  void _onMessage(dynamic data) {
    try {
      final msg = jsonDecode(data as String) as Map<String, dynamic>;
      final type = msg['type'];
      if (type == 'resync_required') {
        _cursor = null;
        onResync?.call();
        return;
      }
      if (type == 'ready' || type == 'heartbeat') return;
      final seq = msg['sequence'];
      if (seq is! int) return;
      if (_cursor != null && seq <= _cursor!) return;
      _cursor = seq;
      onEvent(msg);
    } catch (e) {
      onError?.call(e);
    }
  }
}
