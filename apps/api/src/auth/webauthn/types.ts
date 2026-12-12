/** WebAuthn Level 3 JSON forms (base64url strings), as produced by PublicKeyCredential.toJSON(). */

export interface PublicKeyCredentialCreationOptionsJSON {
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout: number;
  attestation: 'none';
  authenticatorSelection: { residentKey: 'discouraged'; userVerification: 'preferred' };
  excludeCredentials: { type: 'public-key'; id: string; transports?: string[] }[];
}

export interface PublicKeyCredentialRequestOptionsJSON {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: 'preferred';
  allowCredentials: { type: 'public-key'; id: string; transports?: string[] }[];
}

export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  response: { clientDataJSON: string; attestationObject: string; transports?: string[] };
  clientExtensionResults?: Record<string, unknown>;
}

export interface AuthenticationResponseJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string | null };
  clientExtensionResults?: Record<string, unknown>;
}

export interface WebAuthnCredentialView {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  transports: string[];
  backupEligible: boolean | null;
  alg: number;
}

export interface WebAuthnStatus {
  available: boolean;
  blockedReason: string | null;
  rpId: string | null;
  origin: string | null;
  credentials: WebAuthnCredentialView[];
}
