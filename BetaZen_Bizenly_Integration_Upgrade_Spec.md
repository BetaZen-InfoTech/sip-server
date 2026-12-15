# BetaZen Central SIP Controller — Bizenly Deep Integration & Workstation Resource Management Upgrade

## 1. Role and Project Context

Act as a Senior Software Architect, Full-Stack Engineer, Telecom/SIP Engineer, API Integration Architect, Multi-Tenant SaaS Architect, DevOps Engineer and Cybersecurity Specialist.

Read the existing `CLAUDE.md`, `BetaZen_SIP_Controller_Master_Blueprint_v2.md`, existing source code, database schemas, API contracts, implementation tracker and all project documentation.

This is an upgrade to the existing BetaZen Central SIP Controller project, not a replacement project.

Preserve all existing working functionality, including single-server deployment, owner-only administration, online installation, frontend-based infrastructure management, hardware setup guides, DNS, SSL, VPN, telecom trunks, IVR, AI calling, translation, recording and security.

Implement the following additional integration architecture completely.

## 2. Mandatory Architecture

The Central SIP Controller is the infrastructure and telephony service provider.

Bizenly is the external business-level management platform.

Bizenly follows this hierarchy:

```text
Bizenly
├── Admin
│   ├── Global App Settings
│   │   ├── WhatsApp Business API
│   │   ├── IVR & Voice Calling
│   │   ├── WhatsApp SIP Calling
│   │   └── Internal App Communication
│   └── Global Resource Management
├── Agency
│   └── Workstation Management
└── Workstation
    ├── Hotel App
    ├── Lead Management App
    ├── WhatsApp Business API App
    ├── IVR App
    ├── AI Calling App
    └── Other Business Applications
```

The Central SIP Controller must integrate directly with Bizenly through global Admin App Settings.

Bizenly must be able to manage all authorized business-level telephony resources through APIs without requiring the owner to manually configure each workstation in the SIP Controller.

All SIP infrastructure remains hosted on the existing single VPS.

Do not introduce additional SIP servers, distributed deployment or unnecessary infrastructure.

## 3. Separation of Responsibilities

The Central SIP Controller owns:

- Server and operating system management.
- Root and SSH management.
- SIP infrastructure.
- Telecom operator connectivity.
- SIP trunks and provider credentials.
- Master DID inventory.
- Physical and logical channel capacity.
- SIP endpoint provisioning.
- Call execution and media processing.
- Recording generation and storage.
- IVR and AI runtime execution.
- WhatsApp SIP infrastructure.
- Resource enforcement.
- Infrastructure security and audit logs.

Bizenly owns:

- Agency and workstation management.
- Customer and employee management.
- Workstation subscriptions.
- Business application permissions.
- Workstation DID assignment requests.
- Workstation channel allocation requests.
- IVR workflow configuration.
- AI agent configuration.
- Business-level call routing.
- Customer billing and pricing.
- Business application data.
- Employee mobile notification routing.
- Customer-facing dashboards and reports.

Never expose root access, SSH access, raw operator credentials, unrestricted system configuration or infrastructure administration APIs to Bizenly.

Bizenly must receive comprehensive business-level API capabilities through properly scoped permissions.

## 4. Dedicated Bizenly Integration Module

Create a dedicated Bizenly Integration Management module inside the SIP Controller Super Admin Panel.

Include:

- Integration dashboard.
- Application registration.
- API base URL.
- Integration documentation URL.
- Client ID and client secret generation.
- OAuth 2.0 client credentials authentication or equivalent secure machine authentication.
- Access token configuration.
- API permission management.
- IP restrictions.
- Webhook URL registration.
- Webhook signing secret management.
- Connection testing.
- Integration activation and suspension.
- Credential rotation.
- API request logs.
- Webhook delivery logs.
- Workstation synchronization.
- Resource synchronization.
- Usage and billing synchronization.
- Integration health monitoring.
- Error recovery.
- Integration version management.

The owner must be able to configure all supported integration operations from the frontend.

## 5. Global Integration Bootstrap

Implement the following onboarding process:

1. Register Bizenly as an authorized application inside the SIP Controller.
2. Generate secure application credentials.
3. Generate a Bizenly-specific integration documentation URL.
4. Display the API base URL and supported capabilities.
5. Configure the API base URL and credentials in Bizenly Admin App Settings.
6. Authenticate Bizenly through server-to-server communication.
7. Verify API version compatibility.
8. Retrieve available service capabilities.
9. Generate a Bizenly webhook endpoint and signing configuration.
10. Register the webhook in the SIP Controller.
11. Send a signed webhook verification event.
12. Verify successful delivery and acknowledgment.
13. Synchronize available resources.
14. Activate the integration.

Support manual and API-based webhook registration.

Provide a complete integration setup wizard with step-by-step instructions, copyable configuration values and downloadable configuration templates.

