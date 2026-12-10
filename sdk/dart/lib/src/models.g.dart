// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.6.1
// ignore_for_file: unnecessary_cast, unnecessary_null_comparison

/// Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key.
const Map<String, Map<String, Object?>> operations = {
  "activeCalls": {'method': "get", 'path': "/v1/calls/active", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "answerCall": {'method': "post", 'path': "/v1/calls/{id}/answer", 'scope': "calls:control", 'idempotent': false, 'status': 200},
  "channelsUsage": {'method': "get", 'path': "/v1/channels/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "createCall": {'method': "post", 'path': "/v1/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "createVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': true, 'status': 201},
  "createWebrtcSession": {'method': "post", 'path': "/v1/webrtc/session", 'scope': "webrtc:session", 'idempotent': false, 'status': 200},
  "disableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/disable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "enableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/enable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "getCall": {'method': "get", 'path': "/v1/calls/{id}", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallRing": {'method': "get", 'path': "/v1/calls/{id}/ring", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getDevice": {'method': "get", 'path': "/v1/devices/{id}", 'scope': "devices:write", 'idempotent': false, 'status': 200},
  "getTenant": {'method': "get", 'path': "/v1/tenants/{id}", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "getVoiceAccount": {'method': "get", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "hangupCall": {'method': "post", 'path': "/v1/calls/{id}/hangup", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "health": {'method': "get", 'path': "/v1/health", 'scope': null, 'idempotent': false, 'status': 200},
  "listCalls": {'method': "get", 'path': "/v1/calls", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "listDevices": {'method': "get", 'path': "/v1/devices", 'scope': "devices:write", 'idempotent': false, 'status': 200},
  "listDids": {'method': "get", 'path': "/v1/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listTenants": {'method': "get", 'path': "/v1/tenants", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listVoiceAccounts": {'method': "get", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "listWebhooks": {'method': "get", 'path': "/v1/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "me": {'method': "get", 'path': "/v1/me", 'scope': null, 'idempotent': false, 'status': 200},
  "openapi": {'method': "get", 'path': "/v1/openapi.json", 'scope': null, 'idempotent': false, 'status': 200},
  "registerDevice": {'method': "post", 'path': "/v1/devices/register", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "rejectCall": {'method': "post", 'path': "/v1/calls/{id}/reject", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "rejoinCall": {'method': "post", 'path': "/v1/calls/{id}/rejoin", 'scope': "calls:control", 'idempotent': false, 'status': 200},
  "revokeDevice": {'method': "post", 'path': "/v1/devices/{id}/revoke", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "rotateVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/rotate", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "token": {'method': "post", 'path': "/v1/auth/token", 'scope': null, 'idempotent': false, 'status': 200},
  "updateDeviceToken": {'method': "post", 'path': "/v1/devices/{id}/token", 'scope': "devices:write", 'idempotent': true, 'status': 200},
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

class AnswerCallRequest {
  final String voiceAccountId;
  final String? deviceId;

  const AnswerCallRequest({
    required this.voiceAccountId,
    this.deviceId,
  });

  factory AnswerCallRequest.fromJson(Map<String, dynamic> json) => AnswerCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        deviceId: json["deviceId"] == null ? null : json["deviceId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (deviceId != null) "deviceId": deviceId!,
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
  final bool? webrtc;
  final String? incomingMode;

  const CreateVoiceAccountRequest({
    required this.tenantId,
    required this.displayName,
    this.externalRef,
    this.outboundDid,
    this.allowedPrefixes,
    this.codecs,
    this.maxContacts,
    this.webrtc,
    this.incomingMode,
  });

  factory CreateVoiceAccountRequest.fromJson(Map<String, dynamic> json) => CreateVoiceAccountRequest(
        tenantId: json["tenantId"] as String,
        displayName: json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        outboundDid: json["outboundDid"] == null ? null : json["outboundDid"] as String,
        allowedPrefixes: json["allowedPrefixes"] == null ? null : (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
        codecs: json["codecs"] == null ? null : (json["codecs"] as List<dynamic>).map((e) => e as String).toList(),
        maxContacts: json["maxContacts"] == null ? null : (json["maxContacts"] as num).toInt(),
        webrtc: json["webrtc"] == null ? null : json["webrtc"] as bool,
        incomingMode: json["incomingMode"] == null ? null : json["incomingMode"] as String,
      );

  Map<String, dynamic> toJson() => {
        "tenantId": tenantId,
        "displayName": displayName,
        if (externalRef != null) "externalRef": externalRef!,
        if (outboundDid != null) "outboundDid": outboundDid!,
        if (allowedPrefixes != null) "allowedPrefixes": allowedPrefixes!.map((e) => e).toList(),
        if (codecs != null) "codecs": codecs!.map((e) => e).toList(),
        if (maxContacts != null) "maxContacts": maxContacts!,
        if (webrtc != null) "webrtc": webrtc!,
        if (incomingMode != null) "incomingMode": incomingMode!,
      };
}

class CreateWebrtcSessionRequest {
  final String voiceAccountId;

  const CreateWebrtcSessionRequest({
    required this.voiceAccountId,
  });

  factory CreateWebrtcSessionRequest.fromJson(Map<String, dynamic> json) => CreateWebrtcSessionRequest(
        voiceAccountId: json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
      };
}

/// A phone or browser of a voice account. The push token is stored encrypted and only its last characters are shown.
class Device {
  final String id;
  final String voiceAccountId;
  final String tenantId;
  final String installationId;
  final String platform;
  final String? label;
  final String? appVersion;
  final DevicePush push;
  final String state;
  final String? revokedAt;
  final String lastSeenAt;
  final String createdAt;
  final String updatedAt;

  const Device({
    required this.id,
    required this.voiceAccountId,
    required this.tenantId,
    required this.installationId,
    required this.platform,
    this.label,
    this.appVersion,
    required this.push,
    required this.state,
    this.revokedAt,
    required this.lastSeenAt,
    required this.createdAt,
    required this.updatedAt,
  });

  factory Device.fromJson(Map<String, dynamic> json) => Device(
        id: json["id"] as String,
        voiceAccountId: json["voiceAccountId"] as String,
        tenantId: json["tenantId"] as String,
        installationId: json["installationId"] as String,
        platform: json["platform"] as String,
        label: json["label"] == null ? null : json["label"] as String,
        appVersion: json["appVersion"] == null ? null : json["appVersion"] as String,
        push: DevicePush.fromJson(json["push"] as Map<String, dynamic>),
        state: json["state"] as String,
        revokedAt: json["revokedAt"] == null ? null : json["revokedAt"] as String,
        lastSeenAt: json["lastSeenAt"] as String,
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "voiceAccountId": voiceAccountId,
        "tenantId": tenantId,
        "installationId": installationId,
        "platform": platform,
        if (label != null) "label": label!,
        if (appVersion != null) "appVersion": appVersion!,
        "push": push.toJson(),
        "state": state,
        if (revokedAt != null) "revokedAt": revokedAt!,
        "lastSeenAt": lastSeenAt,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class DevicePush {
  final String kind;
  final String? environment;
  final String? tokenSuffix;

  const DevicePush({
    required this.kind,
    this.environment,
    this.tokenSuffix,
  });

  factory DevicePush.fromJson(Map<String, dynamic> json) => DevicePush(
        kind: json["kind"] as String,
        environment: json["environment"] == null ? null : json["environment"] as String,
        tokenSuffix: json["tokenSuffix"] == null ? null : json["tokenSuffix"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        if (environment != null) "environment": environment!,
        if (tokenSuffix != null) "tokenSuffix": tokenSuffix!,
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

/// One RTCIceServer entry. `username`/`credential` are short-lived TURN credentials; never log or store them.
class IceServer {
  final List<String> urls;
  final String? username;
  final String? credential;

  const IceServer({
    required this.urls,
    this.username,
    this.credential,
  });

  factory IceServer.fromJson(Map<String, dynamic> json) => IceServer(
        urls: (json["urls"] as List<dynamic>).map((e) => e as String).toList(),
        username: json["username"] == null ? null : json["username"] as String,
        credential: json["credential"] == null ? null : json["credential"] as String,
      );

  Map<String, dynamic> toJson() => {
        "urls": urls.map((e) => e).toList(),
        if (username != null) "username": username!,
        if (credential != null) "credential": credential!,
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

class ListDevicesResponse {
  final List<Device> items;
  final String? nextCursor;

  const ListDevicesResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListDevicesResponse.fromJson(Map<String, dynamic> json) => ListDevicesResponse(
        items: (json["items"] as List<dynamic>).map((e) => Device.fromJson(e as Map<String, dynamic>)).toList(),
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
  final MeLimitsRing ring;

  const MeLimits({
    required this.maxVoiceAccounts,
    required this.maxConcurrentCalls,
    required this.callsPerMinute,
    required this.requestsPerMinute,
    required this.allowOutbound,
    required this.allowedPrefixes,
    required this.ring,
  });

  factory MeLimits.fromJson(Map<String, dynamic> json) => MeLimits(
        maxVoiceAccounts: (json["maxVoiceAccounts"] as num).toInt(),
        maxConcurrentCalls: (json["maxConcurrentCalls"] as num).toInt(),
        callsPerMinute: (json["callsPerMinute"] as num).toInt(),
        requestsPerMinute: (json["requestsPerMinute"] as num).toInt(),
        allowOutbound: json["allowOutbound"] as bool,
        allowedPrefixes: (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
        ring: MeLimitsRing.fromJson(json["ring"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "maxVoiceAccounts": maxVoiceAccounts,
        "maxConcurrentCalls": maxConcurrentCalls,
        "callsPerMinute": callsPerMinute,
        "requestsPerMinute": requestsPerMinute,
        "allowOutbound": allowOutbound,
        "allowedPrefixes": allowedPrefixes.map((e) => e).toList(),
        "ring": ring.toJson(),
      };
}

class MeLimitsRing {
  final bool enabled;
  final int ringTimeoutSec;
  final int joinTimeoutSec;
  final int reconnectSec;
  final String fallback;
  final bool directPush;
  final String pushTargets;
  final int maxDevicesPerVoiceAccount;

  const MeLimitsRing({
    required this.enabled,
    required this.ringTimeoutSec,
    required this.joinTimeoutSec,
    required this.reconnectSec,
    required this.fallback,
    required this.directPush,
    required this.pushTargets,
    required this.maxDevicesPerVoiceAccount,
  });

  factory MeLimitsRing.fromJson(Map<String, dynamic> json) => MeLimitsRing(
        enabled: json["enabled"] as bool,
        ringTimeoutSec: (json["ringTimeoutSec"] as num).toInt(),
        joinTimeoutSec: (json["joinTimeoutSec"] as num).toInt(),
        reconnectSec: (json["reconnectSec"] as num).toInt(),
        fallback: json["fallback"] as String,
        directPush: json["directPush"] as bool,
        pushTargets: json["pushTargets"] as String,
        maxDevicesPerVoiceAccount: (json["maxDevicesPerVoiceAccount"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "enabled": enabled,
        "ringTimeoutSec": ringTimeoutSec,
        "joinTimeoutSec": joinTimeoutSec,
        "reconnectSec": reconnectSec,
        "fallback": fallback,
        "directPush": directPush,
        "pushTargets": pushTargets,
        "maxDevicesPerVoiceAccount": maxDevicesPerVoiceAccount,
      };
}

/// For the claiming device only. `join.token` is single use and expires at `join.expiresAt`; never log or store it. The device sends a SIP INVITE to `extension` with the header `header: <token>`.
class MediaSession {
  final String callId;
  final String state;
  final MediaSessionJoin join;
  final MediaSessionSip sip;
  final List<IceServer> iceServers;
  final String iceTransportPolicy;
  final String credentialsExpireAt;

  const MediaSession({
    required this.callId,
    required this.state,
    required this.join,
    required this.sip,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.credentialsExpireAt,
  });

  factory MediaSession.fromJson(Map<String, dynamic> json) => MediaSession(
        callId: json["callId"] as String,
        state: json["state"] as String,
        join: MediaSessionJoin.fromJson(json["join"] as Map<String, dynamic>),
        sip: MediaSessionSip.fromJson(json["sip"] as Map<String, dynamic>),
        iceServers: (json["iceServers"] as List<dynamic>).map((e) => IceServer.fromJson(e as Map<String, dynamic>)).toList(),
        iceTransportPolicy: json["iceTransportPolicy"] as String,
        credentialsExpireAt: json["credentialsExpireAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        "join": join.toJson(),
        "sip": sip.toJson(),
        "iceServers": iceServers.map((e) => e.toJson()).toList(),
        "iceTransportPolicy": iceTransportPolicy,
        "credentialsExpireAt": credentialsExpireAt,
      };
}

class MediaSessionJoin {
  final String token;
  final String header;
  final String extension;
  final String expiresAt;

  const MediaSessionJoin({
    required this.token,
    required this.header,
    required this.extension,
    required this.expiresAt,
  });

  factory MediaSessionJoin.fromJson(Map<String, dynamic> json) => MediaSessionJoin(
        token: json["token"] as String,
        header: json["header"] as String,
        extension: json["extension"] as String,
        expiresAt: json["expiresAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "token": token,
        "header": header,
        "extension": extension,
        "expiresAt": expiresAt,
      };
}

class MediaSessionSip {
  final String? wssUrl;
  final String domain;
  final String username;
  final String extension;
  final bool certificateTrusted;

  const MediaSessionSip({
    this.wssUrl,
    required this.domain,
    required this.username,
    required this.extension,
    required this.certificateTrusted,
  });

  factory MediaSessionSip.fromJson(Map<String, dynamic> json) => MediaSessionSip(
        wssUrl: json["wssUrl"] == null ? null : json["wssUrl"] as String,
        domain: json["domain"] as String,
        username: json["username"] as String,
        extension: json["extension"] as String,
        certificateTrusted: json["certificateTrusted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        if (wssUrl != null) "wssUrl": wssUrl!,
        "domain": domain,
        "username": username,
        "extension": extension,
        "certificateTrusted": certificateTrusted,
      };
}

class RegisterDeviceRequest {
  final String voiceAccountId;
  final String installationId;
  final String platform;
  final dynamic push;
  final String? label;
  final String? appVersion;

  const RegisterDeviceRequest({
    required this.voiceAccountId,
    required this.installationId,
    required this.platform,
    this.push,
    this.label,
    this.appVersion,
  });

  factory RegisterDeviceRequest.fromJson(Map<String, dynamic> json) => RegisterDeviceRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        installationId: json["installationId"] as String,
        platform: json["platform"] as String,
        push: json["push"],
        label: json["label"] == null ? null : json["label"] as String,
        appVersion: json["appVersion"] == null ? null : json["appVersion"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "installationId": installationId,
        "platform": platform,
        "push": push,
        if (label != null) "label": label!,
        if (appVersion != null) "appVersion": appVersion!,
      };
}

class RegisterDeviceResponse {
  final Device device;
  final bool created;

  const RegisterDeviceResponse({
    required this.device,
    required this.created,
  });

  factory RegisterDeviceResponse.fromJson(Map<String, dynamic> json) => RegisterDeviceResponse(
        device: Device.fromJson(json["device"] as Map<String, dynamic>),
        created: json["created"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "device": device.toJson(),
        "created": created,
      };
}

class RejectCallRequest {
  final String? reason;

  const RejectCallRequest({
    this.reason,
  });

  factory RejectCallRequest.fromJson(Map<String, dynamic> json) => RejectCallRequest(
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (reason != null) "reason": reason!,
      };
}

class RejectCallResponse {
  final bool ok;

  const RejectCallResponse({
    required this.ok,
  });

  factory RejectCallResponse.fromJson(Map<String, dynamic> json) => RejectCallResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class RejoinCallRequest {
  final String voiceAccountId;
  final String? deviceId;

  const RejoinCallRequest({
    required this.voiceAccountId,
    this.deviceId,
  });

  factory RejoinCallRequest.fromJson(Map<String, dynamic> json) => RejoinCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        deviceId: json["deviceId"] == null ? null : json["deviceId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (deviceId != null) "deviceId": deviceId!,
      };
}

/// The offer of an incoming call to the application's devices.
class RingSession {
  final String callId;
  final String state;
  final String? endCause;
  final String offeredAt;
  final String expiresAt;
  final String targetVoiceAccountId;
  final RingSessionClaim? claim;
  final String? joinExpiresAt;
  final String? connectedAt;
  final String? reconnectDeadline;

  const RingSession({
    required this.callId,
    required this.state,
    this.endCause,
    required this.offeredAt,
    required this.expiresAt,
    required this.targetVoiceAccountId,
    this.claim,
    this.joinExpiresAt,
    this.connectedAt,
    this.reconnectDeadline,
  });

  factory RingSession.fromJson(Map<String, dynamic> json) => RingSession(
        callId: json["callId"] as String,
        state: json["state"] as String,
        endCause: json["endCause"] == null ? null : json["endCause"] as String,
        offeredAt: json["offeredAt"] as String,
        expiresAt: json["expiresAt"] as String,
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
        claim: json["claim"] == null ? null : RingSessionClaim.fromJson(json["claim"] as Map<String, dynamic>),
        joinExpiresAt: json["joinExpiresAt"] == null ? null : json["joinExpiresAt"] as String,
        connectedAt: json["connectedAt"] == null ? null : json["connectedAt"] as String,
        reconnectDeadline: json["reconnectDeadline"] == null ? null : json["reconnectDeadline"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        if (endCause != null) "endCause": endCause!,
        "offeredAt": offeredAt,
        "expiresAt": expiresAt,
        "targetVoiceAccountId": targetVoiceAccountId,
        if (claim != null) "claim": claim!.toJson(),
        if (joinExpiresAt != null) "joinExpiresAt": joinExpiresAt!,
        if (connectedAt != null) "connectedAt": connectedAt!,
        if (reconnectDeadline != null) "reconnectDeadline": reconnectDeadline!,
      };
}

class RingSessionClaim {
  final String voiceAccountId;
  final String? deviceId;
  final String claimedAt;

  const RingSessionClaim({
    required this.voiceAccountId,
    this.deviceId,
    required this.claimedAt,
  });

  factory RingSessionClaim.fromJson(Map<String, dynamic> json) => RingSessionClaim(
        voiceAccountId: json["voiceAccountId"] as String,
        deviceId: json["deviceId"] == null ? null : json["deviceId"] as String,
        claimedAt: json["claimedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (deviceId != null) "deviceId": deviceId!,
        "claimedAt": claimedAt,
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

class UpdateDeviceTokenRequest {
  final dynamic push;

  const UpdateDeviceTokenRequest({
    this.push,
  });

  factory UpdateDeviceTokenRequest.fromJson(Map<String, dynamic> json) => UpdateDeviceTokenRequest(
        push: json["push"],
      );

  Map<String, dynamic> toJson() => {
        "push": push,
      };
}

class UpdateVoiceAccountRequest {
  final String? displayName;
  final String? externalRef;
  final bool? webrtc;
  final String? incomingMode;

  const UpdateVoiceAccountRequest({
    this.displayName,
    this.externalRef,
    this.webrtc,
    this.incomingMode,
  });

  factory UpdateVoiceAccountRequest.fromJson(Map<String, dynamic> json) => UpdateVoiceAccountRequest(
        displayName: json["displayName"] == null ? null : json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        webrtc: json["webrtc"] == null ? null : json["webrtc"] as bool,
        incomingMode: json["incomingMode"] == null ? null : json["incomingMode"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (displayName != null) "displayName": displayName!,
        if (externalRef != null) "externalRef": externalRef!,
        if (webrtc != null) "webrtc": webrtc!,
        if (incomingMode != null) "incomingMode": incomingMode!,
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
  final bool webrtc;
  final String incomingMode;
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
    required this.webrtc,
    required this.incomingMode,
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
        webrtc: json["webrtc"] as bool,
        incomingMode: json["incomingMode"] as String,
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
        "webrtc": webrtc,
        "incomingMode": incomingMode,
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
  final String? wssUrl;

  const VoiceAccountCreatedSip({
    required this.username,
    this.password,
    this.domain,
    required this.port,
    required this.transports,
    this.wssUrl,
  });

  factory VoiceAccountCreatedSip.fromJson(Map<String, dynamic> json) => VoiceAccountCreatedSip(
        username: json["username"] as String,
        password: json["password"] == null ? null : json["password"] as String,
        domain: json["domain"] == null ? null : json["domain"] as String,
        port: (json["port"] as num).toInt(),
        transports: (json["transports"] as List<dynamic>).map((e) => e as String).toList(),
        wssUrl: json["wssUrl"] == null ? null : json["wssUrl"] as String,
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        if (password != null) "password": password!,
        if (domain != null) "domain": domain!,
        "port": port,
        "transports": transports.map((e) => e).toList(),
        if (wssUrl != null) "wssUrl": wssUrl!,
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

/// Signalling and ICE details for a WebRTC client. The SIP password is never returned: the device holds the voice-account credential the application delivered to it.
class WebrtcSession {
  final String voiceAccountId;
  final WebrtcSessionSip sip;
  final List<IceServer> iceServers;
  final String iceTransportPolicy;
  final String expiresAt;
  final int ttlSeconds;

  const WebrtcSession({
    required this.voiceAccountId,
    required this.sip,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory WebrtcSession.fromJson(Map<String, dynamic> json) => WebrtcSession(
        voiceAccountId: json["voiceAccountId"] as String,
        sip: WebrtcSessionSip.fromJson(json["sip"] as Map<String, dynamic>),
        iceServers: (json["iceServers"] as List<dynamic>).map((e) => IceServer.fromJson(e as Map<String, dynamic>)).toList(),
        iceTransportPolicy: json["iceTransportPolicy"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "sip": sip.toJson(),
        "iceServers": iceServers.map((e) => e.toJson()).toList(),
        "iceTransportPolicy": iceTransportPolicy,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}

class WebrtcSessionSip {
  final String wssUrl;
  final String domain;
  final String username;
  final String extension;
  final bool certificateTrusted;

  const WebrtcSessionSip({
    required this.wssUrl,
    required this.domain,
    required this.username,
    required this.extension,
    required this.certificateTrusted,
  });

  factory WebrtcSessionSip.fromJson(Map<String, dynamic> json) => WebrtcSessionSip(
        wssUrl: json["wssUrl"] as String,
        domain: json["domain"] as String,
        username: json["username"] as String,
        extension: json["extension"] as String,
        certificateTrusted: json["certificateTrusted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "wssUrl": wssUrl,
        "domain": domain,
        "username": username,
        "extension": extension,
        "certificateTrusted": certificateTrusted,
      };
}
