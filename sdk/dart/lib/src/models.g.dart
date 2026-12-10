// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.6.1
// ignore_for_file: unnecessary_cast, unnecessary_null_comparison

/// Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key.
const Map<String, Map<String, Object?>> operations = {
  "activeCalls": {'method': "get", 'path': "/v1/calls/active", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "addOptOut": {'method': "post", 'path': "/v1/compliance/opt-outs", 'scope': "compliance:write", 'idempotent': false, 'status': 201},
  "billingSummary": {'method': "get", 'path': "/v1/billing/summary", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "channelsUsage": {'method': "get", 'path': "/v1/channels/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "createCall": {'method': "post", 'path': "/v1/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "createVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': true, 'status': 201},
  "disableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/disable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "enableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/enable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "getCall": {'method': "get", 'path': "/v1/calls/{id}", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getOptOut": {'method': "get", 'path': "/v1/compliance/opt-outs/{number}", 'scope': "compliance:write", 'idempotent': false, 'status': 200},
  "getStatement": {'method': "get", 'path': "/v1/billing/statements/{id}", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "getTenant": {'method': "get", 'path': "/v1/tenants/{id}", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "getVoiceAccount": {'method': "get", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "hangupCall": {'method': "post", 'path': "/v1/calls/{id}/hangup", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "health": {'method': "get", 'path': "/v1/health", 'scope': null, 'idempotent': false, 'status': 200},
  "listCalls": {'method': "get", 'path': "/v1/calls", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "listDids": {'method': "get", 'path': "/v1/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listStatements": {'method': "get", 'path': "/v1/billing/statements", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "listTenants": {'method': "get", 'path': "/v1/tenants", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listVoiceAccounts": {'method': "get", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "listWebhooks": {'method': "get", 'path': "/v1/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "me": {'method': "get", 'path': "/v1/me", 'scope': null, 'idempotent': false, 'status': 200},
  "openapi": {'method': "get", 'path': "/v1/openapi.json", 'scope': null, 'idempotent': false, 'status': 200},
  "rotateVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/rotate", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "token": {'method': "post", 'path': "/v1/auth/token", 'scope': null, 'idempotent': false, 'status': 200},
  "updateVoiceAccount": {'method': "patch", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "usage": {'method': "get", 'path': "/v1/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
};

class ActiveCallsResponse {
  final List<Call> items;

  const ActiveCallsResponse({
    required this.items,
  });

  factory ActiveCallsResponse.fromJson(Map<String, dynamic> json) => ActiveCallsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Call.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class AddOptOutRequest {
  final String number;
  final String? scope;
  final String? reason;

  const AddOptOutRequest({
    required this.number,
    this.scope,
    this.reason,
  });

  factory AddOptOutRequest.fromJson(Map<String, dynamic> json) => AddOptOutRequest(
        number: json["number"] as String,
        scope: json["scope"] == null ? null : json["scope"] as String,
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        if (scope != null) "scope": scope!,
        if (reason != null) "reason": reason!,
      };
}

/// The application's own running charges for a month, from metered usage. Not a tax invoice.
class BillingSummary {
  final String period;
  final String currency;
  final List<BillingSummaryLinesItem> lines;
  final int totalMicros;
  final String total;
  final int provisional;
  final int unrated;

  const BillingSummary({
    required this.period,
    required this.currency,
    required this.lines,
    required this.totalMicros,
    required this.total,
    required this.provisional,
    required this.unrated,
  });

  factory BillingSummary.fromJson(Map<String, dynamic> json) => BillingSummary(
        period: json["period"] as String,
        currency: json["currency"] as String,
        lines: (json["lines"] as List<dynamic>).map((e) => BillingSummaryLinesItem.fromJson(e as Map<String, dynamic>)).toList(),
        totalMicros: (json["totalMicros"] as num).toInt(),
        total: json["total"] as String,
        provisional: (json["provisional"] as num).toInt(),
        unrated: (json["unrated"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "period": period,
        "currency": currency,
        "lines": lines.map((e) => e.toJson()).toList(),
        "totalMicros": totalMicros,
        "total": total,
        "provisional": provisional,
        "unrated": unrated,
      };
}

class BillingSummaryLinesItem {
  final String kind;
  final String? direction;
  final num quantity;
  final String unit;
  final int amountMicros;
  final String amount;

  const BillingSummaryLinesItem({
    required this.kind,
    this.direction,
    required this.quantity,
    required this.unit,
    required this.amountMicros,
    required this.amount,
  });

  factory BillingSummaryLinesItem.fromJson(Map<String, dynamic> json) => BillingSummaryLinesItem(
        kind: json["kind"] as String,
        direction: json["direction"] == null ? null : json["direction"] as String,
        quantity: json["quantity"] as num,
        unit: json["unit"] as String,
        amountMicros: (json["amountMicros"] as num).toInt(),
        amount: json["amount"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        if (direction != null) "direction": direction!,
        "quantity": quantity,
        "unit": unit,
        "amountMicros": amountMicros,
        "amount": amount,
      };
}

/// A call as the application sees it (also the `data` of call webhook events).
class Call {
  final String id;
  final String state;
  final String direction;
  final String from;
  final String to;
  final String? did;
  final String? tenantId;
  final String? voiceAccountId;
  final String createdAt;
  final String? ringingAt;
  final String? answeredAt;
  final String? endedAt;
  final int? talkSeconds;
  final String? endReason;
  final Map<String, String> metadata;

  const Call({
    required this.id,
    required this.state,
    required this.direction,
    required this.from,
    required this.to,
    this.did,
    this.tenantId,
    this.voiceAccountId,
    required this.createdAt,
    this.ringingAt,
    this.answeredAt,
    this.endedAt,
    this.talkSeconds,
    this.endReason,
    required this.metadata,
  });

  factory Call.fromJson(Map<String, dynamic> json) => Call(
        id: json["id"] as String,
        state: json["state"] as String,
        direction: json["direction"] as String,
        from: json["from"] as String,
        to: json["to"] as String,
        did: json["did"] == null ? null : json["did"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        createdAt: json["createdAt"] as String,
        ringingAt: json["ringingAt"] == null ? null : json["ringingAt"] as String,
        answeredAt: json["answeredAt"] == null ? null : json["answeredAt"] as String,
        endedAt: json["endedAt"] == null ? null : json["endedAt"] as String,
        talkSeconds: json["talkSeconds"] == null ? null : (json["talkSeconds"] as num).toInt(),
        endReason: json["endReason"] == null ? null : json["endReason"] as String,
        metadata: (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "state": state,
        "direction": direction,
        "from": from,
        "to": to,
        if (did != null) "did": did!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        "createdAt": createdAt,
        if (ringingAt != null) "ringingAt": ringingAt!,
        if (answeredAt != null) "answeredAt": answeredAt!,
        if (endedAt != null) "endedAt": endedAt!,
        if (talkSeconds != null) "talkSeconds": talkSeconds!,
        if (endReason != null) "endReason": endReason!,
        "metadata": metadata.map((k, v) => MapEntry(k, v)),
      };
}

class ChannelsUsage {
  final int activeCalls;
  final int originating;
  final int maxConcurrentCalls;
  final int callsPerMinute;
  final ChannelsUsageVoiceAccounts voiceAccounts;

  const ChannelsUsage({
    required this.activeCalls,
    required this.originating,
    required this.maxConcurrentCalls,
    required this.callsPerMinute,
    required this.voiceAccounts,
  });

  factory ChannelsUsage.fromJson(Map<String, dynamic> json) => ChannelsUsage(
        activeCalls: (json["activeCalls"] as num).toInt(),
        originating: (json["originating"] as num).toInt(),
        maxConcurrentCalls: (json["maxConcurrentCalls"] as num).toInt(),
        callsPerMinute: (json["callsPerMinute"] as num).toInt(),
        voiceAccounts: ChannelsUsageVoiceAccounts.fromJson(json["voiceAccounts"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "activeCalls": activeCalls,
        "originating": originating,
        "maxConcurrentCalls": maxConcurrentCalls,
        "callsPerMinute": callsPerMinute,
        "voiceAccounts": voiceAccounts.toJson(),
      };
}

class ChannelsUsageVoiceAccounts {
  final int count;
  final int max;

  const ChannelsUsageVoiceAccounts({
    required this.count,
    required this.max,
  });

  factory ChannelsUsageVoiceAccounts.fromJson(Map<String, dynamic> json) => ChannelsUsageVoiceAccounts(
        count: (json["count"] as num).toInt(),
        max: (json["max"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "count": count,
        "max": max,
      };
}

class CreateCallRequest {
  final String voiceAccountId;
  final String destination;
  final String? mode;
  final Map<String, String>? metadata;

  const CreateCallRequest({
    required this.voiceAccountId,
    required this.destination,
    this.mode,
    this.metadata,
  });

  factory CreateCallRequest.fromJson(Map<String, dynamic> json) => CreateCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        destination: json["destination"] as String,
        mode: json["mode"] == null ? null : json["mode"] as String,
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "destination": destination,
        if (mode != null) "mode": mode!,
        if (metadata != null) "metadata": metadata!.map((k, v) => MapEntry(k, v)),
      };
}

class CreateCallResponse {
  final String callId;
  final String status;

  const CreateCallResponse({
    required this.callId,
    required this.status,
  });

  factory CreateCallResponse.fromJson(Map<String, dynamic> json) => CreateCallResponse(
        callId: json["callId"] as String,
        status: json["status"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "status": status,
      };
}

class CreateVoiceAccountRequest {
  final String tenantId;
  final String displayName;
  final String? externalRef;
  final String? outboundDid;
  final List<String>? allowedPrefixes;
  final List<String>? codecs;
  final int? maxContacts;

  const CreateVoiceAccountRequest({
    required this.tenantId,
    required this.displayName,
    this.externalRef,
    this.outboundDid,
    this.allowedPrefixes,
    this.codecs,
    this.maxContacts,
  });

  factory CreateVoiceAccountRequest.fromJson(Map<String, dynamic> json) => CreateVoiceAccountRequest(
        tenantId: json["tenantId"] as String,
        displayName: json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        outboundDid: json["outboundDid"] == null ? null : json["outboundDid"] as String,
        allowedPrefixes: json["allowedPrefixes"] == null ? null : (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
        codecs: json["codecs"] == null ? null : (json["codecs"] as List<dynamic>).map((e) => e as String).toList(),
        maxContacts: json["maxContacts"] == null ? null : (json["maxContacts"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "tenantId": tenantId,
        "displayName": displayName,
        if (externalRef != null) "externalRef": externalRef!,
        if (outboundDid != null) "outboundDid": outboundDid!,
        if (allowedPrefixes != null) "allowedPrefixes": allowedPrefixes!.map((e) => e).toList(),
        if (codecs != null) "codecs": codecs!.map((e) => e).toList(),
        if (maxContacts != null) "maxContacts": maxContacts!,
      };
}

/// A number allocated to the application.
class Did {
  final String number;
  final String? tenantId;
  final String label;
  final String? inboundVoiceAccountId;
  final bool usableAsCallerId;

  const Did({
    required this.number,
    this.tenantId,
    required this.label,
    this.inboundVoiceAccountId,
    required this.usableAsCallerId,
  });

  factory Did.fromJson(Map<String, dynamic> json) => Did(
        number: json["number"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        label: json["label"] as String,
        inboundVoiceAccountId: json["inboundVoiceAccountId"] == null ? null : json["inboundVoiceAccountId"] as String,
        usableAsCallerId: json["usableAsCallerId"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        if (tenantId != null) "tenantId": tenantId!,
        "label": label,
        if (inboundVoiceAccountId != null) "inboundVoiceAccountId": inboundVoiceAccountId!,
        "usableAsCallerId": usableAsCallerId,
      };
}

/// Every failure uses this envelope.
class ErrorEnvelope {
  final ErrorEnvelopeError error;
  final String? requestId;

  const ErrorEnvelope({
    required this.error,
    this.requestId,
  });

  factory ErrorEnvelope.fromJson(Map<String, dynamic> json) => ErrorEnvelope(
        error: ErrorEnvelopeError.fromJson(json["error"] as Map<String, dynamic>),
        requestId: json["requestId"] == null ? null : json["requestId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "error": error.toJson(),
        if (requestId != null) "requestId": requestId!,
      };
}

class ErrorEnvelopeError {
  final String code;
  final String message;

  const ErrorEnvelopeError({
    required this.code,
    required this.message,
  });

  factory ErrorEnvelopeError.fromJson(Map<String, dynamic> json) => ErrorEnvelopeError(
        code: json["code"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "code": code,
        "message": message,
      };
}

class HangupCallRequest {
  final String? reason;

  const HangupCallRequest({
    this.reason,
  });

  factory HangupCallRequest.fromJson(Map<String, dynamic> json) => HangupCallRequest(
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (reason != null) "reason": reason!,
      };
}

class HangupCallResponse {
  final bool ok;

  const HangupCallResponse({
    required this.ok,
  });

  factory HangupCallResponse.fromJson(Map<String, dynamic> json) => HangupCallResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class HealthResponse {
  final String status;

  const HealthResponse({
    required this.status,
  });

  factory HealthResponse.fromJson(Map<String, dynamic> json) => HealthResponse(
        status: json["status"] as String,
      );

  Map<String, dynamic> toJson() => {
        "status": status,
      };
}

class ListCallsResponse {
  final List<Call> items;
  final String? nextCursor;

  const ListCallsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListCallsResponse.fromJson(Map<String, dynamic> json) => ListCallsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Call.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListDidsResponse {
  final List<Did> items;
  final String? nextCursor;

  const ListDidsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListDidsResponse.fromJson(Map<String, dynamic> json) => ListDidsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Did.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListStatementsResponse {
  final List<UsageStatement> items;
  final String? nextCursor;

  const ListStatementsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListStatementsResponse.fromJson(Map<String, dynamic> json) => ListStatementsResponse(
        items: (json["items"] as List<dynamic>).map((e) => UsageStatement.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListTenantsResponse {
  final List<Tenant> items;
  final String? nextCursor;

  const ListTenantsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListTenantsResponse.fromJson(Map<String, dynamic> json) => ListTenantsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Tenant.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListVoiceAccountsResponse {
  final List<VoiceAccount> items;
  final String? nextCursor;

  const ListVoiceAccountsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListVoiceAccountsResponse.fromJson(Map<String, dynamic> json) => ListVoiceAccountsResponse(
        items: (json["items"] as List<dynamic>).map((e) => VoiceAccount.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListWebhooksResponse {
  final List<ListWebhooksResponseWebhooksItem> webhooks;

  const ListWebhooksResponse({
    required this.webhooks,
  });

  factory ListWebhooksResponse.fromJson(Map<String, dynamic> json) => ListWebhooksResponse(
        webhooks: (json["webhooks"] as List<dynamic>).map((e) => ListWebhooksResponseWebhooksItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "webhooks": webhooks.map((e) => e.toJson()).toList(),
      };
}

class ListWebhooksResponseWebhooksItem {
  final String id;
  final String url;
  final List<String> events;
  final bool enabled;

  const ListWebhooksResponseWebhooksItem({
    required this.id,
    required this.url,
    required this.events,
    required this.enabled,
  });

  factory ListWebhooksResponseWebhooksItem.fromJson(Map<String, dynamic> json) => ListWebhooksResponseWebhooksItem(
        id: json["id"] as String,
        url: json["url"] as String,
        events: (json["events"] as List<dynamic>).map((e) => e as String).toList(),
        enabled: json["enabled"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "url": url,
        "events": events.map((e) => e).toList(),
        "enabled": enabled,
      };
}

class Me {
  final MeApplication application;
  final List<String> scopes;
  final MeLimits limits;

  const Me({
    required this.application,
    required this.scopes,
    required this.limits,
  });

  factory Me.fromJson(Map<String, dynamic> json) => Me(
        application: MeApplication.fromJson(json["application"] as Map<String, dynamic>),
        scopes: (json["scopes"] as List<dynamic>).map((e) => e as String).toList(),
        limits: MeLimits.fromJson(json["limits"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "application": application.toJson(),
        "scopes": scopes.map((e) => e).toList(),
        "limits": limits.toJson(),
      };
}

class MeApplication {
  final String id;
  final String name;
  final String kind;
  final String status;
  final Map<String, dynamic> mapping;

  const MeApplication({
    required this.id,
    required this.name,
    required this.kind,
    required this.status,
    required this.mapping,
  });

  factory MeApplication.fromJson(Map<String, dynamic> json) => MeApplication(
        id: json["id"] as String,
        name: json["name"] as String,
        kind: json["kind"] as String,
        status: json["status"] as String,
        mapping: json["mapping"] as Map<String, dynamic>,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "kind": kind,
        "status": status,
        "mapping": mapping,
      };
}

class MeLimits {
  final int maxVoiceAccounts;
  final int maxConcurrentCalls;
  final int callsPerMinute;
  final int requestsPerMinute;
  final bool allowOutbound;
  final List<String> allowedPrefixes;

  const MeLimits({
    required this.maxVoiceAccounts,
    required this.maxConcurrentCalls,
    required this.callsPerMinute,
    required this.requestsPerMinute,
    required this.allowOutbound,
    required this.allowedPrefixes,
  });

  factory MeLimits.fromJson(Map<String, dynamic> json) => MeLimits(
        maxVoiceAccounts: (json["maxVoiceAccounts"] as num).toInt(),
        maxConcurrentCalls: (json["maxConcurrentCalls"] as num).toInt(),
        callsPerMinute: (json["callsPerMinute"] as num).toInt(),
        requestsPerMinute: (json["requestsPerMinute"] as num).toInt(),
        allowOutbound: json["allowOutbound"] as bool,
        allowedPrefixes: (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "maxVoiceAccounts": maxVoiceAccounts,
        "maxConcurrentCalls": maxConcurrentCalls,
        "callsPerMinute": callsPerMinute,
        "requestsPerMinute": requestsPerMinute,
        "allowOutbound": allowOutbound,
        "allowedPrefixes": allowedPrefixes.map((e) => e).toList(),
      };
}

/// A number on the opt-out list.
class OptOutEntry {
  final String number;
  final String scope;
  final String createdAt;

  const OptOutEntry({
    required this.number,
    required this.scope,
    required this.createdAt,
  });

  factory OptOutEntry.fromJson(Map<String, dynamic> json) => OptOutEntry(
        number: json["number"] as String,
        scope: json["scope"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        "scope": scope,
        "createdAt": createdAt,
      };
}

/// Whether calls to the number from applications are refused.
class OptOutLookup {
  final String number;
  final bool optedOut;
  final String? scope;

  const OptOutLookup({
    required this.number,
    required this.optedOut,
    this.scope,
  });

  factory OptOutLookup.fromJson(Map<String, dynamic> json) => OptOutLookup(
        number: json["number"] as String,
        optedOut: json["optedOut"] as bool,
        scope: json["scope"] == null ? null : json["scope"] as String,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        "optedOut": optedOut,
        if (scope != null) "scope": scope!,
      };
}

/// A business unit of the application. `usable` is false when it is disabled or its externalRef left the application mapping.
class Tenant {
  final String id;
  final String name;
  final String externalRef;
  final String? agencyId;
  final String status;
  final bool usable;

  const Tenant({
    required this.id,
    required this.name,
    required this.externalRef,
    this.agencyId,
    required this.status,
    required this.usable,
  });

  factory Tenant.fromJson(Map<String, dynamic> json) => Tenant(
        id: json["id"] as String,
        name: json["name"] as String,
        externalRef: json["externalRef"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        status: json["status"] as String,
        usable: json["usable"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "externalRef": externalRef,
        if (agencyId != null) "agencyId": agencyId!,
        "status": status,
        "usable": usable,
      };
}

class TokenRequest {
  final String grantType;
  final String? clientId;
  final String? clientSecret;
  final String? scope;

  const TokenRequest({
    required this.grantType,
    this.clientId,
    this.clientSecret,
    this.scope,
  });

  factory TokenRequest.fromJson(Map<String, dynamic> json) => TokenRequest(
        grantType: json["grant_type"] as String,
        clientId: json["client_id"] == null ? null : json["client_id"] as String,
        clientSecret: json["client_secret"] == null ? null : json["client_secret"] as String,
        scope: json["scope"] == null ? null : json["scope"] as String,
      );

  Map<String, dynamic> toJson() => {
        "grant_type": grantType,
        if (clientId != null) "client_id": clientId!,
        if (clientSecret != null) "client_secret": clientSecret!,
        if (scope != null) "scope": scope!,
      };
}

class TokenResponse {
  final String accessToken;
  final String tokenType;
  final int expiresIn;
  final String scope;

  const TokenResponse({
    required this.accessToken,
    required this.tokenType,
    required this.expiresIn,
    required this.scope,
  });

  factory TokenResponse.fromJson(Map<String, dynamic> json) => TokenResponse(
        accessToken: json["access_token"] as String,
        tokenType: json["token_type"] as String,
        expiresIn: (json["expires_in"] as num).toInt(),
        scope: json["scope"] as String,
      );

  Map<String, dynamic> toJson() => {
        "access_token": accessToken,
        "token_type": tokenType,
        "expires_in": expiresIn,
        "scope": scope,
      };
}

class UpdateVoiceAccountRequest {
  final String? displayName;
  final String? externalRef;

  const UpdateVoiceAccountRequest({
    this.displayName,
    this.externalRef,
  });

  factory UpdateVoiceAccountRequest.fromJson(Map<String, dynamic> json) => UpdateVoiceAccountRequest(
        displayName: json["displayName"] == null ? null : json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (displayName != null) "displayName": displayName!,
        if (externalRef != null) "externalRef": externalRef!,
      };
}

/// Counts for one UTC day. Request counters may lag by up to 10 s.
class UsageDay {
  final String day;
  final int apiRequests;
  final int apiRateLimited;
  final int callsInbound;
  final int callsOutbound;
  final int callsInternal;
  final int callsAnswered;
  final int callsMissed;
  final int callsFailed;
  final int talkSeconds;
  final int originateRequests;
  final int originateRefused;
  final int originateFailed;
  final int webhookDelivered;
  final int webhookFailedAttempts;
  final int webhookDead;
  final int wsEventsSent;

  const UsageDay({
    required this.day,
    required this.apiRequests,
    required this.apiRateLimited,
    required this.callsInbound,
    required this.callsOutbound,
    required this.callsInternal,
    required this.callsAnswered,
    required this.callsMissed,
    required this.callsFailed,
    required this.talkSeconds,
    required this.originateRequests,
    required this.originateRefused,
    required this.originateFailed,
    required this.webhookDelivered,
    required this.webhookFailedAttempts,
    required this.webhookDead,
    required this.wsEventsSent,
  });

  factory UsageDay.fromJson(Map<String, dynamic> json) => UsageDay(
        day: json["day"] as String,
        apiRequests: (json["apiRequests"] as num).toInt(),
        apiRateLimited: (json["apiRateLimited"] as num).toInt(),
        callsInbound: (json["callsInbound"] as num).toInt(),
        callsOutbound: (json["callsOutbound"] as num).toInt(),
        callsInternal: (json["callsInternal"] as num).toInt(),
        callsAnswered: (json["callsAnswered"] as num).toInt(),
        callsMissed: (json["callsMissed"] as num).toInt(),
        callsFailed: (json["callsFailed"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        originateRequests: (json["originateRequests"] as num).toInt(),
        originateRefused: (json["originateRefused"] as num).toInt(),
        originateFailed: (json["originateFailed"] as num).toInt(),
        webhookDelivered: (json["webhookDelivered"] as num).toInt(),
        webhookFailedAttempts: (json["webhookFailedAttempts"] as num).toInt(),
        webhookDead: (json["webhookDead"] as num).toInt(),
        wsEventsSent: (json["wsEventsSent"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "day": day,
        "apiRequests": apiRequests,
        "apiRateLimited": apiRateLimited,
        "callsInbound": callsInbound,
        "callsOutbound": callsOutbound,
        "callsInternal": callsInternal,
        "callsAnswered": callsAnswered,
        "callsMissed": callsMissed,
        "callsFailed": callsFailed,
        "talkSeconds": talkSeconds,
        "originateRequests": originateRequests,
        "originateRefused": originateRefused,
        "originateFailed": originateFailed,
        "webhookDelivered": webhookDelivered,
        "webhookFailedAttempts": webhookFailedAttempts,
        "webhookDead": webhookDead,
        "wsEventsSent": wsEventsSent,
      };
}

class UsageResponse {
  final String from;
  final String to;
  final List<UsageDay> items;
  final UsageTotals totals;

  const UsageResponse({
    required this.from,
    required this.to,
    required this.items,
    required this.totals,
  });

  factory UsageResponse.fromJson(Map<String, dynamic> json) => UsageResponse(
        from: json["from"] as String,
        to: json["to"] as String,
        items: (json["items"] as List<dynamic>).map((e) => UsageDay.fromJson(e as Map<String, dynamic>)).toList(),
        totals: UsageTotals.fromJson(json["totals"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "from": from,
        "to": to,
        "items": items.map((e) => e.toJson()).toList(),
        "totals": totals.toJson(),
      };
}

/// A usage statement issued by the owner for one closed month. It is not a tax invoice.
class UsageStatement {
  final String id;
  final String number;
  final String state;
  final String period;
  final String currency;
  final List<UsageStatementLinesItem> lines;
  final int subtotalMicros;
  final String subtotal;
  final int taxBps;
  final String taxLabel;
  final int taxMicros;
  final String tax;
  final int totalMicros;
  final String total;
  final String issuedAt;
  final String? voidedAt;
  final String disclaimer;

  const UsageStatement({
    required this.id,
    required this.number,
    required this.state,
    required this.period,
    required this.currency,
    required this.lines,
    required this.subtotalMicros,
    required this.subtotal,
    required this.taxBps,
    required this.taxLabel,
    required this.taxMicros,
    required this.tax,
    required this.totalMicros,
    required this.total,
    required this.issuedAt,
    this.voidedAt,
    required this.disclaimer,
  });

  factory UsageStatement.fromJson(Map<String, dynamic> json) => UsageStatement(
        id: json["id"] as String,
        number: json["number"] as String,
        state: json["state"] as String,
        period: json["period"] as String,
        currency: json["currency"] as String,
        lines: (json["lines"] as List<dynamic>).map((e) => UsageStatementLinesItem.fromJson(e as Map<String, dynamic>)).toList(),
        subtotalMicros: (json["subtotalMicros"] as num).toInt(),
        subtotal: json["subtotal"] as String,
        taxBps: (json["taxBps"] as num).toInt(),
        taxLabel: json["taxLabel"] as String,
        taxMicros: (json["taxMicros"] as num).toInt(),
        tax: json["tax"] as String,
        totalMicros: (json["totalMicros"] as num).toInt(),
        total: json["total"] as String,
        issuedAt: json["issuedAt"] as String,
        voidedAt: json["voidedAt"] == null ? null : json["voidedAt"] as String,
        disclaimer: json["disclaimer"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "number": number,
        "state": state,
        "period": period,
        "currency": currency,
        "lines": lines.map((e) => e.toJson()).toList(),
        "subtotalMicros": subtotalMicros,
        "subtotal": subtotal,
        "taxBps": taxBps,
        "taxLabel": taxLabel,
        "taxMicros": taxMicros,
        "tax": tax,
        "totalMicros": totalMicros,
        "total": total,
        "issuedAt": issuedAt,
        if (voidedAt != null) "voidedAt": voidedAt!,
        "disclaimer": disclaimer,
      };
}

class UsageStatementLinesItem {
  final String kind;
  final String description;
  final num quantity;
  final String unit;
  final int amountMicros;
  final String amount;

  const UsageStatementLinesItem({
    required this.kind,
    required this.description,
    required this.quantity,
    required this.unit,
    required this.amountMicros,
    required this.amount,
  });

  factory UsageStatementLinesItem.fromJson(Map<String, dynamic> json) => UsageStatementLinesItem(
        kind: json["kind"] as String,
        description: json["description"] as String,
        quantity: json["quantity"] as num,
        unit: json["unit"] as String,
        amountMicros: (json["amountMicros"] as num).toInt(),
        amount: json["amount"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        "description": description,
        "quantity": quantity,
        "unit": unit,
        "amountMicros": amountMicros,
        "amount": amount,
      };
}

class UsageTotals {
  final int apiRequests;
  final int apiRateLimited;
  final int callsInbound;
  final int callsOutbound;
  final int callsInternal;
  final int callsAnswered;
  final int callsMissed;
  final int callsFailed;
  final int talkSeconds;
  final int originateRequests;
  final int originateRefused;
  final int originateFailed;
  final int webhookDelivered;
  final int webhookFailedAttempts;
  final int webhookDead;
  final int wsEventsSent;

  const UsageTotals({
    required this.apiRequests,
    required this.apiRateLimited,
    required this.callsInbound,
    required this.callsOutbound,
    required this.callsInternal,
    required this.callsAnswered,
    required this.callsMissed,
    required this.callsFailed,
    required this.talkSeconds,
    required this.originateRequests,
    required this.originateRefused,
    required this.originateFailed,
    required this.webhookDelivered,
    required this.webhookFailedAttempts,
    required this.webhookDead,
    required this.wsEventsSent,
  });

  factory UsageTotals.fromJson(Map<String, dynamic> json) => UsageTotals(
        apiRequests: (json["apiRequests"] as num).toInt(),
        apiRateLimited: (json["apiRateLimited"] as num).toInt(),
        callsInbound: (json["callsInbound"] as num).toInt(),
        callsOutbound: (json["callsOutbound"] as num).toInt(),
        callsInternal: (json["callsInternal"] as num).toInt(),
        callsAnswered: (json["callsAnswered"] as num).toInt(),
        callsMissed: (json["callsMissed"] as num).toInt(),
        callsFailed: (json["callsFailed"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        originateRequests: (json["originateRequests"] as num).toInt(),
        originateRefused: (json["originateRefused"] as num).toInt(),
        originateFailed: (json["originateFailed"] as num).toInt(),
        webhookDelivered: (json["webhookDelivered"] as num).toInt(),
        webhookFailedAttempts: (json["webhookFailedAttempts"] as num).toInt(),
        webhookDead: (json["webhookDead"] as num).toInt(),
        wsEventsSent: (json["wsEventsSent"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "apiRequests": apiRequests,
        "apiRateLimited": apiRateLimited,
        "callsInbound": callsInbound,
        "callsOutbound": callsOutbound,
        "callsInternal": callsInternal,
        "callsAnswered": callsAnswered,
        "callsMissed": callsMissed,
        "callsFailed": callsFailed,
        "talkSeconds": talkSeconds,
        "originateRequests": originateRequests,
        "originateRefused": originateRefused,
        "originateFailed": originateFailed,
        "webhookDelivered": webhookDelivered,
        "webhookFailedAttempts": webhookFailedAttempts,
        "webhookDead": webhookDead,
        "wsEventsSent": wsEventsSent,
      };
}

/// A SIP account for one agent. It works once `state` is `active` (the owner applied the SIP configuration).
class VoiceAccount {
  final String id;
  final String tenantId;
  final String? externalRef;
  final String displayName;
  final String state;
  final bool credentialsPending;
  final bool enabled;
  final VoiceAccountSip sip;
  final VoiceAccountOutbound? outbound;
  final String createdAt;
  final String updatedAt;

  const VoiceAccount({
    required this.id,
    required this.tenantId,
    this.externalRef,
    required this.displayName,
    required this.state,
    required this.credentialsPending,
    required this.enabled,
    required this.sip,
    this.outbound,
    required this.createdAt,
    required this.updatedAt,
  });

  factory VoiceAccount.fromJson(Map<String, dynamic> json) => VoiceAccount(
        id: json["id"] as String,
        tenantId: json["tenantId"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        displayName: json["displayName"] as String,
        state: json["state"] as String,
        credentialsPending: json["credentialsPending"] as bool,
        enabled: json["enabled"] as bool,
        sip: VoiceAccountSip.fromJson(json["sip"] as Map<String, dynamic>),
        outbound: json["outbound"] == null ? null : VoiceAccountOutbound.fromJson(json["outbound"] as Map<String, dynamic>),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "tenantId": tenantId,
        if (externalRef != null) "externalRef": externalRef!,
        "displayName": displayName,
        "state": state,
        "credentialsPending": credentialsPending,
        "enabled": enabled,
        "sip": sip.toJson(),
        if (outbound != null) "outbound": outbound!.toJson(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class VoiceAccountCreated {
  final VoiceAccount voiceAccount;
  final VoiceAccountCreatedSip sip;
  final String notice;
  final bool? secretRedacted;

  const VoiceAccountCreated({
    required this.voiceAccount,
    required this.sip,
    required this.notice,
    this.secretRedacted,
  });

  factory VoiceAccountCreated.fromJson(Map<String, dynamic> json) => VoiceAccountCreated(
        voiceAccount: VoiceAccount.fromJson(json["voiceAccount"] as Map<String, dynamic>),
        sip: VoiceAccountCreatedSip.fromJson(json["sip"] as Map<String, dynamic>),
        notice: json["notice"] as String,
        secretRedacted: json["secretRedacted"] == null ? null : json["secretRedacted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccount": voiceAccount.toJson(),
        "sip": sip.toJson(),
        "notice": notice,
        if (secretRedacted != null) "secretRedacted": secretRedacted!,
      };
}

class VoiceAccountCreatedSip {
  final String username;
  final String? password;
  final String? domain;
  final int port;
  final List<String> transports;

  const VoiceAccountCreatedSip({
    required this.username,
    this.password,
    this.domain,
    required this.port,
    required this.transports,
  });

  factory VoiceAccountCreatedSip.fromJson(Map<String, dynamic> json) => VoiceAccountCreatedSip(
        username: json["username"] as String,
        password: json["password"] == null ? null : json["password"] as String,
        domain: json["domain"] == null ? null : json["domain"] as String,
        port: (json["port"] as num).toInt(),
        transports: (json["transports"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        if (password != null) "password": password!,
        if (domain != null) "domain": domain!,
        "port": port,
        "transports": transports.map((e) => e).toList(),
      };
}

class VoiceAccountOutbound {
  final String callerId;
  final List<String> allowedPrefixes;

  const VoiceAccountOutbound({
    required this.callerId,
    required this.allowedPrefixes,
  });

  factory VoiceAccountOutbound.fromJson(Map<String, dynamic> json) => VoiceAccountOutbound(
        callerId: json["callerId"] as String,
        allowedPrefixes: (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "callerId": callerId,
        "allowedPrefixes": allowedPrefixes.map((e) => e).toList(),
      };
}

class VoiceAccountSip {
  final String username;
  final String extension;

  const VoiceAccountSip({
    required this.username,
    required this.extension,
  });

  factory VoiceAccountSip.fromJson(Map<String, dynamic> json) => VoiceAccountSip(
        username: json["username"] as String,
        extension: json["extension"] as String,
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        "extension": extension,
      };
}
