/** Browser side of WebAuthn: JSON (base64url) <-> ArrayBuffer conversion around navigator.credentials. No library. */

export function b64urlToBuffer(s: string): ArrayBuffer {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function bufferToB64url(b: ArrayBuffer | ArrayBufferView): string {
  const bytes = b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  let bin = '';
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface DescriptorJSON { id: string; type: 'public-key'; transports?: string[] }
export interface CreationOptionsJSON {
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout?: number;
  attestation?: AttestationConveyancePreference;
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  excludeCredentials?: DescriptorJSON[];
}
export interface RequestOptionsJSON {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: DescriptorJSON[];
}

const descriptor = (d: DescriptorJSON): PublicKeyCredentialDescriptor => ({ type: d.type, id: b64urlToBuffer(d.id), transports: d.transports as AuthenticatorTransport[] | undefined });

export function toCreationOptions(j: CreationOptionsJSON): PublicKeyCredentialCreationOptions {
  return {
    rp: j.rp,
    user: { id: b64urlToBuffer(j.user.id), name: j.user.name, displayName: j.user.displayName },
    challenge: b64urlToBuffer(j.challenge),
    pubKeyCredParams: j.pubKeyCredParams,
    timeout: j.timeout,
    attestation: j.attestation,
    authenticatorSelection: j.authenticatorSelection,
    excludeCredentials: j.excludeCredentials?.map(descriptor),
  };
}

export function toRequestOptions(j: RequestOptionsJSON): PublicKeyCredentialRequestOptions {
  return { challenge: b64urlToBuffer(j.challenge), rpId: j.rpId, timeout: j.timeout, userVerification: j.userVerification, allowCredentials: j.allowCredentials?.map(descriptor) };
}

export interface RegistrationResponseJSON {
  id: string; rawId: string; type: 'public-key';
  response: { clientDataJSON: string; attestationObject: string; transports?: string[] };
  clientExtensionResults: Record<string, unknown>;
}
export interface AuthenticationResponseJSON {
  id: string; rawId: string; type: 'public-key';
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
  clientExtensionResults: Record<string, unknown>;
}

export function webauthnSupported(): boolean {
  return typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;
}

export async function createCredential(options: CreationOptionsJSON): Promise<RegistrationResponseJSON> {
  const cred = (await navigator.credentials.create({ publicKey: toCreationOptions(options) })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No credential was created.');
  const r = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id,
    rawId: bufferToB64url(cred.rawId),
    type: 'public-key',
    response: { clientDataJSON: bufferToB64url(r.clientDataJSON), attestationObject: bufferToB64url(r.attestationObject), transports: r.getTransports?.() },
    clientExtensionResults: cred.getClientExtensionResults() as Record<string, unknown>,
  };
}

export async function getAssertion(options: RequestOptionsJSON): Promise<AuthenticationResponseJSON> {
  const cred = (await navigator.credentials.get({ publicKey: toRequestOptions(options) })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No security key answered.');
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: bufferToB64url(cred.rawId),
    type: 'public-key',
    response: {
      clientDataJSON: bufferToB64url(r.clientDataJSON),
      authenticatorData: bufferToB64url(r.authenticatorData),
      signature: bufferToB64url(r.signature),
      userHandle: r.userHandle ? bufferToB64url(r.userHandle) : undefined,
    },
    clientExtensionResults: cred.getClientExtensionResults() as Record<string, unknown>,
  };
}

/** A user-readable text for the common browser errors (cancelled, timed out, no matching key). */
export function describeWebAuthnError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError') return 'The request was cancelled or timed out. Try again and touch your security key when it blinks.';
  if (name === 'InvalidStateError') return 'This security key is already registered.';
  if (name === 'SecurityError') return 'The browser refused: open the panel at its https hostname (not an IP address).';
  return e instanceof Error ? e.message : 'The security key request failed.';
}
