import { connect } from 'node:tls';

/**
 * Reads the validity end of the certificate a local TLS listener serves for a given host name
 * (SNI). The handshake goes to 127.0.0.1 only; `rejectUnauthorized: false` is used solely to be
 * able to read the peer certificate: nothing is sent over the connection and no trust decision
 * is made from it.
 */
export function probeCertExpiry(host: string, port = 443, timeoutMs = 3000): Promise<number | null> {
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
      const to = cert && typeof cert.valid_to === 'string' ? Date.parse(cert.valid_to) : NaN;
      finish(Number.isFinite(to) ? Math.floor((to - Date.now()) / 1000) : null);
    });
    sock.on('timeout', () => finish(null));
    sock.on('error', () => finish(null));
  });
}
