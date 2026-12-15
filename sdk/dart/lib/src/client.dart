import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'models.g.dart';

/// Any non-2xx answer from the API.
class BetaZenApiException implements Exception {
  final int status;
  final String code;
  final String message;
  final String? requestId;
  final List<Map<String, dynamic>> fields;
  final int? retryAfter;
  BetaZenApiException(this.status, this.code, this.message, {this.requestId, this.fields = const [], this.retryAfter});
  @override
  String toString() => 'BetaZenApiException($status $code): $message';
}

/// The Bizenly integration contract version this SDK was written against.
const String bizenlyIntegrationVersion = '2026-12-01';

String _uuid4() {
  final r = Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  String h(int i) => b[i].toRadixString(16).padLeft(2, '0');
  return '${[0, 1, 2, 3].map(h).join()}-${[4, 5].map(h).join()}-${[6, 7].map(h).join()}-${[8, 9].map(h).join()}-${[10, 11, 12, 13, 14, 15].map(h).join()}';
}

class BetaZenClient {
  final Uri _base;
  final String clientId;
  final String _clientSecret;
  final List<String>? scopes;
  final int maxRetries;
  final Future<void> Function(Duration) _sleep;
  final DateTime Function() _now;
  final HttpClient _http;
  /// Sent as X-Bizenly-Integration-Version on every request.
  final String integrationVersion;
  String? _token;
  DateTime _tokenExpiresAt = DateTime.fromMillisecondsSinceEpoch(0);
  Future<String>? _inFlight;

  BetaZenClient({
    required String baseUrl,
    required this.clientId,
    required String clientSecret,
    this.scopes,
    this.maxRetries = 2,
    Future<void> Function(Duration)? sleep,
    DateTime Function()? now,
    HttpClient? httpClient,
    this.integrationVersion = bizenlyIntegrationVersion,
  })  : _base = Uri.parse(baseUrl.replaceAll(RegExp(r'/+$'), '')),
        _clientSecret = clientSecret,
        _sleep = sleep ?? ((d) => Future<void>.delayed(d)),
        _now = now ?? DateTime.now,
        _http = httpClient ?? HttpClient();

  void close() => _http.close(force: true);

  /// The current access token; fetched or refreshed when it expires within 60 s.
  Future<String> getAccessToken() {
    final t = _token;
    if (t != null && _tokenExpiresAt.subtract(const Duration(seconds: 60)).isAfter(_now())) return Future.value(t);
    return _inFlight ??= _fetchToken().whenComplete(() => _inFlight = null);
  }

  Future<String> _fetchToken() async {
    final form = {
      'grant_type': 'client_credentials',
      'client_id': clientId,
      'client_secret': _clientSecret,
      if (scopes != null && scopes!.isNotEmpty) 'scope': scopes!.join(' '),
    };
    final res = await _send('POST', '/v1/auth/token', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: Uri(queryParameters: form).query);
    final json = res.json is Map<String, dynamic> ? res.json as Map<String, dynamic> : <String, dynamic>{};
    if (res.status != 200 || json['access_token'] == null) {
      throw BetaZenApiException(res.status, (json['error'] ?? 'token_error').toString(), (json['error_description'] ?? 'could not get an access token').toString(), requestId: res.requestId);
    }
    _token = json['access_token'] as String;
    _tokenExpiresAt = _now().add(Duration(seconds: (json['expires_in'] as num?)?.toInt() ?? 3600));
    return _token!;
  }

  Future<_Res> _send(String method, String path, {Map<String, String> headers = const {}, String? body}) async {
    final req = await _http.openUrl(method, Uri.parse('${_base.toString()}$path'));
    headers.forEach(req.headers.set);
    req.headers.set('accept', 'application/json');
    if (body != null) req.add(utf8.encode(body));
    final res = await req.close();
    final text = await utf8.decodeStream(res);
    Object? json;
    try {
      json = text.isEmpty ? null : jsonDecode(text);
    } catch (_) {
      json = null;
    }
    return _Res(res.statusCode, json, res.headers.value('retry-after'), res.headers.value('x-request-id'), res.reasonPhrase);
  }

