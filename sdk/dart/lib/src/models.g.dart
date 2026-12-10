// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.6.1
// ignore_for_file: unnecessary_cast, unnecessary_null_comparison

/// Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key.
const Map<String, Map<String, Object?>> operations = {
  "activeCalls": {'method': "get", 'path': "/v1/calls/active", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "channelsUsage": {'method': "get", 'path': "/v1/channels/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "createAiAgent": {'method': "post", 'path': "/v1/ai/agents", 'scope': "ai:manage", 'idempotent': true, 'status': 200},
  "createCall": {'method': "post", 'path': "/v1/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "createIvrFlow": {'method': "post", 'path': "/v1/ivr/flows", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "createVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': true, 'status': 201},
  "disableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/disable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "enableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/enable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "getAiAgent": {'method': "get", 'path': "/v1/ai/agents/{id}", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "getCall": {'method': "get", 'path': "/v1/calls/{id}", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallTranscript": {'method': "get", 'path': "/v1/calls/{id}/transcript", 'scope': "transcripts:read", 'idempotent': false, 'status': 200},
  "getIvrFlow": {'method': "get", 'path': "/v1/ivr/flows/{id}", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "getTenant": {'method': "get", 'path': "/v1/tenants/{id}", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "getVoiceAccount": {'method': "get", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "hangupCall": {'method': "post", 'path': "/v1/calls/{id}/hangup", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "health": {'method': "get", 'path': "/v1/health", 'scope': null, 'idempotent': false, 'status': 200},
  "listAiAgents": {'method': "get", 'path': "/v1/ai/agents", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "listCalls": {'method': "get", 'path': "/v1/calls", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "listDidRoutes": {'method': "get", 'path': "/v1/did-routes", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listDids": {'method': "get", 'path': "/v1/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listIvrFlows": {'method': "get", 'path': "/v1/ivr/flows", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listTenants": {'method': "get", 'path': "/v1/tenants", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listVoiceAccounts": {'method': "get", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "listWebhooks": {'method': "get", 'path': "/v1/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "me": {'method': "get", 'path': "/v1/me", 'scope': null, 'idempotent': false, 'status': 200},
  "openapi": {'method': "get", 'path': "/v1/openapi.json", 'scope': null, 'idempotent': false, 'status': 200},
  "publishAiAgent": {'method': "post", 'path': "/v1/ai/agents/{id}/publish", 'scope': "ai:manage", 'idempotent': true, 'status': 200},
  "publishIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/publish", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "rollbackIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/rollback", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "rotateVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/rotate", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "setDidRoute": {'method': "post", 'path': "/v1/did-routes", 'scope': "numbers:route", 'idempotent': true, 'status': 200},
  "startCallAi": {'method': "post", 'path': "/v1/calls/{id}/ai/start", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "startCallTranslation": {'method': "post", 'path': "/v1/calls/{id}/translation/start", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "stopCallAi": {'method': "post", 'path': "/v1/calls/{id}/ai/stop", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "stopCallTranslation": {'method': "post", 'path': "/v1/calls/{id}/translation/stop", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "token": {'method': "post", 'path': "/v1/auth/token", 'scope': null, 'idempotent': false, 'status': 200},
  "updateAiAgentDraft": {'method': "patch", 'path': "/v1/ai/agents/{id}/draft", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "updateIvrFlowDraft": {'method': "patch", 'path': "/v1/ivr/flows/{id}/draft", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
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
