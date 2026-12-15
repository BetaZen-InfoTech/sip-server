import 'client.dart';

/// Hand-written wrappers for /v1/integrations/bizenly and the call-control, recording, IVR, AI, billing and Meta
/// routes. Answers are decoded JSON maps (the generated models do not cover these routes yet). Server-side use only:
/// a mobile device must never hold the client secret; it asks the Bizenly backend, which uses this client.

/// Names of the change-feed resources accepted by `sync/snapshot`.
const List<String> bizenlySnapshotResources = ['workstations', 'agencies', 'dids', 'channel_allocations', 'sip_endpoints', 'whatsapp_accounts', 'entitlements'];

/// Event names added for the Bizenly integration (0.9.0). The server may add more: ignore unknown names.
const List<String> bizenlyEvents = [
  'integration.connected', 'integration.disconnected', 'integration.degraded', 'integration.resync.requested',
  'workstation.provisioned', 'workstation.updated', 'workstation.suspended', 'workstation.reactivated', 'workstation.archived', 'workstation.decommissioned',
  'did.available', 'did.reserved', 'did.assigned', 'did.updated', 'did.invalid', 'did.degraded', 'did.restored', 'did.replacement.completed',
  'did.release.requested', 'did.release.completed', 'did.release.failed', 'did.quarantined',
  'channel.allocated', 'channel.released', 'channel.usage.updated',
  'sip.endpoint.created', 'sip.endpoint.registered', 'sip.endpoint.unregistered', 'sip.endpoint.revoked',
  'whatsapp.sip.provisioned', 'whatsapp.sip.activated', 'whatsapp.sip.failed', 'whatsapp.sip.disconnected',
  'call.rejected', 'ivr.execution.started', 'ivr.execution.completed', 'ai.session.started', 'ai.session.completed', 'ai.session.failed',
  'usage.updated', 'billing.reconciled',
];
bool isBizenlyEvent(String name) => bizenlyEvents.contains(name);

typedef Json = Map<String, dynamic>;

/// Where the sync helper keeps the change-feed cursor between runs.
abstract class SyncCursorStore {
  Future<String?> load();
  Future<void> save(String cursor);
}

class SyncResult {
  final String cursor;
  final bool resnapshotted;
  final int snapshotItems;
  final int changes;
  SyncResult(this.cursor, this.resnapshotted, this.snapshotItems, this.changes);
}

String _e(String s) => Uri.encodeComponent(s);

extension BizenlyClientApis on BetaZenClient {
  BizenlyApi get bizenly => BizenlyApi(this);
  CallControlApi get callControl => CallControlApi(this);
  RecordingsApi get recordings => RecordingsApi(this);
  IvrApi get ivr => IvrApi(this);
  AiApi get ai => AiApi(this);
  BillingApi get billing => BillingApi(this);
  MetaApi get meta => MetaApi(this);
}

Future<Json> _get(BetaZenClient c, String path, [Map<String, Object?>? q]) async => (await c.request('GET', path, query: q)) as Json;
Future<Json> _post(BetaZenClient c, String path, Object? body, {String? idempotencyKey, bool noIdempotency = false}) async =>
    (await c.request('POST', path, body: body ?? <String, dynamic>{}, idempotencyKey: idempotencyKey, noIdempotency: noIdempotency)) as Json;
Future<Json> _patch(BetaZenClient c, String path, Object body) async => (await c.request('PATCH', path, body: body)) as Json;

class BizenlyApi {
  final BetaZenClient c;
  BizenlyApi(this.c);
  static const _b = 'integrations/bizenly';

  Future<Json> capabilities() => _get(c, '$_b/capabilities');
  Future<Json> health() => _get(c, '$_b/health');
  Future<Json> resources({String? agencyId}) => _get(c, '$_b/resources', {'agencyId': agencyId});
  Future<Json> entitlements() => _get(c, '$_b/entitlements');
  Future<Json> agencies({int? limit, String? cursor}) => _get(c, '$_b/agencies', {'limit': limit, 'cursor': cursor});

