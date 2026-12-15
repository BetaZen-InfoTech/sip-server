import { betazen } from './client.ts';

/**
 * What YOUR backend exposes to the mobile app. `user` comes from YOUR session check (not from the request body):
 * the voice account must belong to that user's workstation in YOUR database before you call the controller.
 */
export interface AppUser {
  voiceAccountIdFor(callId: string): Promise<string | null>; // the account this user may answer with
  deviceId?: string;
}

export async function answer(user: AppUser, callId: string) {
  const voiceAccountId = await user.voiceAccountIdFor(callId);
  if (!voiceAccountId) throw Object.assign(new Error('forbidden'), { status: 403 });
  // The answer holds a single-use join token: pass it to the device, do not cache or log it.
  return betazen.calls.answer(callId, { voiceAccountId, ...(user.deviceId ? { deviceId: user.deviceId } : {}) });
}

export async function reject(user: AppUser, callId: string) {
  if (!(await user.voiceAccountIdFor(callId))) throw Object.assign(new Error('forbidden'), { status: 403 });
  return betazen.calls.reject(callId, {});
}

export async function webrtcSession(user: AppUser, callId: string) {
  const voiceAccountId = await user.voiceAccountIdFor(callId);
  if (!voiceAccountId) throw Object.assign(new Error('forbidden'), { status: 403 });
  return betazen.webrtc.createSession({ voiceAccountId }); // short-lived ICE/TURN credentials
}