Never include live secrets in documentation URLs or downloadable public documentation.

## 6. Global App Settings Integration

Provide separate integration profiles for:

### 6.1 IVR & Voice Calling

Support:

- Telecom DID inventory.
- DID allocation.
- Channel allocation.
- SIP endpoint management.
- Incoming and outgoing PSTN calling.
- IVR workflow execution.
- AI voice calling.
- Human calling.
- Voice translation.
- Conference calling.
- Call recording.
- Call history and CDR.
- WebRTC connectivity.
- Call routing.
- Usage reporting.

### 6.2 WhatsApp SIP Calling

Support:

- Official Meta WhatsApp Business Calling.
- WABA and phone number ID mapping.
- SIP provisioning.
- Provider-compatible authentication.
- SIP TLS and supported secure media configuration.
- Incoming WhatsApp calls.
- Authorized outgoing WhatsApp calls.
- Calling permission management.
- IVR and AI call routing.
- Human agent routing.
- WebRTC connectivity.
- Call history and recordings where supported and permitted.
- Calling usage reporting.

Verify all Meta-specific implementation details against current official Meta documentation.

Do not assume that all accounts support calling, SIP or every call control operation.

### 6.3 WhatsApp Business Messaging

Keep WhatsApp messaging integration separate from SIP calling.

Bizenly and WAapi may use their authorized messaging providers for messages, templates, chatbots and automation.

Do not treat SIP credentials as WhatsApp messaging API credentials.

Provide internal events and integration hooks for post-call messaging, missed-call follow-up and approved business automation.

## 7. Workstation Provisioning API

Every Bizenly workstation requiring voice services must have an isolated voice account.

Support automatic provisioning when:

- A workstation is created.
- A voice application is activated.
- A voice subscription is purchased.
- IVR services are enabled.
- WhatsApp calling is enabled.

Maintain mappings for:

```json
{
  "applicationId": "app_bizenly",
  "agencyId": "agency_001",
  "workstationId": "ws_001",
  "externalTenantId": "tenant_001",
  "voiceAccountId": "voice_001",
  "subscriptionId": "subscription_001",
  "status": "active"
}
```

The workstation identifier must be unique within the authorized application scope.

Never trust a workstation ID supplied by an untrusted frontend without verifying ownership.

Support workstation creation, update, suspension, reactivation, archival and decommissioning.

## 8. Master DID Inventory API

Expose authorized DID inventory through dedicated APIs.

Each DID record must support:

- Internal DID ID.
- E.164 number.
- Operator ID.
- SIP trunk ID.
- Country.
- Region or telecom circle.
- Number type.
- Inbound capability.
- Outbound capability.
- Presented caller ID eligibility.
- Provider activation status.
- Registration or reachability status where applicable.
- Allocation status.
- Assigned application.
- Assigned agency.
- Assigned workstation.
- Assigned voice account.
- Channel pool association.
- Maximum permitted concurrent calls.
- Current active calls.
- Last successful call.
- Last verification timestamp.
- Failure reason.
- Monthly recurring cost.
- Assignment history.
- Release history.
- Quarantine status.
- Metadata.

Provide pagination, filtering, searching, sorting and export.

Never expose unauthorized DID inventory or sensitive operator credentials.

## 9. DID Status and Lifecycle

Implement separate provider status, allocation status and operational status.

Provider status:

- Pending activation.
- Active.
- Suspended.
- Invalid.
- Disconnected.
- Unknown.

Allocation status:

- Available.
- Reserved.
- Assigned.
- Release pending.
- Quarantined.
- Released.
- Retired.

Operational status:

- Ready.
- Busy.
- Degraded.
- Unreachable.
- Maintenance.
- Unknown.

Do not combine all statuses into a single ambiguous field.

A DID can be assigned but temporarily unreachable. A DID can be available but not eligible for allocation because the operator has suspended it.

Validate provider status, allocation status, application entitlement and resource capacity before assigning any DID.

## 10. DID Allocation Management

Bizenly must be able to:

- Retrieve available DID inventory.
- Filter by operator and region.
- Reserve a DID.
- Allocate a DID to a workstation.
- Allocate multiple DIDs.
- Configure a default incoming DID.
- Configure a default outgoing DID.
- Configure permitted caller IDs.
- Configure DID-specific routing.
- Transfer a DID between authorized workstations.
- Release a DID.
- Replace an invalid DID.
- Retrieve assignment history.
- Retrieve active call information.
- Retrieve channel utilization.
- Retrieve DID usage and costs.

Use database transactions, unique constraints and concurrency-safe resource reservations.

Prevent the same dedicated DID from being assigned simultaneously to multiple workstations.

Shared DID usage must be explicitly configured and must include unambiguous tenant routing rules.

Implement idempotency keys for allocation requests.

## 11. DID Release and Reassignment

Implement a complete safe release workflow.

When Bizenly requests DID release:

1. Validate application and workstation ownership.
2. Verify that the DID is assigned to the requesting workstation.
3. Check active calls and pending call requests.
4. Mark the DID as release pending.
5. Block new calls where appropriate.
6. Allow active calls to complete or follow an explicitly authorized termination policy.
7. Remove workstation-specific inbound and outbound routing.
8. Remove old SIP endpoint associations.
9. Revoke obsolete credentials.
10. Cancel pending notifications and jobs associated with the old assignment.
11. Preserve historical CDR and recording ownership.
12. Complete billing reconciliation.
13. Apply a configurable quarantine period.
14. Validate provider status and routing.
15. Return the DID to available inventory only when safe.
16. Send a signed completion webhook to Bizenly.

Do not automatically cancel the underlying telecom operator subscription when a workstation releases a DID.

Workstation release and permanent operator disconnection must be separate operations.

Ensure previous workstation call history and recordings are never exposed to the next workstation receiving the same DID.

## 12. Invalid DID Detection and Replacement

Implement health checks and invalid DID management.

Support detection of:

- Operator suspension.
- Invalid provider assignment.
- Trunk failure.
- Unauthorized caller ID.
- Repeated routing failures.
- Provider rejection.
- Configuration mismatch.
- Expired service entitlement.
- Workstation mapping mismatch.

Do not classify a DID as invalid solely because of a single failed call or temporary trunk outage.

Provide:

- Invalid DID dashboard.
- Failure classification.
- Automatic notification.
- Manual verification.
- Replacement DID recommendation.
- Authorized replacement workflow.
- Routing migration.
- Historical mapping preservation.
- Recovery and reactivation.

Generate events when a DID becomes invalid, degraded, restored, replaced or released.

Bizenly must be able to display affected workstations and initiate authorized corrective actions.

## 13. Channel and Capacity Management

Maintain separate capacity accounting for:

- Operator trunk channels.
- DID-specific restrictions.
- Workstation concurrent calls.
- Application concurrent calls.
- SIP endpoint capacity.
- Media processing capacity.
- AI sessions.
- Translation sessions.
- Conference participant legs.
- Meta calling capacity.

Bizenly must be able to retrieve and configure workstation entitlements within the capacity assigned to the Bizenly application.

Support:

- Dedicated channels.
- Shared channel pools.
- Reserved capacity.
- Dynamic allocation.
- Inbound and outbound limits.
- Calls-per-second limits.
- Maximum call duration.
- Daily and monthly usage limits.
- AI budget limits.
- Channel utilization reporting.
- Capacity alerts.

The SIP Controller remains the authoritative enforcement layer.

Never allow Bizenly or another application to bypass physical operator capacity or provider restrictions.

Use atomic reservations to prevent concurrent call requests from exceeding limits.

## 14. Workstation Resource Dashboard API

Provide a consolidated workstation resource endpoint.

Example proposed response:

```json
{
  "workstationId": "ws_001",
  "voiceAccountId": "voice_001",
  "status": "active",
  "resources": {
    "did": {
      "assigned": 10,
      "active": 9,
      "invalid": 1,
      "releasePending": 0
    },
    "channels": {
      "allocated": 20,
      "inUse": 7,
      "available": 13
    },
    "sipEndpoints": {
      "allocated": 15,
      "online": 8
    },
    "whatsappCalling": {
      "accounts": 2,
      "active": 1
    },
    "ai": {
      "sessionLimit": 5,
      "activeSessions": 2
    }
  }
}
```

Provide application-level, agency-level and workstation-level reporting according to authorized scopes.

## 15. SIP Endpoint Provisioning

Allow Bizenly to provision isolated SIP endpoints for authorized workstation users, devices and applications.

Support:

- SIP username generation.
- Strong credential generation.
- SIP domain.
- Transport configuration.
- Supported codecs.
- DTMF configuration.
- Inbound and outbound permissions.
- Allowed destinations.
- Caller ID restrictions.
- Endpoint status.
- Registration status.
- Device association.
- Credential rotation.
- Credential revocation.
- Temporary WebRTC session provisioning.

Return credentials only through authorized secure provisioning operations.

Use short-lived credentials or session tokens for browser and mobile applications where practical.

Never expose master trunk credentials to workstation users.

## 16. Internal App-to-App Communication

Provide the API contracts required for Bizenly's internal communication service.

The following Bizenly apps must be able to consume authorized telephony services:

- Hotel CRM.
- Lead Management.
- Sales CRM.
- Restaurant Management.
- Service Booking.
- Customer Support.
- WhatsApp Business API.
- IVR.
- AI Calling.
- Future business applications.

Applications must communicate through Bizenly's internal service layer rather than sharing master SIP credentials.

Example internal flow:

```text
Hotel App
    ↓
Bizenly Internal Communication Service
    ↓
Workstation Voice Account
    ↓
Central SIP Controller API
    ↓
Telecom / WhatsApp / IVR / AI Runtime
```