  // workstations (the path id is the external workstationId)
  Future<Json> createWorkstation(Json input, {String? idempotencyKey}) => _post(c, '$_b/workstations', input, idempotencyKey: idempotencyKey);
  Future<Json> listWorkstations({int? limit, String? cursor, String? status, String? agencyId, String? search}) =>
      _get(c, '$_b/workstations', {'limit': limit, 'cursor': cursor, 'status': status, 'agencyId': agencyId, 'search': search});
  Future<Json> getWorkstation(String workstationId) => _get(c, '$_b/workstations/${_e(workstationId)}');
  Future<Json> updateWorkstation(String workstationId, Json input) => _patch(c, '$_b/workstations/${_e(workstationId)}', input);
  Future<Json> suspendWorkstation(String workstationId, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/workstations/${_e(workstationId)}/suspend', input, idempotencyKey: idempotencyKey);
  Future<Json> reactivateWorkstation(String workstationId, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/workstations/${_e(workstationId)}/reactivate', input, idempotencyKey: idempotencyKey);
  Future<Json> archiveWorkstation(String workstationId, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/workstations/${_e(workstationId)}/archive', input, idempotencyKey: idempotencyKey);
  /// Asynchronous (202): follow the returned operation with [waitOperation].
  Future<Json> decommissionWorkstation(String workstationId, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/workstations/${_e(workstationId)}/decommission', input, idempotencyKey: idempotencyKey);
  Future<Json> workstationResources(String workstationId) => _get(c, '$_b/workstations/${_e(workstationId)}/resources');
  Future<Json> workstationUsage(String workstationId, {String? from, String? to}) => _get(c, '$_b/workstations/${_e(workstationId)}/usage', {'from': from, 'to': to});
  Future<Json> workstationDids(String workstationId, {Map<String, Object?>? filters}) => _get(c, '$_b/workstations/${_e(workstationId)}/dids', filters);
  Future<Json> workstationChannels(String workstationId) => _get(c, '$_b/workstations/${_e(workstationId)}/channels');
  Future<Json> setWorkstationChannels(String workstationId, Json input) => _patch(c, '$_b/workstations/${_e(workstationId)}/channels', input);

  // DIDs
  Future<Json> listDids({Map<String, Object?>? filters}) => _get(c, '$_b/dids', filters);
  Future<Json> availableDids({Map<String, Object?>? filters}) => _get(c, '$_b/dids/available', filters);
  Future<Json> invalidDids({Map<String, Object?>? filters}) => _get(c, '$_b/dids/invalid', filters);
  Future<Json> getDid(String id) => _get(c, '$_b/dids/${_e(id)}');
  Future<Json> didHistory(String id, {int? limit, String? cursor}) => _get(c, '$_b/dids/${_e(id)}/history', {'limit': limit, 'cursor': cursor});
  Future<Json> didReplacementCandidates(String id) => _get(c, '$_b/dids/${_e(id)}/replacement-candidates');
  /// [input] has exactly one of didId and number.
  Future<Json> reserveDid(Json input, {String? idempotencyKey}) => _post(c, '$_b/dids/reserve', input, idempotencyKey: idempotencyKey);
  Future<Json> cancelDidReservation(String reservationId, {String? idempotencyKey}) => _post(c, '$_b/dids/reservations/${_e(reservationId)}/cancel', {}, idempotencyKey: idempotencyKey);
  Future<Json> assignDid(Json input, {String? idempotencyKey}) => _post(c, '$_b/dids/assign', input, idempotencyKey: idempotencyKey);
  /// Each item succeeds or fails on its own: read `results`.
  Future<Json> bulkAssignDids(Json input, {String? idempotencyKey}) => _post(c, '$_b/dids/bulk-assign', input, idempotencyKey: idempotencyKey);
  /// Asynchronous (202).
  Future<Json> releaseDid(String id, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/dids/${_e(id)}/release', input, idempotencyKey: idempotencyKey);
  Future<Json> transferDid(String id, Json input, {String? idempotencyKey}) => _post(c, '$_b/dids/${_e(id)}/transfer', input, idempotencyKey: idempotencyKey);
  /// Asynchronous (202).
  Future<Json> replaceDid(String id, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/dids/${_e(id)}/replace', input, idempotencyKey: idempotencyKey);
  Future<Json> verifyDid(String id, {String? idempotencyKey}) => _post(c, '$_b/dids/${_e(id)}/verify', {}, idempotencyKey: idempotencyKey);

  // channels
  Future<Json> allocateChannels(Json input, {String? idempotencyKey}) => _post(c, '$_b/channels/allocate', input, idempotencyKey: idempotencyKey);
  Future<Json> releaseChannels(Json input, {String? idempotencyKey}) => _post(c, '$_b/channels/release', input, idempotencyKey: idempotencyKey);
  Future<Json> channelsUsage() => _get(c, '$_b/channels/usage');
  /// Usage of a period per application, agency or workstation (quantities only). `groupBy`: application|agency|workstation, `bucket`: none|day|month.
  Future<Json> usageReport({String? period, String? from, String? to, String? groupBy, String? bucket, String? agencyId, String? workstationId}) =>
      _get(c, '$_b/usage', {'period': period, 'from': from, 'to': to, 'groupBy': groupBy, 'bucket': bucket, 'agencyId': agencyId, 'workstationId': workstationId});

  // SIP endpoints and WhatsApp SIP
  /// The SIP password in the answer is shown once.
  Future<Json> createSipEndpoint(Json input, {String? idempotencyKey}) => _post(c, '$_b/sip/endpoints', input, idempotencyKey: idempotencyKey);
  Future<Json> listSipEndpoints({int? limit, String? cursor, String? workstationId}) => _get(c, '$_b/sip/endpoints', {'limit': limit, 'cursor': cursor, 'workstationId': workstationId});
  Future<Json> rotateSipEndpoint(String id, {String? idempotencyKey}) => _post(c, '$_b/sip/endpoints/${_e(id)}/rotate', {}, idempotencyKey: idempotencyKey);
  Future<Json> revokeSipEndpoint(String id, {Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/sip/endpoints/${_e(id)}/revoke', input, idempotencyKey: idempotencyKey);
  Future<Json> provisionWhatsappSip(Json input, {String? idempotencyKey}) => _post(c, '$_b/whatsapp-sip/provision', input, idempotencyKey: idempotencyKey);
  Future<Json> listWhatsappSipAccounts({int? limit, String? cursor, String? workstationId}) => _get(c, '$_b/whatsapp-sip/accounts', {'limit': limit, 'cursor': cursor, 'workstationId': workstationId});
  Future<Json> verifyWhatsappSip(String id, {String? idempotencyKey}) => _post(c, '$_b/whatsapp-sip/${_e(id)}/verify', {}, idempotencyKey: idempotencyKey);
  Future<Json> disconnectWhatsappSip(String id, {String? idempotencyKey}) => _post(c, '$_b/whatsapp-sip/${_e(id)}/disconnect', {}, idempotencyKey: idempotencyKey);

  // webhooks
  /// Not idempotent (no Idempotency-Key): the signing secret is returned once.
  Future<Json> createWebhook(Json input) => _post(c, '$_b/webhooks', input, noIdempotency: true);
  Future<Json> listWebhooks() => _get(c, '$_b/webhooks');
  Future<Json> testWebhook(String id, {String? idempotencyKey}) => _post(c, '$_b/webhooks/${_e(id)}/test', {}, idempotencyKey: idempotencyKey);
  Future<Json> webhookDeliveries(String id, {int? limit}) => _get(c, '$_b/webhooks/${_e(id)}/deliveries', {'limit': limit});
  Future<Json> redeliverWebhook(String id, Json input, {String? idempotencyKey}) => _post(c, '$_b/webhooks/${_e(id)}/redeliver', input, idempotencyKey: idempotencyKey);
  Future<Json> disableWebhook(String id, {String? idempotencyKey}) => _post(c, '$_b/webhooks/${_e(id)}/disable', {}, idempotencyKey: idempotencyKey);

  // sync and operations
  Future<Json> syncSnapshot(String resource, {String? cursor, int? limit}) => _get(c, '$_b/sync/snapshot', {'resource': resource, 'cursor': cursor, 'limit': limit});
  Future<Json> syncChanges({String cursor = '0', int? limit}) => _get(c, '$_b/sync/changes', {'cursor': cursor, 'limit': limit});
  Future<Json> syncStatus() => _get(c, '$_b/sync/status');
  Future<Json> syncResync({Json input = const {}, String? idempotencyKey}) => _post(c, '$_b/sync/resync', input, idempotencyKey: idempotencyKey);
  Future<Json> listOperations({int? limit, String? cursor}) => _get(c, '$_b/operations', {'limit': limit, 'cursor': cursor});
  Future<Json> getOperation(String id) => _get(c, '$_b/operations/${_e(id)}');

  /// Polls until the operation is succeeded, failed or cancelled; throws [StateError] after [timeout].
  Future<Json> waitOperation(String id, {Duration timeout = const Duration(seconds: 60), Duration interval = const Duration(seconds: 1)}) async {
    final end = DateTime.now().add(timeout);
    for (;;) {
      final op = await getOperation(id);
      final st = op['state'];
      if (st == 'succeeded' || st == 'failed' || st == 'cancelled') return op;
      if (DateTime.now().isAfter(end)) throw StateError('operation $id still $st after the timeout');
      await Future<void>.delayed(interval);
    }
  }

  /// One synchronisation pass: snapshot when there is no stored cursor (or on 410 cursor_expired), then the change
  /// feed until `hasMore` is false. The cursor is saved only after [onChanges] returned, so make it idempotent.
  Future<SyncResult> syncOnce({
    required SyncCursorStore store,
    required Future<void> Function(String resource, List<Json> items) onSnapshot,
    required Future<void> Function(List<Json> changes) onChanges,
    List<String> resources = bizenlySnapshotResources,
    int limit = 200,
  }) async {
    var cursor = await store.load();
    var resnapshotted = false;
    var snapItems = 0;
    var changeCount = 0;
    Future<void> snapshot() async {
      resnapshotted = true;
      int? lowest;
      for (final r in resources) {
        String? page;
        do {
          final s = await syncSnapshot(r, cursor: page, limit: limit);
          final sc = int.parse(s['snapshotCursor'] as String);
          if (lowest == null || sc < lowest) lowest = sc;
          final items = (s['items'] as List).cast<Json>();
          await onSnapshot(r, items);
          snapItems += items.length;
          page = s['nextCursor'] as String?;
        } while (page != null);
      }
      cursor = '${lowest ?? 0}';
      await store.save(cursor!);
    }

    if (cursor == null) await snapshot();
    for (;;) {
      Json res;
      try {
        res = await syncChanges(cursor: cursor ?? '0', limit: limit);
      } on BetaZenApiException catch (e) {
        if (e.code == 'cursor_expired' && !resnapshotted) {
          await snapshot();
          continue;
        }
        rethrow;
      }
      final items = (res['items'] as List).cast<Json>();
      if (items.isNotEmpty) {
        await onChanges(items);
        changeCount += items.length;
      }
      cursor = res['nextCursor'] as String;
      await store.save(cursor!);
      if (res['hasMore'] != true) break;
    }
    return SyncResult(cursor ?? '0', resnapshotted, snapItems, changeCount);
  }
}

class CallControlApi {
  final BetaZenClient c;
  CallControlApi(this.c);
  Future<Json> _cmd(String id, String action, Json body, String? key) => _post(c, 'calls/${_e(id)}/$action', body, idempotencyKey: key);
  static Json _leg({String? legId, String? voiceAccountId, Json extra = const {}}) {
    assert((legId == null) != (voiceAccountId == null), 'send exactly one of legId and voiceAccountId');
    return {if (legId != null) 'legId': legId, if (voiceAccountId != null) 'voiceAccountId': voiceAccountId, ...extra};
  }

  Future<Json> hold(String id, {String? legId, String? voiceAccountId, String? idempotencyKey}) => _cmd(id, 'hold', _leg(legId: legId, voiceAccountId: voiceAccountId), idempotencyKey);
  Future<Json> resume(String id, {String? legId, String? voiceAccountId, String? idempotencyKey}) => _cmd(id, 'resume', _leg(legId: legId, voiceAccountId: voiceAccountId), idempotencyKey);
  Future<Json> mute(String id, {String? legId, String? voiceAccountId, String? idempotencyKey}) => _cmd(id, 'mute', _leg(legId: legId, voiceAccountId: voiceAccountId), idempotencyKey);
  Future<Json> unmute(String id, {String? legId, String? voiceAccountId, String? idempotencyKey}) => _cmd(id, 'unmute', _leg(legId: legId, voiceAccountId: voiceAccountId), idempotencyKey);
  Future<Json> dtmf(String id, String digits, {String? legId, String? voiceAccountId, String? idempotencyKey}) => _cmd(id, 'dtmf', _leg(legId: legId, voiceAccountId: voiceAccountId, extra: {'digits': digits}), idempotencyKey);
  Future<Json> transfer(String id, String targetVoiceAccountId, {String? legId, String? voiceAccountId, String? idempotencyKey}) =>
      _cmd(id, 'transfer', _leg(legId: legId, voiceAccountId: voiceAccountId, extra: {'targetVoiceAccountId': targetVoiceAccountId}), idempotencyKey);
  Future<Json> startAttendedTransfer(String id, String targetVoiceAccountId, {String? legId, String? voiceAccountId, String? idempotencyKey}) =>
      _cmd(id, 'transfer/attended', _leg(legId: legId, voiceAccountId: voiceAccountId, extra: {'targetVoiceAccountId': targetVoiceAccountId}), idempotencyKey);
  Future<Json> completeAttendedTransfer(String id, {String? idempotencyKey}) => _cmd(id, 'transfer/complete', {}, idempotencyKey);
  Future<Json> cancelAttendedTransfer(String id, {String? idempotencyKey}) => _cmd(id, 'transfer/cancel', {}, idempotencyKey);
  Future<Json> forward(String id, String targetVoiceAccountId, {String? idempotencyKey}) => _cmd(id, 'forward', {'targetVoiceAccountId': targetVoiceAccountId}, idempotencyKey);
  Future<Json> park(String id, {String? legId, String? voiceAccountId, int? timeoutSeconds, String? idempotencyKey}) =>
      _cmd(id, 'park', _leg(legId: legId, voiceAccountId: voiceAccountId, extra: {if (timeoutSeconds != null) 'timeoutSeconds': timeoutSeconds}), idempotencyKey);
  Future<Json> retrieve(String id, String targetVoiceAccountId, {String? idempotencyKey}) => _cmd(id, 'retrieve', {'targetVoiceAccountId': targetVoiceAccountId}, idempotencyKey);
  Future<Json> merge(String id, String otherCallId, {String? idempotencyKey}) => _cmd(id, 'merge', {'otherCallId': otherCallId}, idempotencyKey);
  Future<Json> conference(String id, List<String> targetVoiceAccountIds, {String? idempotencyKey}) => _cmd(id, 'conference', {'targetVoiceAccountIds': targetVoiceAccountIds}, idempotencyKey);
  Future<Json> addParticipant(String id, String targetVoiceAccountId, {String? idempotencyKey}) => _cmd(id, 'participants', {'targetVoiceAccountId': targetVoiceAccountId}, idempotencyKey);
  Future<Json> removeParticipant(String id, String legId, {String? idempotencyKey}) => _cmd(id, 'participants/${_e(legId)}/remove', {}, idempotencyKey);
  Future<Json> participants(String id) => _get(c, 'calls/${_e(id)}/participants');
  Future<Json> events(String id, {int? limit, String? cursor}) => _get(c, 'calls/${_e(id)}/events', {'limit': limit, 'cursor': cursor});
  Future<Json> cdr(String id) => _get(c, 'calls/${_e(id)}/cdr');
  Future<Json> quality(String id) => _get(c, 'calls/${_e(id)}/quality');
  Future<Json> summary(String id) => _get(c, 'calls/${_e(id)}/summary');
  Future<Json> startRecording(String id, {String? idempotencyKey}) => _cmd(id, 'recording/start', {}, idempotencyKey);
  Future<Json> pauseRecording(String id, {String? idempotencyKey}) => _cmd(id, 'recording/pause', {}, idempotencyKey);
  Future<Json> resumeRecording(String id, {String? idempotencyKey}) => _cmd(id, 'recording/resume', {}, idempotencyKey);
  Future<Json> stopRecording(String id, {String? idempotencyKey}) => _cmd(id, 'recording/stop', {}, idempotencyKey);
}

class RecordingsApi {
  final BetaZenClient c;
  RecordingsApi(this.c);
  Future<Json> list({Map<String, Object?>? query}) => _get(c, 'recordings', query);
  Future<Json> get(String id) => _get(c, 'recordings/${_e(id)}');
  /// A short-lived signed URL; fetch it without an Authorization header.
  Future<Json> access(String id) => _post(c, 'recordings/${_e(id)}/access', {}, noIdempotency: true);
}

class IvrApi {
  final BetaZenClient c;
  IvrApi(this.c);
  Future<Json> listFlows({int? limit, String? cursor}) => _get(c, 'ivr/flows', {'limit': limit, 'cursor': cursor});
  Future<Json> createFlow(Json input, {String? idempotencyKey}) => _post(c, 'ivr/flows', input, idempotencyKey: idempotencyKey);
  Future<Json> getFlow(String id) => _get(c, 'ivr/flows/${_e(id)}');
  Future<Json> updateDraft(String id, Json input) => _patch(c, 'ivr/flows/${_e(id)}/draft', input);
  Future<Json> publish(String id, {Json input = const {}, String? idempotencyKey}) => _post(c, 'ivr/flows/${_e(id)}/publish', input, idempotencyKey: idempotencyKey);
  Future<Json> rollback(String id, Json input, {String? idempotencyKey}) => _post(c, 'ivr/flows/${_e(id)}/rollback', input, idempotencyKey: idempotencyKey);
}

class AiApi {
  final BetaZenClient c;
  AiApi(this.c);
  Future<Json> listAgents({int? limit, String? cursor}) => _get(c, 'ai/agents', {'limit': limit, 'cursor': cursor});
  Future<Json> createAgent(Json input, {String? idempotencyKey}) => _post(c, 'ai/agents', input, idempotencyKey: idempotencyKey);
  Future<Json> disclosureTemplates() => _get(c, 'ai/disclosure-templates');
  Future<Json> getAgent(String id) => _get(c, 'ai/agents/${_e(id)}');
  Future<Json> updateDraft(String id, Json input) => _patch(c, 'ai/agents/${_e(id)}/draft', input);
  Future<Json> publish(String id, {Json input = const {}, String? idempotencyKey}) => _post(c, 'ai/agents/${_e(id)}/publish', input, idempotencyKey: idempotencyKey);
  Future<Json> startOnCall(String callId, Json input, {String? idempotencyKey}) => _post(c, 'calls/${_e(callId)}/ai/start', input, idempotencyKey: idempotencyKey);
  Future<Json> stopOnCall(String callId, {Json input = const {}, String? idempotencyKey}) => _post(c, 'calls/${_e(callId)}/ai/stop', input, idempotencyKey: idempotencyKey);
  Future<Json> startTranslation(String callId, Json input, {String? idempotencyKey}) => _post(c, 'calls/${_e(callId)}/translation/start', input, idempotencyKey: idempotencyKey);
  Future<Json> stopTranslation(String callId, {String? idempotencyKey}) => _post(c, 'calls/${_e(callId)}/translation/stop', {}, idempotencyKey: idempotencyKey);
  Future<Json> transcript(String callId) => _get(c, 'calls/${_e(callId)}/transcript');
}

class BillingApi {
  final BetaZenClient c;
  BillingApi(this.c);
  Future<Json> summary({String? period, String? currency}) => _get(c, 'billing/summary', {'period': period, 'currency': currency});
  Future<Json> statements({int? limit, String? cursor}) => _get(c, 'billing/statements', {'limit': limit, 'cursor': cursor});
  Future<Json> statement(String id) => _get(c, 'billing/statements/${_e(id)}');
}

class MetaApi {
  final BetaZenClient c;
  MetaApi(this.c);
  Future<Json> provision(Json input, {String? idempotencyKey}) => _post(c, 'integrations/meta/connections', input, idempotencyKey: idempotencyKey);
  Future<Json> list({int? limit, String? cursor}) => _get(c, 'integrations/meta/connections', {'limit': limit, 'cursor': cursor});
  Future<Json> get(String id) => _get(c, 'integrations/meta/connections/${_e(id)}');
  Future<Json> setRoute(String id, Json input) => _patch(c, 'integrations/meta/connections/${_e(id)}/route', input);
  Future<Json> requestCallPermission(String id, Json input, {String? idempotencyKey}) => _post(c, 'integrations/meta/connections/${_e(id)}/permission-requests', input, idempotencyKey: idempotencyKey);
  Future<Json> getCallPermission(String id, String waId) => _get(c, 'integrations/meta/connections/${_e(id)}/permissions/${_e(waId)}');
  Future<Json> createWhatsAppCall(Json input, {String? idempotencyKey}) => _post(c, 'whatsapp/calls', input, idempotencyKey: idempotencyKey);
}
