import { PH, table, type Gen } from './gen';

const WS_OPS = ['bzCreateWorkstation', 'bzListWorkstations', 'bzGetWorkstation', 'bzUpdateWorkstation', 'bzSuspendWorkstation', 'bzReactivateWorkstation', 'bzArchiveWorkstation', 'bzDecommissionWorkstation', 'bzGetWorkstationResources', 'bzGetWorkstationUsage', 'bzListWorkstationDids', 'bzGetWorkstationChannels'];
const DID_OPS = ['bzListDids', 'bzListAvailableDids', 'bzListInvalidDids', 'bzGetDid', 'bzGetDidHistory', 'bzGetDidUsage', 'bzGetDidReplacementCandidates', 'bzReserveDid', 'bzCancelDidReservation', 'bzAssignDid', 'bzBulkAssignDids', 'bzReleaseDid', 'bzTransferDid', 'bzReplaceDid', 'bzVerifyDid'];
const CH_OPS = ['bzSetWorkstationChannels', 'bzAllocateChannels', 'bzReleaseChannels', 'bzChannelsUsage'];
const SIP_OPS = ['bzCreateSipEndpoint', 'bzListSipEndpoints', 'bzRotateSipEndpoint', 'bzRevokeSipEndpoint'];
const WA_OPS = ['bzProvisionWhatsappSip', 'bzListWhatsappSipAccounts', 'bzVerifyWhatsappSip', 'bzDisconnectWhatsappSip'];
const SYNC_OPS = ['bzSyncSnapshot', 'bzSyncChanges', 'bzSyncStatus', 'bzSyncResync', 'bzListOperations', 'bzGetOperation'];

export const WORKSTATION_OPS = WS_OPS;
export const DID_MGMT_OPS = DID_OPS;
export const CHANNEL_OPS = CH_OPS;
export const SIP_ENDPOINT_OPS = SIP_OPS;
export const WHATSAPP_OPS = WA_OPS;
export const SYNC_OPERATION_OPS = SYNC_OPS;

export function pageWorkstations(g: Gen): string {
  return `# Workstations

A workstation is the unit of isolation: one tenant of the controller, one set of numbers, channels, endpoints, calls and usage. Its id is Bizenly's own workstation id (a plain identifier of up to 128 characters); every other id in the integration API is a UUID.

${g.routesTable([...WS_OPS, 'bzListAgencies'])}

## Lifecycle

${table(
  ['Status', 'Meaning', 'Reached by'],
  [
    ['active', 'Normal operation.', `${g.op('bzCreateWorkstation')}, ${g.op('bzReactivateWorkstation')}`],
    ['suspended', 'Tenant disabled: SIP credentials, devices and WhatsApp routing stop, inbound calls to its numbers are refused. Numbers stay assigned.', g.op('bzSuspendWorkstation')],
    ['archived', 'Like suspended, kept for history. Can be reactivated.', g.op('bzArchiveWorkstation')],
    ['decommissioning', 'Asynchronous clean-up is running (operation).', g.op('bzDecommissionWorkstation')],
    ['decommissioned', 'Final. Numbers released, credentials revoked, channels released. CDR, recordings and usage are kept. The id cannot be provisioned again (`workstation_decommissioned`).', 'finished decommission'],
  ],
)}

Suspend and reactivate are synchronous. Decommission answers 202 with an operation: poll ${g.ep('bzGetOperation')} or wait for the \`workstation.decommissioned\` event. Reactivation restores only what suspension disabled.

## Who writes which field

The controller owns \`status\`, \`tenantId\`, \`agencyId\`, counts and timestamps. Bizenly owns \`displayName\`, \`agencyName\`, \`externalTenantId\`, \`subscriptionId\`, \`services\`, \`metadata\` and the defaults it chooses (\`defaultIncomingDidId\`, \`defaultOutgoingDidId\`). Send Bizenly-owned fields with \`expectedVersion\` (the current \`version\`): a mismatch answers \`version_conflict\` with the current version. Sending a controller-owned field answers \`field_not_writable\`.

## Provisioning rules

- With owner-managed workstations the workstation must already be in the application mapping; otherwise \`workstation_not_mapped\`.
- With application-managed workstations the controller adds it within the owner's \`maxWorkstations\` and \`maxAgencies\` (\`entitlement_exceeded\`).
- Provisioning is idempotent: repeating it returns the existing workstation with \`created: false\`.
- A bound token can read and change only its own workstation; creating workstations needs an unbound token.

## Examples

${g.samples('bzCreateWorkstation', { body: { workstationId: PH.ws, agencyId: PH.agency, displayName: 'Support desk', externalTenantId: 'tenant-77', services: ['voice', 'ivr'], metadata: { plan: 'standard' } } })}

${g.samples('bzUpdateWorkstation', { path: { id: '<workstationId>' }, body: { expectedVersion: 1, displayName: 'Support desk (day shift)' } })}

${g.samples('bzSuspendWorkstation', { path: { id: PH.ws }, body: { endActiveCalls: false } })}

## Reference

${g.reference([...WS_OPS, 'bzListAgencies'])}
`;
}