The SIP Controller must support application module identifiers and business entity references in call metadata.

Example metadata:

```json
{
  "workstationId": "ws_001",
  "module": "hotel_crm",
  "entityType": "booking",
  "entityId": "booking_001",
  "initiatedBy": "employee_001",
  "correlationId": "request_001"
}
```

Treat external metadata as untrusted data.

Validate and limit its size. Do not allow metadata to override resource ownership, permissions or routing security.

## 17. IVR Application Integration

Bizenly will contain a separate IVR application.

Bizenly's IVR application should manage customer-facing configuration, workflow building and business rules.

The SIP Controller should provide runtime execution and telephony infrastructure.

Provide APIs for:

- IVR workflow creation.
- Workflow update.
- Workflow validation.
- Workflow versioning.
- Workflow publication.
- Workflow activation.
- Workflow deactivation.
- DID-to-IVR mapping.
- WhatsApp number-to-IVR mapping where supported.
- Greeting and audio prompt management.
- Multilingual audio.
- Text-to-speech.
- DTMF menus.
- Speech recognition.
- Business hours.
- Holiday routing.
- Queue routing.
- Agent transfer.
- AI agent transfer.
- Voice translation.
- API-based business actions.
- Voicemail.
- Callback requests.
- Workflow execution logs.
- Workflow analytics.

Each active call must use a defined workflow version.

Publishing a new workflow must not unexpectedly change the behavior of an existing call.

Validate workflow graphs and enforce execution timeouts, recursion limits and safe external API access.

## 18. AI Calling Application Integration

Provide complete APIs for AI calling software and Bizenly's future AI application.

Support:

- AI agent provisioning.
- Agent prompt configuration.
- Knowledge base references.
- Voice selection.
- Language configuration.
- Automatic language detection.
- Speech-to-text configuration.
- Text-to-speech configuration.
- Realtime AI configuration.
- Business tool integration.
- Human handover.
- AI call initiation.
- AI call termination.
- Mid-call AI activation.
- Multilingual AI conversations.
- Bidirectional human voice translation.
- Translation language configuration.
- Transcription.
- Call summary.
- Call outcome.
- AI usage reporting.
- Budget enforcement.

Bizenly may manage AI agent business configuration through authorized APIs.

The SIP Controller must execute the actual media processing and AI provider integration.

Do not expose global AI provider secrets to Bizenly unless a separately authorized credential ownership model requires it.

## 19. Official WhatsApp SIP Integration

Implement a dedicated WhatsApp SIP provisioning module.

Support workstation-specific mapping of:

- WABA ID.
- Meta phone number ID.
- Business phone number.
- Voice account ID.
- Application ID.
- Workstation ID.
- Calling eligibility.
- Provider-supported SIP authentication.
- SIP hostname.
- SIP transport.
- Media encryption.
- Calling permissions.
- Incoming routing.
- Outgoing calling entitlement.
- IVR workflow.
- AI agent.
- Human agent routing.
- Webhook configuration.
- Provisioning status.
- Last verification result.

Provide a dedicated setup wizard and documentation for Bizenly's WhatsApp SIP App Settings.

Support provider-compatible provisioning and deprovisioning.

If a workstation is suspended or its WhatsApp calling service is disconnected, revoke its associated calling authorization and routing safely.

Do not delete the customer's WABA or WhatsApp messaging account as an unintended side effect.

Verify actual Meta capabilities and configuration requirements before implementation.

## 20. Incoming Call Integration

Implement the complete incoming call lifecycle:

```text
Customer calls DID or WhatsApp number
    ↓
SIP Controller receives the call
    ↓
Resolve provider, trunk and destination
    ↓
Resolve authorized application and workstation
    ↓
Create original call session
    ↓
Evaluate configured routing
    ↓
Send signed call.incoming webhook
    ↓
Bizenly identifies business app and employee
    ↓
Bizenly sends mobile push notification
    ↓
Employee accepts the call
    ↓
Bizenly requests authorized answer operation
    ↓
SIP Controller creates authorized media session
    ↓
WebRTC or SIP endpoint connects
    ↓
Bridge original customer call
    ↓
Generate call events, CDR and recording
    ↓
Synchronize results to Bizenly
```

A webhook must not originate a duplicate customer call.

Preserve the original call ID throughout the complete lifecycle.

Support incoming routing decisions through:

- Preconfigured routing.
- Application callback.
- IVR runtime.
- AI runtime.
- Agent queue.
- Direct extension.
- WebRTC agent.
- Configured fallback.

Do not depend indefinitely on an external application webhook.

Implement decision deadlines, timeout handling, fallback routing and asynchronous event delivery.

## 21. Mobile Notification and Agent Calling

Provide complete integration documentation for Bizenly mobile applications.

Support:

