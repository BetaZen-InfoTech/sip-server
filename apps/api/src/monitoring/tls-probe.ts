import { connect, checkServerIdentity } from 'node:tls';

/**
 * Reads the validity end of the certificate a local TLS listener serves for a given host name
 * (SNI). The handshake goes to 127.0.0.1 only; `rejectUnauthorized: false` is used solely to be
 * able to read the peer certificate: nothing is sent over the connection and no trust decision
 * is made from it.
 *
 * `requireNameMatch`: return a value only when the certificate actually covers `host`. A listener
 * that has no certificate for the name (it serves its default one) then yields null instead of
 * the default certificate's expiry, so a service that is not set up never raises a false alert.
 */
export function probeCertExpiry(host: string, port = 443, timeoutMs = 3000, requireNameMatch = false): Promise<number | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: number | null) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(v);
    };
    const sock = connect({ host: '127.0.0.1', port, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const cert = sock.getPeerCertificate();
      if (requireNameMatch && (!cert || checkServerIdentity(host, cert) !== undefined)) return finish(null);
      const to = cert && typeof cert.valid_to === 'string' ? Date.parse(cert.valid_to) : NaN;
      finish(Number.isFinite(to) ? Math.floor((to - Date.now()) / 1000) : null);
    });
    sock.on('timeout', () => finish(null));
    sock.on('error', () => finish(null));
  });
}
