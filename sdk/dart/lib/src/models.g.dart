// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.7.0
// ignore_for_file: unnecessary_cast, unnecessary_null_comparison

/// Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key.
const Map<String, Map<String, Object?>> operations = {
  "activeCalls": {'method': "get", 'path': "/v1/calls/active", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "addOptOut": {'method': "post", 'path': "/v1/compliance/opt-outs", 'scope': "compliance:write", 'idempotent': false, 'status': 201},
  "answerCall": {'method': "post", 'path': "/v1/calls/{id}/answer", 'scope': "calls:control", 'idempotent': false, 'status': 200},
  "billingSummary": {'method': "get", 'path': "/v1/billing/summary", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "channelsUsage": {'method': "get", 'path': "/v1/channels/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "createAiAgent": {'method': "post", 'path': "/v1/ai/agents", 'scope': "ai:manage", 'idempotent': true, 'status': 200},
  "createCall": {'method': "post", 'path': "/v1/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "createIvrFlow": {'method': "post", 'path': "/v1/ivr/flows", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "createVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': true, 'status': 201},
  "createWebrtcSession": {'method': "post", 'path': "/v1/webrtc/session", 'scope': "webrtc:session", 'idempotent': false, 'status': 200},
  "createWebrtcWsTicket": {'method': "post", 'path': "/v1/webrtc/ws-ticket", 'scope': "webrtc:session", 'idempotent': false, 'status': 200},
  "createWhatsAppCall": {'method': "post", 'path': "/v1/whatsapp/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "disableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/disable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "enableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/enable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "getAiAgent": {'method': "get", 'path': "/v1/ai/agents/{id}", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "getCall": {'method': "get", 'path': "/v1/calls/{id}", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallPermission": {'method': "get", 'path': "/v1/integrations/meta/connections/{id}/permissions/{waId}", 'scope': "whatsapp:permissions", 'idempotent': false, 'status': 200},
  "getCallRing": {'method': "get", 'path': "/v1/calls/{id}/ring", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallTranscript": {'method': "get", 'path': "/v1/calls/{id}/transcript", 'scope': "transcripts:read", 'idempotent': false, 'status': 200},
  "getDevice": {'method': "get", 'path': "/v1/devices/{id}", 'scope': "devices:write", 'idempotent': false, 'status': 200},
  "getIvrFlow": {'method': "get", 'path': "/v1/ivr/flows/{id}", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "getMetaConnection": {'method': "get", 'path': "/v1/integrations/meta/connections/{id}", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "getOptOut": {'method': "get", 'path': "/v1/compliance/opt-outs/{number}", 'scope': "compliance:write", 'idempotent': false, 'status': 200},
  "getStatement": {'method': "get", 'path': "/v1/billing/statements/{id}", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "getTenant": {'method': "get", 'path': "/v1/tenants/{id}", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "getVoiceAccount": {'method': "get", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "hangupCall": {'method': "post", 'path': "/v1/calls/{id}/hangup", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "health": {'method': "get", 'path': "/v1/health", 'scope': null, 'idempotent': false, 'status': 200},
  "listAiAgents": {'method': "get", 'path': "/v1/ai/agents", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "listAiDisclosureTemplates": {'method': "get", 'path': "/v1/ai/disclosure-templates", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "listBizenlyWorkstations": {'method': "get", 'path': "/v1/bizenly/workstations", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listCalls": {'method': "get", 'path': "/v1/calls", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "listDevices": {'method': "get", 'path': "/v1/devices", 'scope': "devices:write", 'idempotent': false, 'status': 200},
  "listDidRoutes": {'method': "get", 'path': "/v1/did-routes", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listDids": {'method': "get", 'path': "/v1/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listIvrFlows": {'method': "get", 'path': "/v1/ivr/flows", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listMetaConnections": {'method': "get", 'path': "/v1/integrations/meta/connections", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "listStatements": {'method': "get", 'path': "/v1/billing/statements", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "listTenants": {'method': "get", 'path': "/v1/tenants", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listVoiceAccounts": {'method': "get", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "listWebhooks": {'method': "get", 'path': "/v1/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "me": {'method': "get", 'path': "/v1/me", 'scope': null, 'idempotent': false, 'status': 200},
  "openapi": {'method': "get", 'path': "/v1/openapi.json", 'scope': null, 'idempotent': false, 'status': 200},
  "provisionBizenlyWorkstation": {'method': "post", 'path': "/v1/bizenly/workstations/{workstationId}/provision", 'scope': "tenants:provision", 'idempotent': true, 'status': 200},
  "provisionMeta": {'method': "post", 'path': "/v1/integrations/meta/connections", 'scope': "meta:provision", 'idempotent': true, 'status': 200},
  "publishAiAgent": {'method': "post", 'path': "/v1/ai/agents/{id}/publish", 'scope': "ai:manage", 'idempotent': true, 'status': 200},
  "publishIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/publish", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "registerDevice": {'method': "post", 'path': "/v1/devices/register", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "rejectCall": {'method': "post", 'path': "/v1/calls/{id}/reject", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "rejoinCall": {'method': "post", 'path': "/v1/calls/{id}/rejoin", 'scope': "calls:control", 'idempotent': false, 'status': 200},
  "relayMetaWebhook": {'method': "post", 'path': "/v1/integrations/meta/webhook-relay", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "requestCallPermission": {'method': "post", 'path': "/v1/integrations/meta/connections/{id}/permission-requests", 'scope': "whatsapp:permissions", 'idempotent': true, 'status': 200},
  "resolveBizenlyStorefront": {'method': "get", 'path': "/v1/bizenly/storefronts/resolve", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "revokeDevice": {'method': "post", 'path': "/v1/devices/{id}/revoke", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "rollbackIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/rollback", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "rotateVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/rotate", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "setDidRoute": {'method': "post", 'path': "/v1/did-routes", 'scope': "numbers:route", 'idempotent': true, 'status': 200},
  "setMetaRoute": {'method': "patch", 'path': "/v1/integrations/meta/connections/{id}/route", 'scope': "numbers:route", 'idempotent': false, 'status': 200},
  "startCallAi": {'method': "post", 'path': "/v1/calls/{id}/ai/start", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "startCallTranslation": {'method': "post", 'path': "/v1/calls/{id}/translation/start", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "stopCallAi": {'method': "post", 'path': "/v1/calls/{id}/ai/stop", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "stopCallTranslation": {'method': "post", 'path': "/v1/calls/{id}/translation/stop", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "token": {'method': "post", 'path': "/v1/auth/token", 'scope': null, 'idempotent': false, 'status': 200},
  "updateAiAgentDraft": {'method': "patch", 'path': "/v1/ai/agents/{id}/draft", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "updateDeviceToken": {'method': "post", 'path': "/v1/devices/{id}/token", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "updateIvrFlowDraft": {'method': "patch", 'path': "/v1/ivr/flows/{id}/draft", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "updateVoiceAccount": {'method': "patch", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "usage": {'method': "get", 'path': "/v1/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "waapiStatus": {'method': "get", 'path': "/v1/waapi/status", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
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

/// A voice agent or translator owned by the application. Calls use the published version.
class AiAgent {
  final String id;
  final String kind;
  final String name;
  final String? tenantId;
  final int draftRev;
  final int? publishedVersion;
  final bool archived;
  final int errorCount;
  final int warningCount;
  final List<String> languages;
  final String createdAt;
  final String updatedAt;

  const AiAgent({
    required this.id,
    required this.kind,
    required this.name,
    this.tenantId,
    required this.draftRev,
    this.publishedVersion,
    required this.archived,
    required this.errorCount,
    required this.warningCount,
    required this.languages,
    required this.createdAt,
    required this.updatedAt,
  });

  factory AiAgent.fromJson(Map<String, dynamic> json) => AiAgent(
        id: json["id"] as String,
        kind: json["kind"] as String,
        name: json["name"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        archived: json["archived"] as bool,
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "kind": kind,
        "name": name,
        if (tenantId != null) "tenantId": tenantId!,
        "draftRev": draftRev,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        "archived": archived,
        "errorCount": errorCount,
        "warningCount": warningCount,
        "languages": languages.map((e) => e).toList(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class AiAgentDetail {
  final String id;
  final String kind;
  final String name;
  final String? tenantId;
  final int draftRev;
  final int? publishedVersion;
  final bool archived;
  final int errorCount;
  final int warningCount;
  final List<String> languages;
  final String createdAt;
  final String updatedAt;
  final Map<String, dynamic> config;
  final List<AiIssue> issues;
  final List<AiAgentVersion> versions;

  const AiAgentDetail({
    required this.id,
    required this.kind,
    required this.name,
    this.tenantId,
    required this.draftRev,
    this.publishedVersion,
    required this.archived,
    required this.errorCount,
    required this.warningCount,
    required this.languages,
    required this.createdAt,
    required this.updatedAt,
    required this.config,
    required this.issues,
    required this.versions,
  });

  factory AiAgentDetail.fromJson(Map<String, dynamic> json) => AiAgentDetail(
        id: json["id"] as String,
        kind: json["kind"] as String,
        name: json["name"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        archived: json["archived"] as bool,
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
        config: json["config"] as Map<String, dynamic>,
        issues: (json["issues"] as List<dynamic>).map((e) => AiIssue.fromJson(e as Map<String, dynamic>)).toList(),
        versions: (json["versions"] as List<dynamic>).map((e) => AiAgentVersion.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "kind": kind,
        "name": name,
        if (tenantId != null) "tenantId": tenantId!,
        "draftRev": draftRev,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        "archived": archived,
        "errorCount": errorCount,
        "warningCount": warningCount,
        "languages": languages.map((e) => e).toList(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
        "config": config,
        "issues": issues.map((e) => e.toJson()).toList(),
        "versions": versions.map((e) => e.toJson()).toList(),
      };
}

class AiAgentVersion {
  final int version;
  final String createdAt;
  final String note;
  final bool published;

  const AiAgentVersion({
    required this.version,
    required this.createdAt,
    required this.note,
    required this.published,
  });

  factory AiAgentVersion.fromJson(Map<String, dynamic> json) => AiAgentVersion(
        version: (json["version"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        note: json["note"] as String,
        published: json["published"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "version": version,
        "createdAt": createdAt,
        "note": note,
        "published": published,
      };
}

/// An owner-approved AI disclosure template. An agent publishes with `disclosureTemplateId` to speak its text.
class AiDisclosureTemplate {
  final String id;
  final String name;
  final int version;
  final List<String> languages;

  const AiDisclosureTemplate({
    required this.id,
    required this.name,
    required this.version,
    required this.languages,
  });

  factory AiDisclosureTemplate.fromJson(Map<String, dynamic> json) => AiDisclosureTemplate(
        id: json["id"] as String,
        name: json["name"] as String,
        version: (json["version"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "version": version,
        "languages": languages.map((e) => e).toList(),
      };
}

class AiIssue {
  final String severity;
  final String code;
  final String? nodeId;
  final String path;
  final String message;

  const AiIssue({
    required this.severity,
    required this.code,
    this.nodeId,
    required this.path,
    required this.message,
  });

  factory AiIssue.fromJson(Map<String, dynamic> json) => AiIssue(
        severity: json["severity"] as String,
        code: json["code"] as String,
        nodeId: json["nodeId"] == null ? null : json["nodeId"] as String,
        path: json["path"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "severity": severity,
        "code": code,
        if (nodeId != null) "nodeId": nodeId!,
        "path": path,
        "message": message,
      };
}

/// Machine-generated transcript. Every segment and the summary are marked as AI generated; they may contain errors.
class AiTranscript {
  final String id;
  final String callId;
  final String source;
  final String state;
  final bool aiGenerated;
  final List<String> languages;
  final String createdAt;
  final String? completedAt;
  final List<AiTranscriptSegmentsItem> segments;
  final AiTranscriptSummary? summary;

  const AiTranscript({
    required this.id,
    required this.callId,
    required this.source,
    required this.state,
    required this.aiGenerated,
    required this.languages,
    required this.createdAt,
    this.completedAt,
    required this.segments,
    this.summary,
  });

  factory AiTranscript.fromJson(Map<String, dynamic> json) => AiTranscript(
        id: json["id"] as String,
        callId: json["callId"] as String,
        source: json["source"] as String,
        state: json["state"] as String,
        aiGenerated: json["aiGenerated"] as bool,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        createdAt: json["createdAt"] as String,
        completedAt: json["completedAt"] == null ? null : json["completedAt"] as String,
        segments: (json["segments"] as List<dynamic>).map((e) => AiTranscriptSegmentsItem.fromJson(e as Map<String, dynamic>)).toList(),
        summary: json["summary"] == null ? null : AiTranscriptSummary.fromJson(json["summary"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "callId": callId,
        "source": source,
        "state": state,
        "aiGenerated": aiGenerated,
        "languages": languages.map((e) => e).toList(),
        "createdAt": createdAt,
        if (completedAt != null) "completedAt": completedAt!,
        "segments": segments.map((e) => e.toJson()).toList(),
        if (summary != null) "summary": summary!.toJson(),
      };
}

class AiTranscriptSegmentsItem {
  final int seq;
  final String speaker;
  final String? lang;
  final String text;
  final AiTranscriptSegmentsItemTranslation? translation;
  final int startMs;
  final int endMs;
  final bool aiGenerated;
  final bool interrupted;

  const AiTranscriptSegmentsItem({
    required this.seq,
    required this.speaker,
    this.lang,
    required this.text,
    this.translation,
    required this.startMs,
    required this.endMs,
    required this.aiGenerated,
    required this.interrupted,
  });

  factory AiTranscriptSegmentsItem.fromJson(Map<String, dynamic> json) => AiTranscriptSegmentsItem(
        seq: (json["seq"] as num).toInt(),
        speaker: json["speaker"] as String,
        lang: json["lang"] == null ? null : json["lang"] as String,
        text: json["text"] as String,
        translation: json["translation"] == null ? null : AiTranscriptSegmentsItemTranslation.fromJson(json["translation"] as Map<String, dynamic>),
        startMs: (json["startMs"] as num).toInt(),
        endMs: (json["endMs"] as num).toInt(),
        aiGenerated: json["aiGenerated"] as bool,
        interrupted: json["interrupted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "seq": seq,
        "speaker": speaker,
        if (lang != null) "lang": lang!,
        "text": text,
        if (translation != null) "translation": translation!.toJson(),
        "startMs": startMs,
        "endMs": endMs,
        "aiGenerated": aiGenerated,
        "interrupted": interrupted,
      };
}

class AiTranscriptSegmentsItemTranslation {
  final String lang;
  final String text;

  const AiTranscriptSegmentsItemTranslation({
    required this.lang,
    required this.text,
  });

  factory AiTranscriptSegmentsItemTranslation.fromJson(Map<String, dynamic> json) => AiTranscriptSegmentsItemTranslation(
        lang: json["lang"] as String,
        text: json["text"] as String,
      );

  Map<String, dynamic> toJson() => {
        "lang": lang,
        "text": text,
      };
}

class AiTranscriptSummary {
  final String id;
  final String text;
  final String language;
  final bool aiGenerated;
  final String label;
  final String createdAt;

  const AiTranscriptSummary({
    required this.id,
    required this.text,
    required this.language,
    required this.aiGenerated,
    required this.label,
    required this.createdAt,
  });

  factory AiTranscriptSummary.fromJson(Map<String, dynamic> json) => AiTranscriptSummary(
        id: json["id"] as String,
        text: json["text"] as String,
        language: json["language"] as String,
        aiGenerated: json["aiGenerated"] as bool,
        label: json["label"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "text": text,
        "language": language,
        "aiGenerated": aiGenerated,
        "label": label,
        "createdAt": createdAt,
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

/// A workstation of the application mapping with its tenant and storefront hostnames.
class BizenlyWorkstation {
  final String workstationId;
  final String? agencyId;
  final String? tenantId;
  final String? tenantStatus;
  final int voiceAccounts;
  final List<String> storefronts;

  const BizenlyWorkstation({
    required this.workstationId,
    this.agencyId,
    this.tenantId,
    this.tenantStatus,
    required this.voiceAccounts,
    required this.storefronts,
  });

  factory BizenlyWorkstation.fromJson(Map<String, dynamic> json) => BizenlyWorkstation(
        workstationId: json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        tenantStatus: json["tenantStatus"] == null ? null : json["tenantStatus"] as String,
        voiceAccounts: (json["voiceAccounts"] as num).toInt(),
        storefronts: (json["storefronts"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (agencyId != null) "agencyId": agencyId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (tenantStatus != null) "tenantStatus": tenantStatus!,
        "voiceAccounts": voiceAccounts,
        "storefronts": storefronts.map((e) => e).toList(),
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
  final String channel;
  final CallWhatsapp? whatsapp;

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
    required this.channel,
    this.whatsapp,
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
        channel: json["channel"] as String,
        whatsapp: json["whatsapp"] == null ? null : CallWhatsapp.fromJson(json["whatsapp"] as Map<String, dynamic>),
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
        "channel": channel,
        if (whatsapp != null) "whatsapp": whatsapp!.toJson(),
      };
}

class CallWhatsapp {
  final String connectionId;
  final String phoneNumberId;
  final String? callId;

  const CallWhatsapp({
    required this.connectionId,
    required this.phoneNumberId,
    this.callId,
  });

  factory CallWhatsapp.fromJson(Map<String, dynamic> json) => CallWhatsapp(
        connectionId: json["connectionId"] as String,
        phoneNumberId: json["phoneNumberId"] as String,
        callId: json["callId"] == null ? null : json["callId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "connectionId": connectionId,
        "phoneNumberId": phoneNumberId,
        if (callId != null) "callId": callId!,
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

class CreateAiAgentRequest {
  final String kind;
  final String name;
  final String? tenantId;

  const CreateAiAgentRequest({
    required this.kind,
    required this.name,
    this.tenantId,
  });

  factory CreateAiAgentRequest.fromJson(Map<String, dynamic> json) => CreateAiAgentRequest(
        kind: json["kind"] as String,
        name: json["name"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        "name": name,
        if (tenantId != null) "tenantId": tenantId!,
      };
}

class CreateCallRequest {
  final String voiceAccountId;
  final String destination;
  final String? mode;
  final String? aiAgentId;
  final String? language;
  final Map<String, String>? metadata;

  const CreateCallRequest({
    required this.voiceAccountId,
    required this.destination,
    this.mode,
    this.aiAgentId,
    this.language,
    this.metadata,
  });

  factory CreateCallRequest.fromJson(Map<String, dynamic> json) => CreateCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        destination: json["destination"] as String,
        mode: json["mode"] == null ? null : json["mode"] as String,
        aiAgentId: json["aiAgentId"] == null ? null : json["aiAgentId"] as String,
        language: json["language"] == null ? null : json["language"] as String,
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "destination": destination,
        if (mode != null) "mode": mode!,
        if (aiAgentId != null) "aiAgentId": aiAgentId!,
        if (language != null) "language": language!,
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

class CreateIvrFlowRequest {
  final String name;
  final String? description;
  final String? tenantId;
  final List<String> languages;
  final String defaultLanguage;
  final List<CreateIvrFlowRequestPromptsItem>? prompts;

  const CreateIvrFlowRequest({
    required this.name,
    this.description,
    this.tenantId,
    required this.languages,
    required this.defaultLanguage,
    this.prompts,
  });

  factory CreateIvrFlowRequest.fromJson(Map<String, dynamic> json) => CreateIvrFlowRequest(
        name: json["name"] as String,
        description: json["description"] == null ? null : json["description"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        defaultLanguage: json["defaultLanguage"] as String,
        prompts: json["prompts"] == null ? null : (json["prompts"] as List<dynamic>).map((e) => CreateIvrFlowRequestPromptsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "name": name,
        if (description != null) "description": description!,
        if (tenantId != null) "tenantId": tenantId!,
        "languages": languages.map((e) => e).toList(),
        "defaultLanguage": defaultLanguage,
        if (prompts != null) "prompts": prompts!.map((e) => e.toJson()).toList(),
      };
}

class CreateIvrFlowRequestPromptsItem {
  final String key;
  final String lang;
  final String text;

  const CreateIvrFlowRequestPromptsItem({
    required this.key,
    required this.lang,
    required this.text,
  });

  factory CreateIvrFlowRequestPromptsItem.fromJson(Map<String, dynamic> json) => CreateIvrFlowRequestPromptsItem(
        key: json["key"] as String,
        lang: json["lang"] as String,
        text: json["text"] as String,
      );

  Map<String, dynamic> toJson() => {
        "key": key,
        "lang": lang,
        "text": text,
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

class CreateWebrtcWsTicketRequest {
  final String voiceAccountId;

  const CreateWebrtcWsTicketRequest({
    required this.voiceAccountId,
  });

  factory CreateWebrtcWsTicketRequest.fromJson(Map<String, dynamic> json) => CreateWebrtcWsTicketRequest(
        voiceAccountId: json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
      };
}

class CreateWhatsAppCallRequest {
  final String connectionId;
  final String voiceAccountId;
  final String to;
  final Map<String, String>? metadata;

  const CreateWhatsAppCallRequest({
    required this.connectionId,
    required this.voiceAccountId,
    required this.to,
    this.metadata,
  });

  factory CreateWhatsAppCallRequest.fromJson(Map<String, dynamic> json) => CreateWhatsAppCallRequest(
        connectionId: json["connectionId"] as String,
        voiceAccountId: json["voiceAccountId"] as String,
        to: json["to"] as String,
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "connectionId": connectionId,
        "voiceAccountId": voiceAccountId,
        "to": to,
        if (metadata != null) "metadata": metadata!.map((k, v) => MapEntry(k, v)),
      };
}

class CreateWhatsAppCallResponse {
  final String id;
  final String state;
  final String to;
  final String connectionId;
  final String voiceAccountId;

  const CreateWhatsAppCallResponse({
    required this.id,
    required this.state,
    required this.to,
    required this.connectionId,
    required this.voiceAccountId,
  });

  factory CreateWhatsAppCallResponse.fromJson(Map<String, dynamic> json) => CreateWhatsAppCallResponse(
        id: json["id"] as String,
        state: json["state"] as String,
        to: json["to"] as String,
        connectionId: json["connectionId"] as String,
        voiceAccountId: json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "state": state,
        "to": to,
        "connectionId": connectionId,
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

/// The routing of one of the application's numbers. `apply_required`: the owner must apply the SIP configuration before the route takes effect.
class DidRoute {
  final String did;
  final String label;
  final String trunk;
  final dynamic target;
  final String effective;

  const DidRoute({
    required this.did,
    required this.label,
    required this.trunk,
    this.target,
    required this.effective,
  });

  factory DidRoute.fromJson(Map<String, dynamic> json) => DidRoute(
        did: json["did"] as String,
        label: json["label"] as String,
        trunk: json["trunk"] as String,
        target: json["target"],
        effective: json["effective"] as String,
      );

  Map<String, dynamic> toJson() => {
        "did": did,
        "label": label,
        "trunk": trunk,
        "target": target,
        "effective": effective,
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

/// An IVR flow owned by the application. Calls use the published version.
class IvrFlow {
  final String id;
  final String name;
  final String description;
  final String? tenantId;
  final List<String> languages;
  final String defaultLanguage;
  final int draftRev;
  final String draftUpdatedAt;
  final int? publishedVersion;
  final String? publishedAt;
  final bool archived;
  final List<String> routedDids;
  final int errorCount;
  final int warningCount;
  final String createdAt;
  final String updatedAt;

  const IvrFlow({
    required this.id,
    required this.name,
    required this.description,
    this.tenantId,
    required this.languages,
    required this.defaultLanguage,
    required this.draftRev,
    required this.draftUpdatedAt,
    this.publishedVersion,
    this.publishedAt,
    required this.archived,
    required this.routedDids,
    required this.errorCount,
    required this.warningCount,
    required this.createdAt,
    required this.updatedAt,
  });

  factory IvrFlow.fromJson(Map<String, dynamic> json) => IvrFlow(
        id: json["id"] as String,
        name: json["name"] as String,
        description: json["description"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        defaultLanguage: json["defaultLanguage"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        draftUpdatedAt: json["draftUpdatedAt"] as String,
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        publishedAt: json["publishedAt"] == null ? null : json["publishedAt"] as String,
        archived: json["archived"] as bool,
        routedDids: (json["routedDids"] as List<dynamic>).map((e) => e as String).toList(),
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "description": description,
        if (tenantId != null) "tenantId": tenantId!,
        "languages": languages.map((e) => e).toList(),
        "defaultLanguage": defaultLanguage,
        "draftRev": draftRev,
        "draftUpdatedAt": draftUpdatedAt,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        if (publishedAt != null) "publishedAt": publishedAt!,
        "archived": archived,
        "routedDids": routedDids.map((e) => e).toList(),
        "errorCount": errorCount,
        "warningCount": warningCount,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class IvrFlowDetail {
  final String id;
  final String name;
  final String description;
  final String? tenantId;
  final List<String> languages;
  final String defaultLanguage;
  final int draftRev;
  final String draftUpdatedAt;
  final int? publishedVersion;
  final String? publishedAt;
  final bool archived;
  final List<String> routedDids;
  final int errorCount;
  final int warningCount;
  final String createdAt;
  final String updatedAt;
  final dynamic graph;
  final List<IvrIssue> issues;
  final List<IvrVersion> versions;

  const IvrFlowDetail({
    required this.id,
    required this.name,
    required this.description,
    this.tenantId,
    required this.languages,
    required this.defaultLanguage,
    required this.draftRev,
    required this.draftUpdatedAt,
    this.publishedVersion,
    this.publishedAt,
    required this.archived,
    required this.routedDids,
    required this.errorCount,
    required this.warningCount,
    required this.createdAt,
    required this.updatedAt,
    this.graph,
    required this.issues,
    required this.versions,
  });

  factory IvrFlowDetail.fromJson(Map<String, dynamic> json) => IvrFlowDetail(
        id: json["id"] as String,
        name: json["name"] as String,
        description: json["description"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        defaultLanguage: json["defaultLanguage"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        draftUpdatedAt: json["draftUpdatedAt"] as String,
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        publishedAt: json["publishedAt"] == null ? null : json["publishedAt"] as String,
        archived: json["archived"] as bool,
        routedDids: (json["routedDids"] as List<dynamic>).map((e) => e as String).toList(),
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
        graph: json["graph"],
        issues: (json["issues"] as List<dynamic>).map((e) => IvrIssue.fromJson(e as Map<String, dynamic>)).toList(),
        versions: (json["versions"] as List<dynamic>).map((e) => IvrVersion.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "description": description,
        if (tenantId != null) "tenantId": tenantId!,
        "languages": languages.map((e) => e).toList(),
        "defaultLanguage": defaultLanguage,
        "draftRev": draftRev,
        "draftUpdatedAt": draftUpdatedAt,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        if (publishedAt != null) "publishedAt": publishedAt!,
        "archived": archived,
        "routedDids": routedDids.map((e) => e).toList(),
        "errorCount": errorCount,
        "warningCount": warningCount,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
        "graph": graph,
        "issues": issues.map((e) => e.toJson()).toList(),
        "versions": versions.map((e) => e.toJson()).toList(),
      };
}

class IvrIssue {
  final String severity;
  final String code;
  final String? nodeId;
  final String path;
  final String message;

  const IvrIssue({
    required this.severity,
    required this.code,
    this.nodeId,
    required this.path,
    required this.message,
  });

  factory IvrIssue.fromJson(Map<String, dynamic> json) => IvrIssue(
        severity: json["severity"] as String,
        code: json["code"] as String,
        nodeId: json["nodeId"] == null ? null : json["nodeId"] as String,
        path: json["path"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "severity": severity,
        "code": code,
        if (nodeId != null) "nodeId": nodeId!,
        "path": path,
        "message": message,
      };
}

class IvrVersion {
  final int version;
  final String createdAt;
  final String createdBy;
  final String note;
  final int nodeCount;
  final List<String> languages;
  final bool hasExternalTransfer;
  final bool published;

  const IvrVersion({
    required this.version,
    required this.createdAt,
    required this.createdBy,
    required this.note,
    required this.nodeCount,
    required this.languages,
    required this.hasExternalTransfer,
    required this.published,
  });

  factory IvrVersion.fromJson(Map<String, dynamic> json) => IvrVersion(
        version: (json["version"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        createdBy: json["createdBy"] as String,
        note: json["note"] as String,
        nodeCount: (json["nodeCount"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        hasExternalTransfer: json["hasExternalTransfer"] as bool,
        published: json["published"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "version": version,
        "createdAt": createdAt,
        "createdBy": createdBy,
        "note": note,
        "nodeCount": nodeCount,
        "languages": languages.map((e) => e).toList(),
        "hasExternalTransfer": hasExternalTransfer,
        "published": published,
      };
}

class ListAiAgentsResponse {
  final List<AiAgent> items;

  const ListAiAgentsResponse({
    required this.items,
  });

  factory ListAiAgentsResponse.fromJson(Map<String, dynamic> json) => ListAiAgentsResponse(
        items: (json["items"] as List<dynamic>).map((e) => AiAgent.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListAiDisclosureTemplatesResponse {
  final List<AiDisclosureTemplate> items;

  const ListAiDisclosureTemplatesResponse({
    required this.items,
  });

  factory ListAiDisclosureTemplatesResponse.fromJson(Map<String, dynamic> json) => ListAiDisclosureTemplatesResponse(
        items: (json["items"] as List<dynamic>).map((e) => AiDisclosureTemplate.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListBizenlyWorkstationsResponse {
  final List<BizenlyWorkstation> items;

  const ListBizenlyWorkstationsResponse({
    required this.items,
  });

  factory ListBizenlyWorkstationsResponse.fromJson(Map<String, dynamic> json) => ListBizenlyWorkstationsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BizenlyWorkstation.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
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

class ListDidRoutesResponse {
  final List<DidRoute> items;

  const ListDidRoutesResponse({
    required this.items,
  });

  factory ListDidRoutesResponse.fromJson(Map<String, dynamic> json) => ListDidRoutesResponse(
        items: (json["items"] as List<dynamic>).map((e) => DidRoute.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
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

class ListIvrFlowsResponse {
  final List<IvrFlow> items;
  final String? nextCursor;

  const ListIvrFlowsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListIvrFlowsResponse.fromJson(Map<String, dynamic> json) => ListIvrFlowsResponse(
        items: (json["items"] as List<dynamic>).map((e) => IvrFlow.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListMetaConnectionsResponse {
  final List<MetaConnection> items;

  const ListMetaConnectionsResponse({
    required this.items,
  });

  factory ListMetaConnectionsResponse.fromJson(Map<String, dynamic> json) => ListMetaConnectionsResponse(
        items: (json["items"] as List<dynamic>).map((e) => MetaConnection.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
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
  final MeBinding? binding;
  final MeProfile? profile;
  final MeLimits limits;

  const Me({
    required this.application,
    required this.scopes,
    this.binding,
    this.profile,
    required this.limits,
  });

  factory Me.fromJson(Map<String, dynamic> json) => Me(
        application: MeApplication.fromJson(json["application"] as Map<String, dynamic>),
        scopes: (json["scopes"] as List<dynamic>).map((e) => e as String).toList(),
        binding: json["binding"] == null ? null : MeBinding.fromJson(json["binding"] as Map<String, dynamic>),
        profile: json["profile"] == null ? null : MeProfile.fromJson(json["profile"] as Map<String, dynamic>),
        limits: MeLimits.fromJson(json["limits"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "application": application.toJson(),
        "scopes": scopes.map((e) => e).toList(),
        if (binding != null) "binding": binding!.toJson(),
        if (profile != null) "profile": profile!.toJson(),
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

class MeBinding {
  final String? agencyId;
  final String? workstationId;
  final String? tenantId;
  final String? voiceAccountId;

  const MeBinding({
    this.agencyId,
    this.workstationId,
    this.tenantId,
    this.voiceAccountId,
  });

  factory MeBinding.fromJson(Map<String, dynamic> json) => MeBinding(
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (agencyId != null) "agencyId": agencyId!,
        if (workstationId != null) "workstationId": workstationId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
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

class MeProfile {
  final String requireBinding;

  const MeProfile({
    required this.requireBinding,
  });

  factory MeProfile.fromJson(Map<String, dynamic> json) => MeProfile(
        requireBinding: json["requireBinding"] as String,
      );

  Map<String, dynamic> toJson() => {
        "requireBinding": requireBinding,
      };
}

/// For the claiming device only. `join.token` is single use and expires at `join.expiresAt`; never log or store it. The device sends a SIP INVITE to `extension` with the header `header: <token>`.
class MediaSession {
  final String callId;
  final String state;
  final MediaSessionJoin join;
  final MediaSessionSip sip;
  final MediaSessionWsTicket? wsTicket;
  final List<IceServer> iceServers;
  final String iceTransportPolicy;
  final String credentialsExpireAt;

  const MediaSession({
    required this.callId,
    required this.state,
    required this.join,
    required this.sip,
    this.wsTicket,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.credentialsExpireAt,
  });

  factory MediaSession.fromJson(Map<String, dynamic> json) => MediaSession(
        callId: json["callId"] as String,
        state: json["state"] as String,
        join: MediaSessionJoin.fromJson(json["join"] as Map<String, dynamic>),
        sip: MediaSessionSip.fromJson(json["sip"] as Map<String, dynamic>),
        wsTicket: json["wsTicket"] == null ? null : MediaSessionWsTicket.fromJson(json["wsTicket"] as Map<String, dynamic>),
        iceServers: (json["iceServers"] as List<dynamic>).map((e) => IceServer.fromJson(e as Map<String, dynamic>)).toList(),
        iceTransportPolicy: json["iceTransportPolicy"] as String,
        credentialsExpireAt: json["credentialsExpireAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        "join": join.toJson(),
        "sip": sip.toJson(),
        if (wsTicket != null) "wsTicket": wsTicket!.toJson(),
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

/// Single-use WebSocket ticket (about a minute). Connect to `wsTicket.url`; `sip.wssUrl` alone is refused. Rejoin returns a fresh one.
class MediaSessionWsTicket {
  final String ticket;
  final String url;
  final String expiresAt;
  final int ttlSeconds;

  const MediaSessionWsTicket({
    required this.ticket,
    required this.url,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory MediaSessionWsTicket.fromJson(Map<String, dynamic> json) => MediaSessionWsTicket(
        ticket: json["ticket"] as String,
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ticket": ticket,
        "url": url,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}

/// A WhatsApp Business Calling connection of the application (official Meta Cloud API). The owner enters the Meta credentials; the application never sees them.
class MetaConnection {
  final String id;
  final String phoneNumberId;
  final String wabaId;
  final String businessNumber;
  final String? tenantId;
  final String state;
  final List<String> blockers;
  final String callingDirection;
  final bool outboundEnabled;
  final dynamic route;

  const MetaConnection({
    required this.id,
    required this.phoneNumberId,
    required this.wabaId,
    required this.businessNumber,
    this.tenantId,
    required this.state,
    required this.blockers,
    required this.callingDirection,
    required this.outboundEnabled,
    this.route,
  });

  factory MetaConnection.fromJson(Map<String, dynamic> json) => MetaConnection(
        id: json["id"] as String,
        phoneNumberId: json["phoneNumberId"] as String,
        wabaId: json["wabaId"] as String,
        businessNumber: json["businessNumber"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        state: json["state"] as String,
        blockers: (json["blockers"] as List<dynamic>).map((e) => e as String).toList(),
        callingDirection: json["callingDirection"] as String,
        outboundEnabled: json["outboundEnabled"] as bool,
        route: json["route"],
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "phoneNumberId": phoneNumberId,
        "wabaId": wabaId,
        "businessNumber": businessNumber,
        if (tenantId != null) "tenantId": tenantId!,
        "state": state,
        "blockers": blockers.map((e) => e).toList(),
        "callingDirection": callingDirection,
        "outboundEnabled": outboundEnabled,
        "route": route,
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

class ProvisionBizenlyWorkstationResponse {
  final ProvisionBizenlyWorkstationResponseTenant tenant;
  final bool created;

  const ProvisionBizenlyWorkstationResponse({
    required this.tenant,
    required this.created,
  });

  factory ProvisionBizenlyWorkstationResponse.fromJson(Map<String, dynamic> json) => ProvisionBizenlyWorkstationResponse(
        tenant: ProvisionBizenlyWorkstationResponseTenant.fromJson(json["tenant"] as Map<String, dynamic>),
        created: json["created"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "tenant": tenant.toJson(),
        "created": created,
      };
}

class ProvisionBizenlyWorkstationResponseTenant {
  final String id;
  final String name;
  final String externalRef;
  final String? agencyId;
  final String status;
  final bool usable;

  const ProvisionBizenlyWorkstationResponseTenant({
    required this.id,
    required this.name,
    required this.externalRef,
    this.agencyId,
    required this.status,
    required this.usable,
  });

  factory ProvisionBizenlyWorkstationResponseTenant.fromJson(Map<String, dynamic> json) => ProvisionBizenlyWorkstationResponseTenant(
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

class ProvisionMetaRequest {
  final String phoneNumberId;
  final String wabaId;
  final String businessNumber;
  final String? tenantId;

  const ProvisionMetaRequest({
    required this.phoneNumberId,
    required this.wabaId,
    required this.businessNumber,
    this.tenantId,
  });

  factory ProvisionMetaRequest.fromJson(Map<String, dynamic> json) => ProvisionMetaRequest(
        phoneNumberId: json["phoneNumberId"] as String,
        wabaId: json["wabaId"] as String,
        businessNumber: json["businessNumber"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "phoneNumberId": phoneNumberId,
        "wabaId": wabaId,
        "businessNumber": businessNumber,
        if (tenantId != null) "tenantId": tenantId!,
      };
}

class ProvisionMetaResponse {
  final MetaConnection connection;
  final bool created;
  final List<String> ownerActionsRequired;

  const ProvisionMetaResponse({
    required this.connection,
    required this.created,
    required this.ownerActionsRequired,
  });

  factory ProvisionMetaResponse.fromJson(Map<String, dynamic> json) => ProvisionMetaResponse(
        connection: MetaConnection.fromJson(json["connection"] as Map<String, dynamic>),
        created: json["created"] as bool,
        ownerActionsRequired: (json["ownerActionsRequired"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "connection": connection.toJson(),
        "created": created,
        "ownerActionsRequired": ownerActionsRequired.map((e) => e).toList(),
      };
}

class PublishAiAgentRequest {
  final int draftRev;
  final String? note;

  const PublishAiAgentRequest({
    required this.draftRev,
    this.note,
  });

  factory PublishAiAgentRequest.fromJson(Map<String, dynamic> json) => PublishAiAgentRequest(
        draftRev: (json["draftRev"] as num).toInt(),
        note: json["note"] == null ? null : json["note"] as String,
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        if (note != null) "note": note!,
      };
}

class PublishIvrFlowRequest {
  final int draftRev;
  final String? note;
  final String? ttsProviderId;

  const PublishIvrFlowRequest({
    required this.draftRev,
    this.note,
    this.ttsProviderId,
  });

  factory PublishIvrFlowRequest.fromJson(Map<String, dynamic> json) => PublishIvrFlowRequest(
        draftRev: (json["draftRev"] as num).toInt(),
        note: json["note"] == null ? null : json["note"] as String,
        ttsProviderId: json["ttsProviderId"] == null ? null : json["ttsProviderId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        if (note != null) "note": note!,
        if (ttsProviderId != null) "ttsProviderId": ttsProviderId!,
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

class RelayMetaWebhookRequest {
  final String connectionId;
  final String signature;
  final String payload;

  const RelayMetaWebhookRequest({
    required this.connectionId,
    required this.signature,
    required this.payload,
  });

  factory RelayMetaWebhookRequest.fromJson(Map<String, dynamic> json) => RelayMetaWebhookRequest(
        connectionId: json["connectionId"] as String,
        signature: json["signature"] as String,
        payload: json["payload"] as String,
      );

  Map<String, dynamic> toJson() => {
        "connectionId": connectionId,
        "signature": signature,
        "payload": payload,
      };
}

class RelayMetaWebhookResponse {
  final int accepted;
  final int duplicates;

  const RelayMetaWebhookResponse({
    required this.accepted,
    required this.duplicates,
  });

  factory RelayMetaWebhookResponse.fromJson(Map<String, dynamic> json) => RelayMetaWebhookResponse(
        accepted: (json["accepted"] as num).toInt(),
        duplicates: (json["duplicates"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "accepted": accepted,
        "duplicates": duplicates,
      };
}

class RequestCallPermissionRequest {
  final String to;
  final String? kind;
  final String? bodyText;
  final RequestCallPermissionRequestTemplate? template;

  const RequestCallPermissionRequest({
    required this.to,
    this.kind,
    this.bodyText,
    this.template,
  });

  factory RequestCallPermissionRequest.fromJson(Map<String, dynamic> json) => RequestCallPermissionRequest(
        to: json["to"] as String,
        kind: json["kind"] == null ? null : json["kind"] as String,
        bodyText: json["bodyText"] == null ? null : json["bodyText"] as String,
        template: json["template"] == null ? null : RequestCallPermissionRequestTemplate.fromJson(json["template"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "to": to,
        if (kind != null) "kind": kind!,
        if (bodyText != null) "bodyText": bodyText!,
        if (template != null) "template": template!.toJson(),
      };
}

class RequestCallPermissionRequestTemplate {
  final String name;
  final String language;

  const RequestCallPermissionRequestTemplate({
    required this.name,
    required this.language,
  });

  factory RequestCallPermissionRequestTemplate.fromJson(Map<String, dynamic> json) => RequestCallPermissionRequestTemplate(
        name: json["name"] as String,
        language: json["language"] as String,
      );

  Map<String, dynamic> toJson() => {
        "name": name,
        "language": language,
      };
}

class RequestCallPermissionResponse {
  final String requestId;
  final String state;
  final String? metaMessageId;

  const RequestCallPermissionResponse({
    required this.requestId,
    required this.state,
    this.metaMessageId,
  });

  factory RequestCallPermissionResponse.fromJson(Map<String, dynamic> json) => RequestCallPermissionResponse(
        requestId: json["requestId"] as String,
        state: json["state"] as String,
        metaMessageId: json["metaMessageId"] == null ? null : json["metaMessageId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "requestId": requestId,
        "state": state,
        if (metaMessageId != null) "metaMessageId": metaMessageId!,
      };
}

class ResolveBizenlyStorefrontResponse {
  final String host;
  final String? agencyId;
  final String workstationId;
  final String? tenantId;

  const ResolveBizenlyStorefrontResponse({
    required this.host,
    this.agencyId,
    required this.workstationId,
    this.tenantId,
  });

  factory ResolveBizenlyStorefrontResponse.fromJson(Map<String, dynamic> json) => ResolveBizenlyStorefrontResponse(
        host: json["host"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "host": host,
        if (agencyId != null) "agencyId": agencyId!,
        "workstationId": workstationId,
        if (tenantId != null) "tenantId": tenantId!,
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

class RollbackIvrFlowRequest {
  final int version;

  const RollbackIvrFlowRequest({
    required this.version,
  });

  factory RollbackIvrFlowRequest.fromJson(Map<String, dynamic> json) => RollbackIvrFlowRequest(
        version: (json["version"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "version": version,
      };
}

class SetDidRouteRequest {
  final String did;
  final dynamic target;

  const SetDidRouteRequest({
    required this.did,
    this.target,
  });

  factory SetDidRouteRequest.fromJson(Map<String, dynamic> json) => SetDidRouteRequest(
        did: json["did"] as String,
        target: json["target"],
      );

  Map<String, dynamic> toJson() => {
        "did": did,
        "target": target,
      };
}

class StartCallAiRequest {
  final String agentId;
  final String? agentLeg;
  final String? language;

  const StartCallAiRequest({
    required this.agentId,
    this.agentLeg,
    this.language,
  });

  factory StartCallAiRequest.fromJson(Map<String, dynamic> json) => StartCallAiRequest(
        agentId: json["agentId"] as String,
        agentLeg: json["agentLeg"] == null ? null : json["agentLeg"] as String,
        language: json["language"] == null ? null : json["language"] as String,
      );

  Map<String, dynamic> toJson() => {
        "agentId": agentId,
        if (agentLeg != null) "agentLeg": agentLeg!,
        if (language != null) "language": language!,
      };
}

class StartCallAiResponse {
  final bool ok;

  const StartCallAiResponse({
    required this.ok,
  });

  factory StartCallAiResponse.fromJson(Map<String, dynamic> json) => StartCallAiResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class StartCallTranslationRequest {
  final String translatorId;
  final String agentLegId;
  final String? partyLegId;

  const StartCallTranslationRequest({
    required this.translatorId,
    required this.agentLegId,
    this.partyLegId,
  });

  factory StartCallTranslationRequest.fromJson(Map<String, dynamic> json) => StartCallTranslationRequest(
        translatorId: json["translatorId"] as String,
        agentLegId: json["agentLegId"] as String,
        partyLegId: json["partyLegId"] == null ? null : json["partyLegId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "translatorId": translatorId,
        "agentLegId": agentLegId,
        if (partyLegId != null) "partyLegId": partyLegId!,
      };
}

class StartCallTranslationResponse {
  final bool ok;

  const StartCallTranslationResponse({
    required this.ok,
  });

  factory StartCallTranslationResponse.fromJson(Map<String, dynamic> json) => StartCallTranslationResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class StopCallAiRequest {
  final Map<String, dynamic>? handoverTo;

  const StopCallAiRequest({
    this.handoverTo,
  });

  factory StopCallAiRequest.fromJson(Map<String, dynamic> json) => StopCallAiRequest(
        handoverTo: json["handoverTo"] == null ? null : json["handoverTo"] as Map<String, dynamic>,
      );

  Map<String, dynamic> toJson() => {
        if (handoverTo != null) "handoverTo": handoverTo!,
      };
}

class StopCallAiResponse {
  final bool ok;

  const StopCallAiResponse({
    required this.ok,
  });

  factory StopCallAiResponse.fromJson(Map<String, dynamic> json) => StopCallAiResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class StopCallTranslationResponse {
  final bool ok;

  const StopCallTranslationResponse({
    required this.ok,
  });

  factory StopCallTranslationResponse.fromJson(Map<String, dynamic> json) => StopCallTranslationResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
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
  final String? tenantId;
  final String? workstationId;
  final String? agencyId;
  final String? voiceAccountId;
  final String? storefrontHost;

  const TokenRequest({
    required this.grantType,
    this.clientId,
    this.clientSecret,
    this.scope,
    this.tenantId,
    this.workstationId,
    this.agencyId,
    this.voiceAccountId,
    this.storefrontHost,
  });

  factory TokenRequest.fromJson(Map<String, dynamic> json) => TokenRequest(
        grantType: json["grant_type"] as String,
        clientId: json["client_id"] == null ? null : json["client_id"] as String,
        clientSecret: json["client_secret"] == null ? null : json["client_secret"] as String,
        scope: json["scope"] == null ? null : json["scope"] as String,
        tenantId: json["tenant_id"] == null ? null : json["tenant_id"] as String,
        workstationId: json["workstation_id"] == null ? null : json["workstation_id"] as String,
        agencyId: json["agency_id"] == null ? null : json["agency_id"] as String,
        voiceAccountId: json["voice_account_id"] == null ? null : json["voice_account_id"] as String,
        storefrontHost: json["storefront_host"] == null ? null : json["storefront_host"] as String,
      );

  Map<String, dynamic> toJson() => {
        "grant_type": grantType,
        if (clientId != null) "client_id": clientId!,
        if (clientSecret != null) "client_secret": clientSecret!,
        if (scope != null) "scope": scope!,
        if (tenantId != null) "tenant_id": tenantId!,
        if (workstationId != null) "workstation_id": workstationId!,
        if (agencyId != null) "agency_id": agencyId!,
        if (voiceAccountId != null) "voice_account_id": voiceAccountId!,
        if (storefrontHost != null) "storefront_host": storefrontHost!,
      };
}

class TokenResponse {
  final String accessToken;
  final String tokenType;
  final int expiresIn;
  final String scope;
  final TokenResponseBinding? binding;

  const TokenResponse({
    required this.accessToken,
    required this.tokenType,
    required this.expiresIn,
    required this.scope,
    this.binding,
  });

  factory TokenResponse.fromJson(Map<String, dynamic> json) => TokenResponse(
        accessToken: json["access_token"] as String,
        tokenType: json["token_type"] as String,
        expiresIn: (json["expires_in"] as num).toInt(),
        scope: json["scope"] as String,
        binding: json["binding"] == null ? null : TokenResponseBinding.fromJson(json["binding"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "access_token": accessToken,
        "token_type": tokenType,
        "expires_in": expiresIn,
        "scope": scope,
        if (binding != null) "binding": binding!.toJson(),
      };
}

class TokenResponseBinding {
  final String? agencyId;
  final String? workstationId;
  final String? tenantId;
  final String? voiceAccountId;

  const TokenResponseBinding({
    this.agencyId,
    this.workstationId,
    this.tenantId,
    this.voiceAccountId,
  });

  factory TokenResponseBinding.fromJson(Map<String, dynamic> json) => TokenResponseBinding(
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (agencyId != null) "agencyId": agencyId!,
        if (workstationId != null) "workstationId": workstationId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

class UpdateAiAgentDraftRequest {
  final Map<String, dynamic> config;
  final int draftRev;

  const UpdateAiAgentDraftRequest({
    required this.config,
    required this.draftRev,
  });

  factory UpdateAiAgentDraftRequest.fromJson(Map<String, dynamic> json) => UpdateAiAgentDraftRequest(
        config: json["config"] as Map<String, dynamic>,
        draftRev: (json["draftRev"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "config": config,
        "draftRev": draftRev,
      };
}

class UpdateAiAgentDraftResponse {
  final int draftRev;
  final List<AiIssue> issues;

  const UpdateAiAgentDraftResponse({
    required this.draftRev,
    required this.issues,
  });

  factory UpdateAiAgentDraftResponse.fromJson(Map<String, dynamic> json) => UpdateAiAgentDraftResponse(
        draftRev: (json["draftRev"] as num).toInt(),
        issues: (json["issues"] as List<dynamic>).map((e) => AiIssue.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        "issues": issues.map((e) => e.toJson()).toList(),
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

class UpdateIvrFlowDraftRequest {
  final dynamic graph;
  final int draftRev;
  final List<UpdateIvrFlowDraftRequestPromptsItem>? prompts;

  const UpdateIvrFlowDraftRequest({
    this.graph,
    required this.draftRev,
    this.prompts,
  });

  factory UpdateIvrFlowDraftRequest.fromJson(Map<String, dynamic> json) => UpdateIvrFlowDraftRequest(
        graph: json["graph"],
        draftRev: (json["draftRev"] as num).toInt(),
        prompts: json["prompts"] == null ? null : (json["prompts"] as List<dynamic>).map((e) => UpdateIvrFlowDraftRequestPromptsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "graph": graph,
        "draftRev": draftRev,
        if (prompts != null) "prompts": prompts!.map((e) => e.toJson()).toList(),
      };
}

class UpdateIvrFlowDraftRequestPromptsItem {
  final String key;
  final String lang;
  final String text;

  const UpdateIvrFlowDraftRequestPromptsItem({
    required this.key,
    required this.lang,
    required this.text,
  });

  factory UpdateIvrFlowDraftRequestPromptsItem.fromJson(Map<String, dynamic> json) => UpdateIvrFlowDraftRequestPromptsItem(
        key: json["key"] as String,
        lang: json["lang"] as String,
        text: json["text"] as String,
      );

  Map<String, dynamic> toJson() => {
        "key": key,
        "lang": lang,
        "text": text,
      };
}

class UpdateIvrFlowDraftResponse {
  final int draftRev;
  final List<IvrIssue> issues;

  const UpdateIvrFlowDraftResponse({
    required this.draftRev,
    required this.issues,
  });

  factory UpdateIvrFlowDraftResponse.fromJson(Map<String, dynamic> json) => UpdateIvrFlowDraftResponse(
        draftRev: (json["draftRev"] as num).toInt(),
        issues: (json["issues"] as List<dynamic>).map((e) => IvrIssue.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        "issues": issues.map((e) => e.toJson()).toList(),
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
  final bool webrtc;
  final String incomingMode;
  final String? agencyId;
  final String? workstationId;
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
    this.agencyId,
    this.workstationId,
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
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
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
        if (agencyId != null) "agencyId": agencyId!,
        if (workstationId != null) "workstationId": workstationId!,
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

/// Whether WhatsApp calling exists for this WAapi application. Only numbers on the official WhatsApp Business Platform (Cloud API) can call.
class WaapiStatus {
  final String waapiAccountId;
  final String connectionType;
  final String whatsappCalling;
  final Map<String, dynamic>? metaConnection;
  final String notice;

  const WaapiStatus({
    required this.waapiAccountId,
    required this.connectionType,
    required this.whatsappCalling,
    this.metaConnection,
    required this.notice,
  });

  factory WaapiStatus.fromJson(Map<String, dynamic> json) => WaapiStatus(
        waapiAccountId: json["waapiAccountId"] as String,
        connectionType: json["connectionType"] as String,
        whatsappCalling: json["whatsappCalling"] as String,
        metaConnection: json["metaConnection"] == null ? null : json["metaConnection"] as Map<String, dynamic>,
        notice: json["notice"] as String,
      );

  Map<String, dynamic> toJson() => {
        "waapiAccountId": waapiAccountId,
        "connectionType": connectionType,
        "whatsappCalling": whatsappCalling,
        if (metaConnection != null) "metaConnection": metaConnection!,
        "notice": notice,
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
  final WebrtcSessionWsTicket wsTicket;

  const WebrtcSession({
    required this.voiceAccountId,
    required this.sip,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.expiresAt,
    required this.ttlSeconds,
    required this.wsTicket,
  });

  factory WebrtcSession.fromJson(Map<String, dynamic> json) => WebrtcSession(
        voiceAccountId: json["voiceAccountId"] as String,
        sip: WebrtcSessionSip.fromJson(json["sip"] as Map<String, dynamic>),
        iceServers: (json["iceServers"] as List<dynamic>).map((e) => IceServer.fromJson(e as Map<String, dynamic>)).toList(),
        iceTransportPolicy: json["iceTransportPolicy"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
        wsTicket: WebrtcSessionWsTicket.fromJson(json["wsTicket"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "sip": sip.toJson(),
        "iceServers": iceServers.map((e) => e.toJson()).toList(),
        "iceTransportPolicy": iceTransportPolicy,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
        "wsTicket": wsTicket.toJson(),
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

/// Single-use WebSocket ticket (about a minute): connect to `wsTicket.url`. Use POST /webrtc/ws-ticket for a fresh one on every reconnect.
class WebrtcSessionWsTicket {
  final String ticket;
  final String url;
  final String expiresAt;
  final int ttlSeconds;

  const WebrtcSessionWsTicket({
    required this.ticket,
    required this.url,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory WebrtcSessionWsTicket.fromJson(Map<String, dynamic> json) => WebrtcSessionWsTicket(
        ticket: json["ticket"] as String,
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ticket": ticket,
        "url": url,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}

/// The call permission a WhatsApp user gave to the business number, as last reported by Meta.
class WhatsAppCallPermission {
  final String waId;
  final String status;
  final String? expiresAt;
  final String source;
  final String? responseSource;
  final int consecutiveUnanswered;
  final String eventAt;
  final String updatedAt;

  const WhatsAppCallPermission({
    required this.waId,
    required this.status,
    this.expiresAt,
    required this.source,
    this.responseSource,
    required this.consecutiveUnanswered,
    required this.eventAt,
    required this.updatedAt,
  });

  factory WhatsAppCallPermission.fromJson(Map<String, dynamic> json) => WhatsAppCallPermission(
        waId: json["waId"] as String,
        status: json["status"] as String,
        expiresAt: json["expiresAt"] == null ? null : json["expiresAt"] as String,
        source: json["source"] as String,
        responseSource: json["responseSource"] == null ? null : json["responseSource"] as String,
        consecutiveUnanswered: (json["consecutiveUnanswered"] as num).toInt(),
        eventAt: json["eventAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "waId": waId,
        "status": status,
        if (expiresAt != null) "expiresAt": expiresAt!,
        "source": source,
        if (responseSource != null) "responseSource": responseSource!,
        "consecutiveUnanswered": consecutiveUnanswered,
        "eventAt": eventAt,
        "updatedAt": updatedAt,
      };
}

/// A single-use WebSocket ticket for the SIP WebRTC signalling connection. Request a new one before every (re)connect.
class WsTicket {
  final String ticket;
  final String url;
  final String expiresAt;
  final int ttlSeconds;

  const WsTicket({
    required this.ticket,
    required this.url,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory WsTicket.fromJson(Map<String, dynamic> json) => WsTicket(
        ticket: json["ticket"] as String,
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ticket": ticket,
        "url": url,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}