- Device registration.
- Agent availability.
- Agent session management.
- Incoming call notification payload.
- Short-lived call acceptance authorization.
- Android FCM integration.
- Android native calling experience.
- iOS APNs PushKit and CallKit integration.
- WebRTC media sessions.
- Answer and reject.
- Missed call handling.
- Ring cancellation.
- Call transfer.
- Hold and resume.
- Mute and unmute.
- Call merge.
- Conference participation.
- Call termination.
- Reconnection.
- Call status synchronization.

Bizenly should normally own employee device tokens and push notification delivery.

The SIP Controller should provide authoritative call events and authorized media session APIs.

Support optional direct push delivery only through an explicitly configured and authorized integration mode.

Prevent simultaneous call acceptance by multiple agents using atomic answer reservation.

## 22. Complete Call Management APIs

Provide comprehensive call control APIs for:

- Call origination.
- Call details.
- Active calls.
- Incoming calls.
- Answer.
- Reject.
- Hangup.
- Hold.
- Resume.
- Mute.
- Unmute.
- Blind transfer.
- Attended transfer.
- Call forwarding.
- Call parking.
- Call merge.
- Conference creation.
- Participant management.
- DTMF.
- Audio playback.
- Recording start.
- Recording stop.
- Recording pause.
- Recording resume.
- AI activation.
- AI deactivation.
- Translation activation.
- Translation deactivation.
- Human handover.
- Call history.
- CDR.
- Transcription.
- Summary.
- Quality metrics.
- Usage reporting.

Every operation must validate current call state, ownership, provider capability and authorization.

Implement capability-based responses when an operation is unsupported.

## 23. Dedicated Bizenly API Namespace

Implement a versioned Bizenly integration namespace.

Example proposed API endpoints:

```text
GET    /v1/integrations/bizenly/capabilities
GET    /v1/integrations/bizenly/health
GET    /v1/integrations/bizenly/resources

POST   /v1/integrations/bizenly/workstations
GET    /v1/integrations/bizenly/workstations
GET    /v1/integrations/bizenly/workstations/{id}
PATCH  /v1/integrations/bizenly/workstations/{id}

POST   /v1/integrations/bizenly/workstations/{id}/suspend
POST   /v1/integrations/bizenly/workstations/{id}/reactivate
POST   /v1/integrations/bizenly/workstations/{id}/decommission

GET    /v1/integrations/bizenly/workstations/{id}/resources
GET    /v1/integrations/bizenly/workstations/{id}/usage
GET    /v1/integrations/bizenly/workstations/{id}/dids
GET    /v1/integrations/bizenly/workstations/{id}/channels

GET    /v1/integrations/bizenly/dids
GET    /v1/integrations/bizenly/dids/available
GET    /v1/integrations/bizenly/dids/invalid
GET    /v1/integrations/bizenly/dids/{id}

POST   /v1/integrations/bizenly/dids/reserve
POST   /v1/integrations/bizenly/dids/assign
POST   /v1/integrations/bizenly/dids/bulk-assign
POST   /v1/integrations/bizenly/dids/{id}/release
POST   /v1/integrations/bizenly/dids/{id}/transfer
POST   /v1/integrations/bizenly/dids/{id}/replace
POST   /v1/integrations/bizenly/dids/{id}/verify

POST   /v1/integrations/bizenly/channels/allocate
POST   /v1/integrations/bizenly/channels/release
GET    /v1/integrations/bizenly/channels/usage

POST   /v1/integrations/bizenly/sip/endpoints
GET    /v1/integrations/bizenly/sip/endpoints
POST   /v1/integrations/bizenly/sip/endpoints/{id}/rotate
POST   /v1/integrations/bizenly/sip/endpoints/{id}/revoke

POST   /v1/integrations/bizenly/whatsapp-sip/provision
GET    /v1/integrations/bizenly/whatsapp-sip/accounts
POST   /v1/integrations/bizenly/whatsapp-sip/{id}/verify
POST   /v1/integrations/bizenly/whatsapp-sip/{id}/disconnect

POST   /v1/integrations/bizenly/webhooks
GET    /v1/integrations/bizenly/webhooks
POST   /v1/integrations/bizenly/webhooks/{id}/test

GET    /v1/integrations/bizenly/sync/snapshot
GET    /v1/integrations/bizenly/sync/changes
GET    /v1/integrations/bizenly/operations/{id}
```

Extend this namespace with the complete IVR, AI, translation, call control, recording, conference, reporting and WebRTC APIs.

Reuse existing domain services and authorization policies.

Do not duplicate telephony business logic merely to create a Bizenly-specific namespace.

## 24. Webhook Event System

Implement a durable, signed webhook event system.

Support at minimum:

