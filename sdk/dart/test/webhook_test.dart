import 'dart:convert';
import 'dart:io';

import 'package:betazen_sip/betazen_sip.dart';
import 'package:test/test.dart';

void main() {
  final vectors = (jsonDecode(File('test/vectors.json').readAsStringSync()) as List<dynamic>).cast<Map<String, dynamic>>();

  test('signWebhook reproduces the server vectors', () {
    for (final v in vectors) {
      expect(signWebhook(v['secret'] as String, v['timestamp'] as int, v['body'] as String), v['signature']);
    }
  });

  test('verifyWebhook accepts a valid delivery', () {
    final v = vectors[0];
    final env = verifyWebhook(
      rawBody: v['body'] as String,
      headers: {'X-BetaZen-Signature': v['signature'] as String, 'X-BetaZen-Timestamp': '${v['timestamp']}'},
      secrets: [v['secret'] as String],
      now: DateTime.fromMillisecondsSinceEpoch((v['timestamp'] as int) * 1000 + 1000),
    );
    expect(env['eventId'], 'evt_1');
  });

  test('accepts the previous signature header during rotation', () {
    final a = vectors[0], b = vectors[1];
    final ts = a['timestamp'] as int;
    final bSig = signWebhook(b['secret'] as String, ts, a['body'] as String);
    verifyWebhook(
      rawBody: a['body'] as String,
      headers: {'x-betazen-signature': bSig, 'x-betazen-signature-previous': a['signature'] as String, 'x-betazen-timestamp': '$ts'},
      secrets: [a['secret'] as String],
      now: DateTime.fromMillisecondsSinceEpoch(ts * 1000),
    );
  });

  test('rejects tampering, wrong secret, stale or malformed timestamp, missing headers', () {
    final v = vectors[0];
    final ts = v['timestamp'] as int;
    final headers = {'x-betazen-signature': v['signature'] as String, 'x-betazen-timestamp': '$ts'};
    final now = DateTime.fromMillisecondsSinceEpoch(ts * 1000);
    String reason(void Function() f) {
      try {
        f();
      } on WebhookVerificationException catch (e) {
        return e.reason;
      }
      return 'accepted';
    }

    final body = v['body'] as String;
    final secret = v['secret'] as String;
    expect(reason(() => verifyWebhook(rawBody: '$body ', headers: headers, secrets: [secret], now: now)), 'bad_signature');
    expect(reason(() => verifyWebhook(rawBody: body, headers: headers, secrets: ['other'], now: now)), 'bad_signature');
    expect(reason(() => verifyWebhook(rawBody: body, headers: headers, secrets: [secret], now: now.add(const Duration(seconds: 301)))), 'stale_timestamp');
    expect(reason(() => verifyWebhook(rawBody: body, headers: {...headers, 'x-betazen-timestamp': 'abc'}, secrets: [secret], now: now)), 'bad_timestamp');
    expect(reason(() => verifyWebhook(rawBody: body, headers: {}, secrets: [secret], now: now)), 'missing_header');
    expect(reason(() => verifyWebhook(rawBody: body, headers: headers, secrets: [], now: now)), 'no_secret');
    expect(reason(() => verifyWebhook(rawBody: body, headers: headers, secrets: [secret, ''], now: now)), 'no_secret');
  });
}
