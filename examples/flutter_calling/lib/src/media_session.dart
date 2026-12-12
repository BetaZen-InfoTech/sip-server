/// The `MediaSession` returned by BetaZen `POST /v1/calls/{id}/answer` (and `/rejoin`), passed through the
/// integrator backend to the claiming device only. `join.token` is single use: never log or persist it.
library;

class IceServerInfo {
  const IceServerInfo({required this.urls, this.username, this.credential});
  final List<String> urls;
  final String? username;
  final String? credential;

  /// One map per URL, the shape `sip_ua` / `flutter_webrtc` expect for `iceServers`.
  List<Map<String, String>> toMaps() => [
        for (final u in urls)
          {
            'urls': u,
            'username': ?username,
            'credential': ?credential,
          },
      ];
}

class MediaSessionException implements Exception {
  MediaSessionException(this.message);
  final String message;
  @override
  String toString() => 'MediaSessionException($message)';
}

class MediaSession {
  const MediaSession({
    required this.callId,
    required this.state,
    required this.joinToken,
    required this.joinHeader,
    required this.joinExtension,
    required this.joinExpiresAt,
    required this.wssUrl,
    this.wsTicketExpiresAt,
    required this.domain,
    required this.username,
    required this.extension,
    required this.certificateTrusted,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.credentialsExpireAt,
  });

  final String callId;
  final String state;
  final String joinToken;
  final String joinHeader;
  final String joinExtension;
  final DateTime joinExpiresAt;
  /// The WebSocket URL to connect to. When the server issued a single-use ticket it is the URL with `?bzt=` already appended.
  final String? wssUrl;

  /// When the single-use ticket in [wssUrl] stops working (about a minute); null when there is no ticket.
  final DateTime? wsTicketExpiresAt;
  final String domain;
  final String username;
  final String extension;
  final bool certificateTrusted;
  final List<IceServerInfo> iceServers;
  final String iceTransportPolicy;
  final DateTime credentialsExpireAt;

  /// `X-BZ-Join: <token>` as one SIP header line.
  String get joinHeaderLine => '$joinHeader: $joinToken';

  /// `sip:bzjoin@domain`
  String get joinTarget => 'sip:$joinExtension@$domain';

  bool joinExpired(DateTime now) => !joinExpiresAt.isAfter(now);

  /// A spent or expired ticket is refused by the server: ask the backend to rejoin for a fresh one.
  bool wsTicketExpired(DateTime now) => wsTicketExpiresAt != null && !wsTicketExpiresAt!.isAfter(now);

  @override
  String toString() => 'MediaSession(callId: $callId, state: $state)'; // never prints the token

  static T _req<T>(Map<String, dynamic> m, String k) {
    final v = m[k];
    if (v is! T) throw MediaSessionException('missing or invalid "$k"');
    return v;
  }

  static DateTime _time(Map<String, dynamic> m, String k) {
    final t = DateTime.tryParse(_req<String>(m, k));
    if (t == null) throw MediaSessionException('invalid time "$k"');
    return t.toUtc();
  }

  factory MediaSession.fromJson(Map<String, dynamic> json) {
    final join = _req<Map<String, dynamic>>(json, 'join');
    final sip = _req<Map<String, dynamic>>(json, 'sip');
    final token = _req<String>(join, 'token');
    if (!RegExp(r'^bzj_[A-Za-z0-9_-]{43}$').hasMatch(token)) throw MediaSessionException('join token has an unexpected shape');
    if (_req<String>(join, 'header') != 'X-BZ-Join') throw MediaSessionException('unexpected join header');
    final policy = _req<String>(json, 'iceTransportPolicy');
    if (policy != 'all' && policy != 'relay') throw MediaSessionException('unexpected iceTransportPolicy');
    final ice = _req<List<dynamic>>(json, 'iceServers').map((e) {
      final m = Map<String, dynamic>.from(e as Map);
      return IceServerInfo(
        urls: _req<List<dynamic>>(m, 'urls').cast<String>(),
        username: m['username'] as String?,
        credential: m['credential'] as String?,
      );
    }).toList();
    final ticket = json['wsTicket'];
    final ticketUrl = ticket is Map ? ticket['url'] as String? : null;
    return MediaSession(
      callId: _req<String>(json, 'callId'),
      state: _req<String>(json, 'state'),
      joinToken: token,
      joinHeader: 'X-BZ-Join',
      joinExtension: _req<String>(join, 'extension'),
      joinExpiresAt: _time(join, 'expiresAt'),
      wssUrl: ticketUrl ?? sip['wssUrl'] as String?,
      wsTicketExpiresAt: ticketUrl == null ? null : _time(Map<String, dynamic>.from(ticket as Map), 'expiresAt'),
      domain: _req<String>(sip, 'domain'),
      username: _req<String>(sip, 'username'),
      extension: _req<String>(sip, 'extension'),
      certificateTrusted: sip['certificateTrusted'] == true,
      iceServers: ice,
      iceTransportPolicy: policy,
      credentialsExpireAt: _time(json, 'credentialsExpireAt'),
    );
  }
}
