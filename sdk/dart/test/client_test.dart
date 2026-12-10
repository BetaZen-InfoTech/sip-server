import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:betazen_sip/betazen_sip.dart';
import 'package:test/test.dart';

class Seen {
  final String method, path;
  final HttpHeaders headers;
  final String body;
  Seen(this.method, this.path, this.headers, this.body);
}

Future<(HttpServer, List<Seen>)> stub(void Function(Seen s, int apiCalls, HttpResponse res) handler) async {
  final seen = <Seen>[];
  final server = await HttpServer.bind('127.0.0.1', 0);
  server.listen((req) async {
    final body = await utf8.decodeStream(req);
    final s = Seen(req.method, req.uri.toString(), req.headers, body);
    seen.add(s);
    if (req.uri.path == '/v1/auth/token') {
      final n = seen.where((x) => x.path == '/v1/auth/token').length;
      req.response.headers.contentType = ContentType.json;
      req.response.write(jsonEncode({'access_token': 'tok$n', 'token_type': 'Bearer', 'expires_in': 3600}));
      await req.response.close();
      return;
    }
    handler(s, seen.where((x) => x.path != '/v1/auth/token').length, req.response);
  });
  return (server, seen);
}

Future<void> reply(HttpResponse res, int status, Object body, {Map<String, String> headers = const {}}) async {
  res.statusCode = status;
  res.headers.contentType = ContentType.json;
  headers.forEach(res.headers.set);
  res.write(jsonEncode(body));
  await res.close();
}

String base(HttpServer s) => 'http://127.0.0.1:${s.port}';

void main() {
  test('one token, reused as bearer; query string built', () async {
    final (server, seen) = await stub((s, n, res) => reply(res, 200, {'items': []}));
    final c = BetaZenClient(baseUrl: base(server), clientId: 'id', clientSecret: 'sec');
    await c.listVoiceAccounts(limit: 5);
    await c.listDids();
    expect(seen.where((x) => x.path == '/v1/auth/token').length, 1);
    expect(seen[1].headers.value('authorization'), 'Bearer tok1');
    expect(seen[1].path, '/v1/voice-accounts?limit=5');
    c.close();
    await server.close(force: true);
  });

  test('token refreshes inside the last 60 seconds', () async {
    final (server, seen) = await stub((s, n, res) => reply(res, 200, {'application': {}, 'scopes': [], 'limits': {}}));
    var t = DateTime.fromMillisecondsSinceEpoch(1000000000);
    final c = BetaZenClient(baseUrl: base(server), clientId: 'id', clientSecret: 'sec', now: () => t);
    try {
      await c.getAccessToken();
      t = t.add(const Duration(seconds: 3600 - 61));
      await c.getAccessToken();
      expect(seen.where((x) => x.path == '/v1/auth/token').length, 1);
      t = t.add(const Duration(seconds: 2));
      await c.getAccessToken();
      expect(seen.where((x) => x.path == '/v1/auth/token').length, 2);
    } finally {
      c.close();
      await server.close(force: true);
    }
  });

  test('POST sends one Idempotency-Key across retries; 429 honours Retry-After', () async {
    final sleeps = <Duration>[];
    final (server, seen) = await stub((s, n, res) => n < 3
        ? reply(res, 429, {'error': {'code': 'rate_limited', 'message': 'slow'}}, headers: {'retry-after': '2'})
        : reply(res, 202, {'callId': 'c1', 'status': 'originating'}));
    final c = BetaZenClient(baseUrl: base(server), clientId: 'id', clientSecret: 'sec', sleep: (d) async => sleeps.add(d));
    final out = await c.createCall(const CreateCallRequest(voiceAccountId: 'v', destination: '+911234567890'));
    expect(out.callId, 'c1');
    final posts = seen.where((x) => x.path == '/v1/calls').toList();
    expect(posts.length, 3);
    expect(posts.map((p) => p.headers.value('idempotency-key')).toSet().length, 1);
    expect(posts[0].headers.value('idempotency-key'), isNotEmpty);
    expect(sleeps, [const Duration(seconds: 2), const Duration(seconds: 2)]);
    c.close();
    await server.close(force: true);
  });

  test('typed error with fields and request id; GET has no idempotency key', () async {
    final (server, seen) = await stub((s, n, res) => reply(res, 422, {
          'error': {'code': 'validation_failed', 'message': 'bad', 'fields': [{'path': 'extension', 'message': 'out of range'}]},
          'requestId': 'r1',
        }));
    final c = BetaZenClient(baseUrl: base(server), clientId: 'id', clientSecret: 'sec');
    await expectLater(
      c.getTenant('x'),
      throwsA(isA<BetaZenApiException>().having((e) => e.code, 'code', 'validation_failed').having((e) => e.requestId, 'requestId', 'r1').having((e) => e.fields.first['path'], 'field', 'extension')),
    );
    expect(seen.firstWhere((x) => x.method == 'GET' && x.path.startsWith('/v1/tenants')).headers.value('idempotency-key'), isNull);
    c.close();
    await server.close(force: true);
  });
}
