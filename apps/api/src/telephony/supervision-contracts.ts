/**
 * The narrow surface between the call runtime and call supervision (CALL-06, ADR-82). The runtime
 * owns Asterisk; the supervision service decides what to do. Calls into the handle are only valid
 * inside withSupervision() or inside the hook methods (both already run on the call's chain).
 */

export interface SupervisionCallInfo {
  sessionId: string;
  state: string;
  mode: string | null;
  direction: 'inbound' | 'outbound' | 'internal';
  bridgeId: string | null;
  partyChannelId: string;
  appId: string | null;
  tenantId: string | null;
  answeredAt: Date | null;
  legs: { id: string; role: string; state: string; endpoint: string | null; trunk: string | null }[];
}

export interface SupervisionHandle {
  info(): SupervisionCallInfo;
  /** POST /channels/{leg}/snoop spy=both, whisper none|out, app bz-calls, snoopId bz-<sid>-x<n>; the id is added to aux_channels first. */
  snoop(legChannelId: string, whisper: 'none' | 'out'): Promise<string>;
  /** POST /channels endpoint PJSIP/<username>, app bz-calls, appArgs sup,<sid>, channelId bz-<sid>-x<n>, timeout; StasisStart = answered. */
  dialSupervisor(endpointUsername: string, timeoutSec: number, callerIdName: string): Promise<string>;
  auxBridge(tag: string): Promise<string>;
  moveChannel(channelId: string, toBridge: string | 'main'): Promise<void>;
  removeAux(channelId: string): Promise<void>;
  destroyAuxBridge(bridgeId: string): Promise<void>;
  play(channelId: string, media: string): Promise<string>;
  logEvent(type: 'supervision_started' | 'supervision_mode' | 'supervision_ended', data?: Record<string, string | number | boolean | null>): Promise<void>;
}

export interface SupervisionHook {
  owns(sessionId: string, channelId: string): boolean;
  onAuxStarted(call: SupervisionHandle, channelId: string): Promise<void>;
  onAuxGone(call: SupervisionHandle | null, sessionId: string, channelId: string): Promise<void>;
  onCallEnded(sessionId: string): Promise<void>;
}
