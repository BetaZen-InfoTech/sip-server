import { useEffect, useState } from 'react';
import { api, type TlsState } from './api';

export interface PublicEndpoint {
  /** Base URL applications should call, ending in /v1. */
  url: string;
  /** True when the URL uses a hostname with a trusted (production) certificate. */
  trusted: boolean;
}

/** Where applications should call: the trusted API hostname once it is live, otherwise this panel's own address. */
export function publicEndpoint(tls: TlsState | null): PublicEndpoint {
  const d = tls?.activeDomains;
  if (d && !d.staging) return { url: `https://${d.apiHost ?? d.adminHost}/v1`, trusted: true };
  return { url: `${window.location.origin}/v1`, trusted: false };
}

/** Loads the certificate state once and returns the endpoint (falls back to this origin while loading or on error). */
export function usePublicEndpoint(): PublicEndpoint {
  const [tls, setTls] = useState<TlsState | null>(null);
  useEffect(() => {
    let alive = true;
    api<TlsState>('GET', '/tls')
      .then((t) => alive && setTls(t))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return publicEndpoint(tls);
}