export function pageDidManagement(g: Gen): string {
  return `# DID management

${g.routesTable(DID_OPS)}

## The three statuses

Every DID has three independent statuses plus a health block, so "owned by the operator", "given to somebody" and "working right now" are never mixed up.

${table(
  ['Status', 'Values'],
  [
    ['providerStatus (set by the owner or health checks)', 'pending_activation, active, suspended, invalid, disconnected, unknown'],
    ['allocationStatus', 'available, reserved, assigned, release_pending, quarantined, released, retired'],
    ['operationalStatus', 'ready, busy, degraded, unreachable, maintenance, unknown'],
    ['health', '`state` ok, degraded or invalid, with `failureClass`, `failureReason` and `since`'],
  ],
)}

A DID can be assigned only when it is enabled, its provider status is active and its allocation status is available (or reserved by your own unexpired reservation), and it is visible to your application: within the owner's pool (\`didPool\`), allowed operators and allowed regions. The DID view shows the operator name and a stable \`trunkRef\` only; the trunk itself is never exposed. A DID allocated to another application answers \`not_found\`.

## Workflow

1. Find numbers: ${g.ep('bzListAvailableDids')} (filter by operator, region, type).
2. Optionally reserve: ${g.ep('bzReserveDid')} holds a number for the owner's reservation time (default 15 minutes); cancel with ${g.ep('bzCancelDidReservation')}.
3. Assign: ${g.ep('bzAssignDid')}, or up to 100 at once with ${g.ep('bzBulkAssignDids')} (each item succeeds or fails on its own; see \`results\`). Caps: \`maxDids\` of the entitlement (\`entitlement_exceeded\`).
4. Move between workstations of your application: ${g.ep('bzTransferDid')} (refused with \`did_busy\` while calls are live, unless \`activeCalls\` is \`terminate\`).
5. Release: ${g.ep('bzReleaseDid')} (asynchronous, see below).

## Release

Release is an operation, never an instant delete:

1. Ownership of the DID and workstation is checked.
2. The DID becomes \`release_pending\`; new calls are refused.
3. Live calls are handled by the policy: \`wait\` (up to four hours, then the release fails with \`did.release.failed\` and the DID stays release_pending) or \`terminate\`.
4. Routing, outbound caller id use and pending ring sessions for the DID are cleaned.
5. The assignment history row is closed; CDR and recordings stay.
6. A billing closing marker is written (\`billing.reconciled\`).
7. The DID becomes \`quarantined\` for the owner's quarantine days; events \`did.release.completed\` and \`did.quarantined\` follow.
8. After quarantine, if the number is healthy, it becomes \`available\` again (\`did.available\`).

The operator subscription is never touched by a release. Poll ${g.ep('bzGetOperation')} or wait for events.

## Invalid DIDs and replacement

A DID is marked invalid only on hard evidence: the owner or provider status says suspended, invalid or disconnected; or repeated provider rejections over at least 15 minutes with no success while the trunk is up; or a hard configuration mismatch. One failed call never changes health. A trunk outage makes the DID \`unreachable\` and \`degraded\`, not invalid.

- ${g.ep('bzListInvalidDids')} lists affected numbers; events \`did.degraded\`, \`did.invalid\`, \`did.restored\`.
- ${g.ep('bzVerifyDid')} runs the checks now (no call is placed).
- ${g.ep('bzGetDidReplacementCandidates')} suggests available numbers (same operator first, then region).
- ${g.ep('bzReplaceDid')} (asynchronous) assigns the new number to the same workstation, copies routing and defaults, and quarantines the old one; \`did.replacement.completed\` announces it.

Failure classes: operator_suspension, invalid_provider_assignment, trunk_failure, unauthorised_caller_id, repeated_routing_failures, provider_rejection, configuration_mismatch, expired_entitlement, workstation_mapping_mismatch.

## Examples

${g.samples('bzAssignDid', { body: { number: PH.e164, workstationId: PH.ws, setDefaultIncoming: true } })}

${g.samples('bzReleaseDid', { path: { id: '<didId>' }, body: { activeCalls: 'wait', reason: 'customer left' } })}

${g.samples('bzReplaceDid', { path: { id: '<didId>' }, body: { activeCalls: 'wait', reason: 'provider rejects calls' } })}

## Reference

${g.reference(DID_OPS)}
`;
}