```text
integration.connected
integration.disconnected
integration.degraded

workstation.provisioned
workstation.updated
workstation.suspended
workstation.reactivated
workstation.decommissioned

did.available
did.reserved
did.assigned
did.updated
did.invalid
did.degraded
did.restored
did.replacement.completed
did.release.requested
did.release.completed
did.release.failed
did.quarantined

channel.allocated
channel.released
channel.usage.updated
channel.limit.reached

sip.endpoint.created
sip.endpoint.registered
sip.endpoint.unregistered
sip.endpoint.revoked

whatsapp.sip.provisioned
whatsapp.sip.activated
whatsapp.sip.failed
whatsapp.sip.disconnected

call.incoming
call.created
call.ringing
call.answered
call.rejected
call.missed
call.transferred
call.merged
call.completed
call.failed

recording.completed
transcript.ready
summary.ready

ivr.execution.started
ivr.execution.completed

ai.session.started
ai.session.completed
ai.session.failed

translation.started
translation.completed

usage.updated
billing.reconciled
```

Include:

- Unique event ID.
- Event type.
- Schema version.
- Timestamp.
- Application ID.
- Workstation ID where applicable.
- Resource ID.
- Resource version.
- Correlation ID.
- Event payload.

Use HMAC-SHA256 signatures, timestamp validation and replay protection.

Implement durable event persistence, exponential retry, dead-letter handling, manual redelivery and delivery logs.

Support at-least-once delivery and require consumer idempotency.

Document that webhook ordering is not globally guaranteed.

## 25. Bidirectional Data Synchronization

Implement API-based synchronization and webhook-based incremental updates.

The SIP Controller is authoritative for actual infrastructure state, DID allocation execution, channel enforcement, call state, CDR and infrastructure usage.

Bizenly is authoritative for business entities, workstation lifecycle requests, employee permissions, subscription entitlements and customer-facing business configuration.

Support:

- Initial full synchronization.
- Incremental synchronization.
- Cursor-based changes.
- Resource versioning.
- Idempotent updates.
- Conflict detection.
- Reconciliation.
- Retry handling.
- Failed synchronization logs.
- Manual resynchronization.
- Periodic reconciliation.
- Stale data indicators.

Never implement uncontrolled last-write-wins synchronization between both systems.

Use explicit ownership rules for each resource and field.

## 26. Database Requirements

Extend the existing database schema as required.

Include or adapt:

```text
integration_applications
integration_api_clients
integration_scopes
integration_capabilities
integration_webhooks
integration_webhook_deliveries
integration_sync_cursors
integration_sync_logs

external_agencies
external_workstations
voice_accounts
workstation_resource_entitlements

did_numbers
did_reservations
did_assignments
did_assignment_history
did_release_jobs
did_quarantine_records
did_health_checks

channel_pools
channel_allocations
channel_reservations
channel_usage_records

sip_endpoints
sip_endpoint_credentials
whatsapp_sip_accounts

ivr_workflows
ivr_workflow_versions
ivr_executions

ai_agent_profiles
ai_sessions
translation_sessions

call_sessions
call_legs
call_events
call_recordings
call_transcripts
call_summaries

resource_operations
idempotency_records
usage_records
billing_ledger
audit_logs
```

Use database constraints, indexes, transactional operations and historical assignment records.

Do not overwrite historical ownership when a DID is reassigned.

Avoid duplicating existing tables unnecessarily.

Implement safe migrations for the existing project.

## 27. Bizenly-Specific Integration Documentation Portal

This is mandatory.

Create a dedicated documentation portal inside the SIP Controller for Bizenly integration.

Proposed documentation URLs:

```text
https://sip-api.betazeninfotech.com/docs/bizenly
https://sip-api.betazeninfotech.com/docs/bizenly/quick-start
https://sip-api.betazeninfotech.com/docs/bizenly/authentication
https://sip-api.betazeninfotech.com/docs/bizenly/workstations
https://sip-api.betazeninfotech.com/docs/bizenly/did-management
https://sip-api.betazeninfotech.com/docs/bizenly/channels
https://sip-api.betazeninfotech.com/docs/bizenly/ivr
https://sip-api.betazeninfotech.com/docs/bizenly/ai-calling
https://sip-api.betazeninfotech.com/docs/bizenly/translation
https://sip-api.betazeninfotech.com/docs/bizenly/whatsapp-sip
https://sip-api.betazeninfotech.com/docs/bizenly/webhooks
https://sip-api.betazeninfotech.com/docs/bizenly/mobile-calling
```

The URLs are proposed routes and must be implemented and verified during deployment.

Include:

- Complete integration overview.
- Architecture diagrams.
- Authentication instructions.
- App Settings configuration.
- API base URL.
- Endpoint reference.
- Request and response schemas.
- Required permissions.
- Error codes.
- Rate limits.
- Idempotency instructions.
- Webhook signature verification.
- Webhook event schemas.
- Workstation provisioning examples.
- DID assignment examples.
- DID release examples.
- Channel allocation examples.
- Invalid DID handling.
- IVR integration.
- AI calling integration.
- WhatsApp SIP setup.
- WebRTC integration.
- Flutter mobile integration.
- Data synchronization.
- Security requirements.
- Troubleshooting.
- Version history.
- Migration instructions.

