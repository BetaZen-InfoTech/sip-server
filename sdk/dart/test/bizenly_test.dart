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

Future<(HttpServer, List<Seen>)> stub(Future<void> Function(Seen s, int n, HttpResponse res) handler) async {
  final seen = <Seen>[];
  final server = await HttpServer.bind('127.0.0.1', 0);
  server.listen((req) async {
    final body = await utf8.decodeStream(req);
    if (req.uri.path == '/v1/auth/token') {
      req.response.headers.contentType = ContentType.json;
      req.response.write(jsonEncode({'access_token': 'tok', 'token_type': 'Bearer', 'expires_in': 3600}));
      await req.response.close();
      return;
    }
    final s = Seen(req.method, req.uri.toString(), req.headers, body);
    seen.add(s);
    await handler(s, seen.length, req.response);
  });
  return (server, seen);
}

Future<void> reply(HttpResponse res, int status, Object body) async {
  res.statusCode = status;
  res.headers.contentType = ContentType.json;
  res.write(jsonEncode(body));
  await res.close();
}

class MemStore implements SyncCursorStore {
  String? cursor;
  final saved = <String>[];
  MemStore([this.cursor]);
  @override
  Future<String?> load() async => cursor;
  @override
  Future<void> save(String c) async {
    cursor = c;
    saved.add(c);
  }
}

BetaZenClient client(HttpServer s) => BetaZenClient(baseUrl: 'http://127.0.0.1:${s.port}', clientId: 'id', clientSecret: 'sec', sleep: (_) async {});

void main() {
  test('version header, namespace paths, idempotency key reuse and none for webhook create', () async {
    final (server, seen) = await stub((s, n, res) => n == 2 ? reply(res, 503, {'error': {'code': 'unavailable', 'message': 'x'}}) : reply(res, 200, {'items': []}));
    final c = client(server);
    try {
      await c.bizenly.listWorkstations(limit: 5, status: 'active');
      await c.bizenly.createWorkstation({'workstationId': 'ws-1'});
      expect(seen[0].path, '/v1/integrations/bizenly/workstations?limit=5&status=active');
      expect(seen[0].headers.value('x-bizenly-integration-version'), '2026-12-01');
      expect(seen.length, 3);
      expect(seen[1].headers.value('idempotency-key'), isNotNull);
      expect(seen[1].headers.value('idempotency-key'), seen[2].headers.value('idempotency-key'));
      await c.bizenly.createWebhook({'url': 'https://x.example.com/h', 'events': ['did.assigned']});
      expect(seen[3].headers.value('idempotency-key'), isNull);
      await c.callControl.hold('c1', legId: 'l1');
      expect(seen[4].path, '/v1/calls/c1/hold');
      expect(jsonDecode(seen[4].body)['legId'], 'l1');
    } finally {
      c.close();
      await server.close(force: true);
    }
  });

  test('syncOnce snapshots, reads changes, saves the cursor after each batch, resnapshots on cursor_expired', () async {
    final (server, seen) = await stub((s, n, res) {
      final u = Uri.parse(s.path);
      if (u.path.endsWith('/sync/snapshot')) return reply(res, 200, {'resource': 'workstations', 'items': [{'id': 'w'}], 'nextCursor': null, 'snapshotCursor': '10'});
      if (u.queryParameters['cursor'] == '3') return reply(res, 410, {'error': {'code': 'cursor_expired', 'message': 'old'}});
      return reply(res, 200, {'items': [{'seq': 11}], 'nextCursor': '11', 'hasMore': false, 'latestSeq': 11});
    });
    final c = client(server);
    try {
      final store = MemStore('3');
      final snaps = <String>[];
      final changes = <int>[];
      final r = await c.bizenly.syncOnce(
        store: store,
        resources: ['workstations'],
        onSnapshot: (r, items) async => snaps.add('$r:${items.length}'),
        onChanges: (items) async => changes.addAll(items.map((i) => i['seq'] as int)),
      );
      expect(snaps, ['workstations:1']);
      expect(store.saved, ['10', '11']);
      expect(changes, [11]);
      expect(r.resnapshotted, isTrue);
      expect(r.cursor, '11');
      expect(seen.isNotEmpty, isTrue);
    } finally {
      c.close();
      await server.close(force: true);
    }
  });

  test('waitOperation polls until terminal; events list', () async {
    final states = ['pending', 'running', 'succeeded'];
    final (server, _) = await stub((s, n, res) => reply(res, 200, {'id': 'o1', 'state': states[n - 1]}));
    final c = client(server);
    try {
      final op = await c.bizenly.waitOperation('o1', interval: Duration.zero);
      expect(op['state'], 'succeeded');
      expect(isBizenlyEvent('did.assigned'), isTrue);
      expect(isBizenlyEvent('call.completed'), isFalse);
    } finally {
      c.close();
      await server.close(force: true);
    }
  });
}