export function pageChannels(g: Gen): string {
  return `# Channels and capacity

A channel is one concurrent call. The owner gives your application a pool (\`channelsTotal\` in ${g.ep('bzGetEntitlements')}); you divide it between workstations.

${g.routesTable(CH_OPS)}

## Model

- **Dedicated channels** are reserved for a workstation and counted against the pool. The sum over all workstations can never exceed the pool (\`capacity_exceeded\`).
- **Burst** is extra capacity a workstation may use from the unreserved remainder; it is not committed.
- Optional limits per workstation: inbound maximum, outbound maximum, calls per second, maximum call duration, daily and monthly minutes, AI sessions, translation sessions, conference legs, AI budget.
- Without an allocation a workstation is limited only by the application and the platform.

## Enforcement

In controlled runtime mode the controller checks each new call against the allocation before it is bridged and refuses with a busy answer plus the \`channel.limit.reached\` event (\`limit\`: workstation channels, DID concurrency or direction). Direct runtime mode cannot enforce inbound limits; ${g.ep('bzGetCapabilities')} reports \`capacityEnforcement\` so you can tell users. Physical operator limits are always enforced on top.

Self-service needs \`channelSelfService\` in the entitlements; otherwise \`self_service_disabled\`.

## Examples

${g.samples('bzAllocateChannels', { body: { workstationId: PH.ws, mode: 'dedicated', channels: 5, burst: 2 } })}

${g.samples('bzChannelsUsage')}

## Reference

${g.reference(CH_OPS)}
`;
}

export function pageSipEndpoints(g: Gen): string {
  return `# SIP endpoints

A SIP endpoint is a credential for one agent device or softphone of a workstation (a voice account of the controller, used through a facade with Bizenly vocabulary).

${g.routesTable(SIP_OPS)}

Rules:

- The SIP password appears once, in the create and rotate answers. It is not stored by idempotency; a replay shows it as null. Hand it to the device and discard it.
- \`dtmfMode\` (optional on create, always present on the endpoint) sets how the endpoint sends and receives touch tones: \`rfc4733\` (default), \`inband\`, \`info\` or \`auto\`. A WebRTC endpoint is always \`rfc4733\`; another value together with \`webrtc: true\` is refused with \`validation_failed\`. A new mode reaches the phone after the owner applies the SIP configuration.
- Revoking an endpoint stops registration and revokes its devices.
- A suspended workstation's endpoints stop registering and come back on reactivation.
- A token bound to a workstation can create endpoints only for that workstation.
- Events: \`sip.endpoint.created\`, \`sip.endpoint.registered\`, \`sip.endpoint.unregistered\`, \`sip.endpoint.revoked\`.

For browser or mobile WebRTC use ${g.ep('createWebrtcSession')} (see ${g.link('mobile-calling', 'Mobile calling')}).

${g.samples('bzCreateSipEndpoint', { body: { workstationId: PH.ws, displayName: 'Agent Asha', externalRef: 'user-42', webrtc: true, incomingMode: 'claim' } })}

${g.reference(SIP_OPS)}
`;
}

export function pageWhatsappSip(g: Gen): string {
  return `# WhatsApp SIP (official Meta WhatsApp Business Calling)

This integration supports the **official Meta WhatsApp Business Calling** only. QR-code based, unofficial WhatsApp connectivity is not supported and is refused with \`qr_session_not_supported\`.

${g.routesTable(WA_OPS)}

## What you need

- The owner has configured Meta calling on the controller (${g.ep('bzGetCapabilities')} reports \`whatsappCalling\` as available, or not configured).
- A WhatsApp Business account and phone number that Meta has enabled for calling. Eligibility, call permissions and quality rules are decided by Meta; check Meta's current WhatsApp Business Calling documentation for the exact requirements of your account.
- The scope \`meta:provision\`.

## Flow

1. ${g.ep('bzProvisionWhatsappSip')} for a workstation. The controller prepares the connection and reports \`state\` and \`blockers\` (what is still missing, for example a Meta-side step).
2. Complete the Meta-side steps shown in the answer. The controller never touches your WABA settings on its own.
3. ${g.ep('bzVerifyWhatsappSip')} re-checks the account against Meta. Events: \`whatsapp.sip.provisioned\`, \`whatsapp.sip.activated\`, \`whatsapp.sip.failed\`.
4. Inbound WhatsApp calls then arrive as normal calls for the workstation (see ${g.link('incoming-calls', 'Incoming calls')}).
5. ${g.ep('bzDisconnectWhatsappSip')} removes the account from routing; the WABA itself is not touched.

Business-initiated calls need the user's call permission: use ${g.ep('requestCallPermission')} and ${g.ep('getCallPermission')}, then ${g.ep('createWhatsAppCall')}. Without permission the answer is \`whatsapp_permission_required\`.

${g.samples('bzProvisionWhatsappSip', { body: { workstationId: PH.ws, phoneNumberId: '100000000000001', wabaId: '100000000000002', businessNumber: PH.e164 } })}

${g.reference(WA_OPS)}
`;
}