Provide searchable documentation and copyable code examples.

Generate documentation from the actual implemented API contracts.

Do not allow documentation and implementation to become inconsistent.

Protect integration-specific sensitive documentation and account details with appropriate authorization.

## 28. Downloadable Integration Packages

Provide downloadable integration packages from the SIP Controller frontend.

Generate:

```text
BIZENLY_MASTER_INTEGRATION.md
BIZENLY_APP_SETTINGS_SETUP.md
BIZENLY_IVR_APP_INTEGRATION.md
BIZENLY_WHATSAPP_SIP_INTEGRATION.md
BIZENLY_WORKSTATION_RESOURCE_MANAGEMENT.md
BIZENLY_DID_MANAGEMENT.md
BIZENLY_CHANNEL_MANAGEMENT.md
BIZENLY_INTERNAL_APP_COMMUNICATION.md
BIZENLY_AI_CALLING_INTEGRATION.md
BIZENLY_MOBILE_CALLING_INTEGRATION.md
BIZENLY_WEBHOOK_INTEGRATION.md
BIZENLY_SECURITY_REQUIREMENTS.md
BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md

openapi.json
openapi.yaml
bizenly-postman-collection.json
bizenly-postman-environment.example.json
bizenly-integration-config.example.json
```

Provide TypeScript SDK support and Dart/Flutter integration examples.

Allow downloading a complete Bizenly integration documentation ZIP package.

The package must contain sufficient implementation instructions for a separate Claude Code session working inside the Bizenly repository.

Never include actual API secrets, SIP passwords, private keys or customer data in exported documentation packages.

## 29. Bizenly-Specific Integration Prompt Generator

Add a frontend feature named:

"Generate Bizenly Integration Prompt"

This feature must generate an implementation prompt based on the actual SIP Controller API version, supported capabilities and integration contracts.

The generated prompt must instruct the Bizenly development agent to:

- Inspect the existing Bizenly project.
- Preserve existing functionality.
- Integrate global Admin App Settings.
- Implement the workstation voice service layer.
- Implement DID and channel management.
- Implement internal application communication.
- Integrate IVR and AI calling.
- Integrate WhatsApp SIP.
- Implement incoming call webhooks.
- Implement mobile notification routing.
- Implement call management.
- Implement synchronization and reconciliation.
- Enforce agency and workstation ownership.
- Follow the actual OpenAPI specification.
- Implement and test the complete integration.

The generated prompt must reference downloadable integration documentation and API contracts.

Do not generate fictional endpoints that do not exist in the deployed SIP Controller.

## 30. Frontend Integration Management Pages

Add or upgrade the following SIP Controller pages:

```text
Integrations
├── Connected Applications
├── Bizenly Integration
│   ├── Overview
│   ├── Setup Wizard
│   ├── API Credentials
│   ├── Permissions
│   ├── Webhooks
│   ├── Agencies
│   ├── Workstations
│   ├── Voice Accounts
│   ├── DID Inventory
│   ├── DID Assignments
│   ├── Invalid DIDs
│   ├── Released DIDs
│   ├── Channel Allocations
│   ├── SIP Endpoints
│   ├── IVR Integration
│   ├── AI Integration
│   ├── WhatsApp SIP
│   ├── Live Calls
│   ├── Usage & Billing
│   ├── Synchronization
│   ├── API Logs
│   ├── Webhook Logs
│   ├── Documentation
│   ├── Download Integration Package
│   └── Generate Bizenly Integration Prompt
├── WAapi Integration
└── Other Application Integrations
```

All pages must use actual backend data.

Provide search, filtering, pagination, status indicators, operation progress, validation, audit history, contextual documentation and appropriate confirmation dialogs.

## 31. Security and Tenant Isolation

Enforce application, agency, workstation and voice account boundaries on every relevant API operation.

Implement:

- Scoped machine credentials.
- Short-lived access tokens.
- Credential rotation.
- API revocation.
- Rate limiting.
- Idempotency.
- Resource ownership validation.
- Webhook signatures.
- Replay protection.
- Secure secret storage.
- Audit logging.
- Fraud prevention.
- Recording access controls.
- Secure media authorization.
- Time-limited recording access URLs.
- Destination restrictions.
- Calling consent and applicable compliance controls.

Protect external webhook and callback configuration against SSRF, unsafe redirects and access to private infrastructure.

Use approved outbound destinations and validated URLs.

Do not trust client-supplied tenant identifiers as proof of authorization.

Bizenly's global application credential must remain in its backend and must never be exposed to workstation browsers or mobile applications.

Preserve the SIP Controller's owner-only administration, mandatory Email OTP, independent MFA and VPN-restricted administrative access.

## 32. Billing and Usage Integration

Provide detailed infrastructure usage to Bizenly.

