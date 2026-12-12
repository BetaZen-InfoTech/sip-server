import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';
import type { PushMessage } from '../contracts';

/** Direct push credentials per application (optional; the application backend pushes by default - ADR-33). */
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/;

export interface FcmCredential {
  projectId: string;
  clientEmail: string;
  privateKeyPem: string;
}
export interface ApnsCredential {
  keyId: string;
  teamId: string;
  bundleId: string;
  environment: 'sandbox' | 'production';
  privateKeyPem: string;
}

export const FcmInput = z.object({ serviceAccountJson: z.string().min(2).max(16_384) }).strict();
export const ApnsInput = z
  .object({
    keyId: z.string().regex(/^[A-Z0-9]{10}$/, '10 upper-case letters or digits'),
    teamId: z.string().regex(/^[A-Z0-9]{10}$/, '10 upper-case letters or digits'),
    bundleId: z.string().regex(/^[A-Za-z0-9.-]{3,150}$/, 'reverse-DNS bundle id'),
    privateKeyPem: z.string().min(50).max(4096),
    environment: z.enum(['sandbox', 'production']),
  })
  .strict();
export const PushTestInput = z.object({ deviceId: z.string().uuid() }).strict();

export class PushInputError extends Error {
  override readonly name = 'PushInputError';
  constructor(message: string, readonly path: string) {
    super(message);
  }
}

/** Service-account JSON from the Google Cloud console: only the fields needed to sign an OAuth assertion are kept. */
export function parseFcmServiceAccount(json: string): FcmCredential {
  let o: unknown;
  try {
    o = JSON.parse(json);
  } catch {
    throw new PushInputError('not valid JSON', 'serviceAccountJson');
  }
  const r = o as Record<string, unknown>;
  if (!r || typeof r !== 'object' || r.type !== 'service_account') throw new PushInputError('not a Google service-account key (type must be service_account)', 'serviceAccountJson');
  const projectId = typeof r.project_id === 'string' ? r.project_id : '';
  const clientEmail = typeof r.client_email === 'string' ? r.client_email : '';
  const pem = typeof r.private_key === 'string' ? r.private_key : '';
  if (!PROJECT_ID.test(projectId)) throw new PushInputError('project_id is missing or invalid', 'serviceAccountJson');
  if (!EMAIL.test(clientEmail)) throw new PushInputError('client_email is missing or invalid', 'serviceAccountJson');
  try {
    const k = createPrivateKey(pem);
    if (k.asymmetricKeyType !== 'rsa') throw new Error('not rsa');
  } catch {
    throw new PushInputError('private_key is not an RSA private key in PEM format', 'serviceAccountJson');
  }
  return { projectId, clientEmail, privateKeyPem: pem };
}

export function checkApnsKey(pem: string): void {
  try {
    const k = createPrivateKey(pem);
    if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('not P-256');
  } catch {
    throw new PushInputError('privateKeyPem must be the .p8 key from Apple (EC P-256, PKCS#8 PEM)', 'privateKeyPem');
  }
}

export interface PushStatusView {
  fcm: { configured: true; projectId: string; clientEmail: string; updatedAt: string } | null;
  apns: { configured: true; keyId: string; teamId: string; bundleId: string; environment: 'sandbox' | 'production'; updatedAt: string } | null;
  /** Phase 13: active iOS devices whose registered APNs topic is not `<bundleId>.voip` (after a bundle id change). */
  apnsTopicMismatch?: number;
}

/** The APNs VoIP topic of a bundle id (Apple: the bundle id with the `.voip` suffix). */
export const apnsVoipTopic = (bundleId: string): string => `${bundleId}.voip`;
/** The settings row that holds an application's non-secret push identifiers (same id as PushService uses). */
export const pushMetaId = (appId: string): string => `push.${appId.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;

/** The data payload shared by FCM and APNs: ids and timestamps only, never a credential or token (ADR-33). */
export function payloadFields(msg: PushMessage, sentAt: string): Record<string, string> {
  const s = (v: string | null | undefined) => v ?? '';
  switch (msg.type) {
    case 'bz.incoming_call':
      return { type: msg.type, v: '1', callId: msg.callId, applicationId: msg.applicationId, tenantId: s(msg.tenantId), voiceAccountId: s(msg.voiceAccountId), from: msg.from, did: s(msg.did), expiresAt: msg.expiresAt, sentAt };
    case 'bz.call_cancelled':
      return { type: msg.type, v: '1', callId: msg.callId, applicationId: msg.applicationId, reason: msg.reason, sentAt };
    case 'bz.test':
      return { type: msg.type, v: '1', applicationId: msg.applicationId, sentAt: msg.sentAt };
  }
}

export const collapseKey = (msg: PushMessage): string => (msg.type === 'bz.test' ? 'bztest' : `bzcall-${msg.callId}`);