export function pageSync(g: Gen): string {
  return `# Synchronisation and reconciliation

${g.routesTable(SYNC_OPS)}

Bizenly keeps a local copy of workstations, DIDs, channel allocations, SIP endpoints and WhatsApp accounts. The controller keeps an ordered change feed so the copy can be kept exact without polling everything.

## Procedure

1. Take a snapshot: page through ${g.ep('bzSyncSnapshot')} for each resource type. The first page gives a \`snapshotCursor\` read before paging started.
2. Follow the feed: ${g.ep('bzSyncChanges')} with that cursor returns changes ordered by sequence (\`upsert\` with the full view, or \`delete\`). Store the last sequence you applied.
3. Compare \`resource.version\` (also in webhook envelopes): ignore anything older than what you hold.
4. A cursor older than the retention window answers \`cursor_expired\` (410): take a new snapshot.
5. ${g.ep('bzSyncStatus')} shows your cursor, the lag, the stale flag and the last reconciliation result.
6. On \`integration.resync.requested\` (sent after ${g.ep('bzSyncResync')} or an owner action) run steps 1 and 2 again.

## Who is authoritative

The controller wins for infrastructure status, DID allocation, channel use, call state, CDR and usage. Bizenly wins for display names, agency names, external ids, subscription references, services, metadata and the defaults it chose. There is no last-write-wins: Bizenly-owned fields change only by PATCH with \`expectedVersion\`.

The controller also reconciles itself hourly (allocations against status, counters against reservations, workstations against mapping) and repairs or reports drift.

## Operations

Asynchronous work (DID release and replacement, bulk assign, decommission, resync) answers 202 with an operation. States: pending, running, waiting, succeeded, failed, cancelled. Read them with ${g.ep('bzGetOperation')} or ${g.ep('bzListOperations')}. A terminal state never changes.

${g.reference(SYNC_OPS)}
`;
}

export function pageInternal(g: Gen): string {
  return `# Internal application communication

Agents of Bizenly can call each other through the controller: a call from one voice account to another voice account of the same application.

${g.routesTable(['createCall', 'listVoiceAccounts', 'getVoiceAccount', 'transferCall', 'forwardCall', 'getCallEvents'])}

Rules:

- The destination must be a voice account of the same application. A voice account of another application is not reachable.
- Calls between **workstations** are allowed only when the owner enabled \`allowCrossWorkstationInternalCalls\` in the entitlements (existing applications keep their old behaviour; new ones start with it off). Otherwise both accounts must belong to the same workstation.
- Both ends are checked against the token binding: a bound token can only call between accounts inside its binding.
- Attach context with \`metadata\` on the call: \`module\`, \`entityType\`, \`entityId\`, \`initiatedBy\`, \`correlationId\` and up to ten custom keys (values up to 128 characters). Metadata is data only; it is never used for routing or ownership. \`correlationId\` is copied into the event envelope.
- Voice account ids and extensions are scoped to the application.

${g.samples('createCall', { body: { voiceAccountId: PH.uuid, destination: '2001', metadata: { module: 'tickets', entityType: 'ticket', entityId: '<ticketId>', initiatedBy: '<userId>' } } })}
`;
}

export function pageBilling(g: Gen): string {
  return `# Billing and usage

The controller meters; Bizenly prices its own customers. Usage is attributed to the application, workstation and DID.

${g.routesTable(['bzGetResources', 'bzGetWorkstationResources', 'bzGetWorkstationUsage', 'bzGetUsageReport', 'bzChannelsUsage', 'usage', 'channelsUsage', 'billingSummary', 'listStatements', 'getStatement'])}

- ${g.ep('bzGetResources')} is the dashboard for the application (add the agency or workstation query to narrow it).
- ${g.ep('bzGetWorkstationUsage')} gives metered usage per workstation per day: calls, minutes, AI, translation, recording.
- ${g.ep('bzGetUsageReport')} is the billing report: DID rental days, channel days, inbound, outbound and internal calls with billable seconds, seconds per operator, WhatsApp calling, AI, translation, recording storage and conference usage. Group it by application, agency or workstation and bucket it by day or month (\`groupBy\`, \`bucket\`, \`period\` or \`from\`/\`to\`).
- Events \`usage.updated\` (totals for a period changed) and \`billing.reconciled\` (the daily reconciliation ran, with counts of sessions without usage and missing DID rental) let you refresh your own billing.
- Counters can lag by up to ten seconds; statements are final after the period closes.
- Use \`eventId\` and the period to make your billing import idempotent.

${g.reference(['bzGetResources', 'bzGetWorkstationUsage', 'bzGetUsageReport'])}
`;
}