  /// One logical request with token handling, an Idempotency-Key for POSTs and 429/503 retries.
  Future<dynamic> request(String method, String path, {Map<String, Object?>? query, Object? body, String? idempotencyKey, bool noIdempotency = false}) async {
    final q = <String, String>{
      for (final e in (query ?? const <String, Object?>{}).entries)
        if (e.value != null) e.key: e.value.toString(),
    };
    final full = q.isEmpty ? '/v1/$path' : '/v1/$path?${Uri(queryParameters: q).query}';
    final key = method == 'POST' && !noIdempotency ? (idempotencyKey ?? _uuid4()) : null;
    var tokenRetried = false;
    for (var attempt = 0;; attempt++) {
      final token = await getAccessToken();
      final res = await _send(method, full, headers: {
        'authorization': 'Bearer $token',
        'x-bizenly-integration-version': integrationVersion,
        if (body != null) 'content-type': 'application/json',
        if (key != null) 'idempotency-key': key,
      }, body: body == null ? null : jsonEncode(body));
      if (res.status >= 200 && res.status < 300) return res.json;
      final err = res.json is Map<String, dynamic> ? (res.json as Map<String, dynamic>)['error'] : null;
      final e = err is Map<String, dynamic> ? err : <String, dynamic>{};
      final ra = int.tryParse(res.retryAfter ?? '');
      if (res.status == 401 && e['code'] == 'invalid_token' && !tokenRetried) {
        tokenRetried = true;
        _token = null;
        continue;
      }
      if ((res.status == 429 || res.status == 503) && attempt < maxRetries) {
        await _sleep(ra != null && ra > 0 ? Duration(seconds: ra) : Duration(milliseconds: 500 * (1 << attempt)));
        continue;
      }
      final reqId = (res.json is Map<String, dynamic> ? (res.json as Map<String, dynamic>)['requestId'] as String? : null) ?? res.requestId;
      throw BetaZenApiException(res.status, (e['code'] ?? 'http_${res.status}').toString(), (e['message'] ?? res.reason ?? '').toString(),
          requestId: reqId, fields: ((e['fields'] as List<dynamic>?) ?? const []).cast<Map<String, dynamic>>(), retryAfter: ra);
    }
  }

  Map<String, dynamic> _obj(dynamic j) => j as Map<String, dynamic>;
  static String _id(String id) => Uri.encodeComponent(id);

  Future<Me> me() async => Me.fromJson(_obj(await request('GET', 'me')));

  Future<ListTenantsResponse> listTenants({int? limit, String? cursor}) async =>
      ListTenantsResponse.fromJson(_obj(await request('GET', 'tenants', query: {'limit': limit, 'cursor': cursor})));
  Future<Tenant> getTenant(String id) async => Tenant.fromJson(_obj(await request('GET', 'tenants/${_id(id)}')));

  Future<ListVoiceAccountsResponse> listVoiceAccounts({int? limit, String? cursor, String? tenantId, String? state}) async =>
      ListVoiceAccountsResponse.fromJson(_obj(await request('GET', 'voice-accounts', query: {'limit': limit, 'cursor': cursor, 'tenantId': tenantId, 'state': state})));
  /// The SIP password in the answer is shown once.
  Future<VoiceAccountCreated> createVoiceAccount(CreateVoiceAccountRequest input, {String? idempotencyKey}) async =>
      VoiceAccountCreated.fromJson(_obj(await request('POST', 'voice-accounts', body: input.toJson(), idempotencyKey: idempotencyKey)));
  Future<VoiceAccount> getVoiceAccount(String id) async => VoiceAccount.fromJson(_obj(await request('GET', 'voice-accounts/${_id(id)}')));
  Future<VoiceAccount> updateVoiceAccount(String id, UpdateVoiceAccountRequest input) async =>
      VoiceAccount.fromJson(_obj(await request('PATCH', 'voice-accounts/${_id(id)}', body: input.toJson())));
  Future<VoiceAccountCreated> rotateVoiceAccount(String id, {String? idempotencyKey}) async =>
      VoiceAccountCreated.fromJson(_obj(await request('POST', 'voice-accounts/${_id(id)}/rotate', body: {}, idempotencyKey: idempotencyKey)));
  Future<VoiceAccount> disableVoiceAccount(String id, {String? idempotencyKey}) async =>
      VoiceAccount.fromJson(_obj(await request('POST', 'voice-accounts/${_id(id)}/disable', body: {}, idempotencyKey: idempotencyKey)));
  Future<VoiceAccount> enableVoiceAccount(String id, {String? idempotencyKey}) async =>
      VoiceAccount.fromJson(_obj(await request('POST', 'voice-accounts/${_id(id)}/enable', body: {}, idempotencyKey: idempotencyKey)));

  Future<ListDidsResponse> listDids({int? limit, String? cursor, String? tenantId}) async =>
      ListDidsResponse.fromJson(_obj(await request('GET', 'dids', query: {'limit': limit, 'cursor': cursor, 'tenantId': tenantId})));

