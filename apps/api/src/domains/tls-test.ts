import { lookup } from 'node:dns/promises';
import { checkServerIdentity, connect, type PeerCertificate } from 'node:tls';
import { classifyAddress } from './providers/http';
import { TLS_PORT_BY_ROLE } from './domain-roles';

export interface TlsTestResult {
  host: string;
  port: number;
  address: string | null;
  ok: boolean;
  reachable: boolean;
  /** The certificate covers the host name. */
  nameMatches: boolean;
  /** Chain valid for a public CA (what a browser or SIP client checks). */
  trusted: boolean;
  trustError: string | null;
  issuer: string | null;
  subject: string | null;
  names: string[];
  validFrom: string | null;
  validTo: string | null;
  daysLeft: number | null;
  protocol: string | null;
  error: string | null;
}

const empty = (host: string, port: number): TlsTestResult => ({ host, port, address: null, ok: false, reachable: false, nameMatches: false, trusted: false, trustError: null, issuer: null, subject: null, names: [], validFrom: null, validTo: null, daysLeft: null, protocol: null, error: null });

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const dn = (o: { O?: string | string[]; CN?: string | string[] } | undefined) => (o ? [one(o.CN), one(o.O)].filter(Boolean).join(' / ') || null : null);

export interface TlsTestDeps {
  now?: () => Date;
  resolve?: (host: string) => Promise<string>;
  timeoutMs?: number;
  /** Tests only (never passed by the controller): a local TLS server on another port, loopback allowed, with its own CA. */
  testing?: { port?: number; allowLoopback?: boolean; ca?: string };
}

/**
 * A real TLS handshake with a role hostname on its service port. The caller must already have
 * checked that `host` is one of this product's configured hostnames; the target address is the
 * name's DNS answer, refused when it is loopback, link-local or reserved (this server's own public address is fine: that is the normal case).
 * Nothing is sent after the handshake.
 */
export async function runTlsTest(host: string, role: string, deps: TlsTestDeps = {}): Promise<TlsTestResult> {
  const port = deps.testing?.port ?? TLS_PORT_BY_ROLE[role];
  const out = empty(host, port ?? 0);
  if (!port) return { ...out, error: 'this role has no TLS service port' };
  let address: string;
  try {
    address = await (deps.resolve ?? (async (h) => (await lookup(h)).address))(host);
  } catch {
    return { ...out, error: `${host} does not resolve in DNS` };
  }
  out.address = address;
  const cls = classifyAddress(address, []);
  if (cls === 'forbidden' && !(deps.testing?.allowLoopback && address === '127.0.0.1')) {
    return { ...out, error: `${host} resolves to ${address}, which is a loopback, link-local or reserved address; fix the DNS record (see DNS check)` };
  }
  const now = (deps.now ?? (() => new Date()))();
  return new Promise<TlsTestResult>((resolve) => {
    let done = false;
    const finish = (r: TlsTestResult) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(r);
    };
    const sock = connect({ host: address, port, servername: host, rejectUnauthorized: false, ...(deps.testing?.ca ? { ca: deps.testing.ca } : {}), timeout: deps.timeoutMs ?? 5000 }, () => {
      const cert = sock.getPeerCertificate() as PeerCertificate;
      if (!cert || !cert.valid_to) return finish({ ...out, reachable: true, error: 'the server presented no certificate' });
      const to = Date.parse(cert.valid_to);
      const names = [...(cert.subjectaltname ?? '').split(',').map((s) => s.trim()).filter((s) => s.startsWith('DNS:')).map((s) => s.slice(4))];
      const nameMatches = checkServerIdentity(host, cert) === undefined;
      const authErr = sock.authorizationError ? String(sock.authorizationError) : null;
      const daysLeft = Number.isFinite(to) ? Math.floor((to - now.getTime()) / 86_400_000) : null;
      finish({
        ...out,
        reachable: true,
        nameMatches,
        trusted: sock.authorized === true,
        trustError: authErr,
        issuer: dn(cert.issuer),
        subject: dn(cert.subject),
        names,
        validFrom: cert.valid_from ? new Date(cert.valid_from).toISOString() : null,
        validTo: Number.isFinite(to) ? new Date(to).toISOString() : null,
        daysLeft,
        protocol: sock.getProtocol(),
        ok: nameMatches && sock.authorized === true && daysLeft !== null && daysLeft >= 0,
      });
    });
    sock.on('timeout', () => finish({ ...out, error: `no TLS answer from ${address}:${port} within ${(deps.timeoutMs ?? 5000) / 1000} s (service down or port closed?)` }));
    sock.on('error', (e: NodeJS.ErrnoException) => finish({ ...out, error: `${e.code ?? 'error'}: ${e.message}` }));
  });
}