Support:

- DID recurring charges.
- Channel recurring charges.
- Incoming call minutes.
- Outgoing call minutes.
- Billable call duration.
- Operator-specific usage.
- WhatsApp calling usage.
- AI usage.
- Translation usage.
- Recording storage usage.
- Conference usage.
- Workstation-level usage.
- Agency-level aggregation.
- Application-level aggregation.
- Daily and monthly reports.
- Usage reconciliation.
- Billing adjustment events.

Bizenly must be able to apply its own customer pricing, subscriptions and billing rules independently.

Use immutable or append-only financial usage records where appropriate.

Prevent duplicate billing during retries and synchronization.

## 33. Failure Handling and Reconciliation

Implement safe behavior when:

- Bizenly is offline.
- The SIP Controller API is unavailable.
- A webhook fails.
- A webhook is delivered twice.
- A workstation is suspended.
- A DID becomes invalid.
- A DID release is interrupted.
- A channel limit is reached.
- A telecom trunk is offline.
- Meta rejects provisioning.
- An AI provider fails.
- A mobile notification is delayed.
- Multiple agents accept simultaneously.
- An API credential expires.
- A synchronization conflict occurs.

Provide clear operation states, retry behavior, reconciliation tools and fallback routing.

Do not report successful completion until the authoritative operation has actually completed.

## 34. Mandatory Testing

Implement automated tests for:

- Application authentication.
- Scope enforcement.
- Workstation provisioning.
- Cross-workstation access denial.
- DID allocation.
- Concurrent DID assignment.
- DID reservation expiration.
- DID release during active calls.
- DID quarantine.
- Invalid DID replacement.
- Historical recording ownership.
- Channel capacity enforcement.
- SIP endpoint provisioning.
- Credential rotation.
- Webhook signatures.
- Webhook replay protection.
- Duplicate event handling.
- Synchronization conflicts.
- Incoming call routing.
- Concurrent call acceptance.
- IVR execution.
- AI session limits.
- Translation session limits.
- WhatsApp SIP provisioning contracts.
- Billing idempotency.
- Application suspension.
- Workstation decommissioning.

Use integration tests and provider-specific test environments where available.

Do not claim live telecom or Meta verification without actual authorized credentials and successful tests.

## 35. Existing Project Upgrade Strategy

Before implementation:

1. Audit the existing SIP Controller.
2. Identify reusable services.
3. Identify missing integration APIs.
4. Identify missing database relationships.
5. Identify existing security gaps.
6. Create an integration requirement coverage matrix.
7. Create an API compatibility assessment.
8. Create a database migration plan.
9. Create a phased implementation plan.
10. Update the persistent implementation tracker.

Then implement the actual upgrade.

Preserve backward compatibility for existing integrations wherever practical.

Do not rebuild the entire software unnecessarily.

## 36. Final Acceptance Criteria

The upgraded SIP Controller must allow the owner to:

1. Register Bizenly as an authorized application.
2. Generate API credentials.
3. Obtain a Bizenly-specific documentation URL.
4. Download the complete integration package.
5. Generate a Bizenly-specific Claude implementation prompt.
6. Configure and verify Bizenly webhooks.
7. Automatically provision workstation voice accounts.
8. Allow Bizenly to retrieve and allocate authorized DIDs.
9. Allow Bizenly to manage workstation channel entitlements.
10. Allow Bizenly to release, replace and transfer DIDs safely.
11. Synchronize invalid DID and resource status.
12. Allow Bizenly to provision authorized SIP endpoints.
13. Allow Bizenly to configure IVR workflows.
14. Allow Bizenly to configure AI calling and translation.
15. Allow Bizenly to configure supported official WhatsApp SIP calling.
16. Deliver incoming call events to Bizenly.
17. Support Bizenly mobile calling and notification integration.
18. Synchronize call history, recordings, transcripts and usage.
19. Maintain complete tenant isolation.
20. Preserve private owner-only infrastructure management.
21. Operate on the existing single VPS.

The integration must eliminate unnecessary manual workstation configuration inside the SIP Controller.

All supported business-level operations must be accessible through secure, documented and tested APIs.

## 37. Start Implementation

Read the existing project and master blueprint completely.

Treat this document as a supplementary mandatory integration specification.

If existing requirements conflict with this document, identify the conflict and resolve it safely without weakening security or changing the approved single-server architecture.

Create the implementation plan, requirement coverage matrix and migration strategy.

Then begin actual development.

Do not stop after creating documentation, frontend mockups or API skeletons.

Implement real backend functionality, database migrations, frontend management pages, API contracts, webhook delivery, synchronization, downloadable integration documentation and automated tests.

Clearly report implemented, tested, verified, pending and blocked functionality.

The final objective is a production-grade Central SIP Controller that Bizenly can use as its complete authorized telephony infrastructure provider across all agencies, workstations and internal business applications.