  Future<ListCallsResponse> listCalls({int? limit, String? cursor, String? state, String? tenantId, String? voiceAccountId, String? direction, String? from, String? to}) async =>
      ListCallsResponse.fromJson(_obj(await request('GET', 'calls', query: {'limit': limit, 'cursor': cursor, 'state': state, 'tenantId': tenantId, 'voiceAccountId': voiceAccountId, 'direction': direction, 'from': from, 'to': to})));
  Future<ActiveCallsResponse> activeCalls() async => ActiveCallsResponse.fromJson(_obj(await request('GET', 'calls/active')));
  Future<Call> getCall(String id) async => Call.fromJson(_obj(await request('GET', 'calls/${_id(id)}')));
  /// Answers 202 with the final call id; follow the call through webhooks, the event stream or [getCall].
  Future<CreateCallResponse> createCall(CreateCallRequest input, {String? idempotencyKey}) async =>
      CreateCallResponse.fromJson(_obj(await request('POST', 'calls', body: input.toJson(), idempotencyKey: idempotencyKey)));
  Future<HangupCallResponse> hangupCall(String id, {String? reason, String? idempotencyKey}) async =>
      HangupCallResponse.fromJson(_obj(await request('POST', 'calls/${_id(id)}/hangup', body: {if (reason != null) 'reason': reason}, idempotencyKey: idempotencyKey)));

  // Incoming-call pull-to-join: the answer carries a single-use join token and is never replayed.
  Future<MediaSession> answerCall(String id, AnswerCallRequest input) async =>
      MediaSession.fromJson(_obj(await request('POST', 'calls/${_id(id)}/answer', body: input.toJson())));
  Future<RejectCallResponse> rejectCall(String id, {String? reason}) async =>
      RejectCallResponse.fromJson(_obj(await request('POST', 'calls/${_id(id)}/reject', body: {if (reason != null) 'reason': reason})));
  Future<MediaSession> rejoinCall(String id, RejoinCallRequest input) async =>
      MediaSession.fromJson(_obj(await request('POST', 'calls/${_id(id)}/rejoin', body: input.toJson())));
  Future<RingSession> getCallRing(String id) async => RingSession.fromJson(_obj(await request('GET', 'calls/${_id(id)}/ring')));
  Future<WebrtcSession> createWebrtcSession(CreateWebrtcSessionRequest input) async =>
      WebrtcSession.fromJson(_obj(await request('POST', 'webrtc/session', body: input.toJson())));
  Future<WsTicket> createWebrtcWsTicket(CreateWebrtcWsTicketRequest input) async =>
      WsTicket.fromJson(_obj(await request('POST', 'webrtc/ws-ticket', body: input.toJson())));

  Future<RegisterDeviceResponse> registerDevice(RegisterDeviceRequest input, {String? idempotencyKey}) async =>
      RegisterDeviceResponse.fromJson(_obj(await request('POST', 'devices/register', body: input.toJson(), idempotencyKey: idempotencyKey)));
  Future<ListDevicesResponse> listDevices({int? limit, String? cursor, String? voiceAccountId, String? state}) async =>
      ListDevicesResponse.fromJson(_obj(await request('GET', 'devices', query: {'limit': limit, 'cursor': cursor, 'voiceAccountId': voiceAccountId, 'state': state})));
  Future<Device> getDevice(String id) async => Device.fromJson(_obj(await request('GET', 'devices/${_id(id)}')));
  Future<Device> updateDeviceToken(String id, UpdateDeviceTokenRequest input) async =>
      Device.fromJson(_obj(await request('POST', 'devices/${_id(id)}/token', body: input.toJson())));
  Future<Device> revokeDevice(String id, {String? idempotencyKey}) async =>
      Device.fromJson(_obj(await request('POST', 'devices/${_id(id)}/revoke', body: {}, idempotencyKey: idempotencyKey)));

  Future<UsageResponse> usage({String? from, String? to}) async =>
      UsageResponse.fromJson(_obj(await request('GET', 'usage', query: {'from': from, 'to': to})));
  Future<ChannelsUsage> channelsUsage() async => ChannelsUsage.fromJson(_obj(await request('GET', 'channels/usage')));
  Future<ListWebhooksResponse> listWebhooks() async => ListWebhooksResponse.fromJson(_obj(await request('GET', 'webhooks')));
}

class _Res {
  final int status;
  final Object? json;
  final String? retryAfter;
  final String? requestId;
  final String? reason;
  _Res(this.status, this.json, this.retryAfter, this.requestId, this.reason);
}
