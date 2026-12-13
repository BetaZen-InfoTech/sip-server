import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:tls';
import type { AddressInfo } from 'node:net';
import { DomainsController } from '../../src/http/domains.controller';
import { runTlsTest } from '../../src/domains/tls-test';
import type { AppContext } from '../../src/app-context';

describe('TLS test', () => {
  it('only tests hostnames this product has configured', async () => {
    const ctx = { now: () => new Date(), domains: { allHosts: async () => [{ role: 'rtc', fqdn: 'rtc.example.com' }] } } as unknown as AppContext;
    const c = new DomainsController(ctx);
    for (const host of ['evil.example.org', '127.0.0.1', 'localhost', 'example.com', 'rtc.example.com.evil.net']) {
      await expect(c.tlsTest({ host })).rejects.toMatchObject({ status: 404, code: 'unknown_host' });
    }
    await expect(c.tlsTest({ host: 'x', extra: 1 })).rejects.toBeDefined();
  });

  it('refuses to dial a hostname that resolves to loopback, link-local or this server itself', async () => {
    for (const address of ['127.0.0.1', '169.254.169.254', '0.0.0.0']) {
      const r = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => address });
      expect(r).toMatchObject({ ok: false, reachable: false, port: 443, address });
      expect(r.error).toMatch(/loopback/);
    }
    expect((await runTlsTest('sip.example.com', 'sip', { resolve: async () => '127.0.0.1' })).port).toBe(5061);
    expect((await runTlsTest('turn.example.com', 'turn', { resolve: async () => '127.0.0.1' })).port).toBe(5349);
  });

  it('reports DNS failure', async () => {
    const r = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => { throw new Error('nx'); } });
    expect(r.error).toMatch(/does not resolve/);
  });
});

function opensslBin(): string | null {
  for (const c of ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe', 'C:/Program Files/Git/mingw64/bin/openssl.exe']) {
    try {
      execFileSync(c, ['version'], { stdio: 'ignore' });
      return c;
    } catch {
      /* next */
    }
  }
  return null;
}

/** Self-signed certificate generated at test time, valid for `days` days (DNS name `san`). */
function makeCert(san: string, days: number): { key: string; cert: string } | null {
  const bin = opensslBin();
  if (!bin) return null;
  const dir = mkdtempSync(join(tmpdir(), 'bz-tlstest-'));
  try {
    execFileSync(bin, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', String(days), '-subj', `/CN=${san}`, '-addext', `subjectAltName=DNS:${san}`, '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('TLS test: real handshake against a local TLS server', () => {
  const good = makeCert('rtc.example.com', 90);
  const other = makeCert('other.example.com', 90);
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  const serve = async (c: { key: string; cert: string }) => {
    const srv = createServer({ key: c.key, cert: c.cert }, (sock) => sock.end());
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    return (srv.address() as AddressInfo).port;
  };

  (good && other ? it : it.skip)('success: trusted chain, matching name, days left, protocol and names are reported', async () => {
    const port = await serve(good!);
    const r = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => '127.0.0.1', testing: { port, allowLoopback: true, ca: good!.cert } });
    expect(r).toMatchObject({ ok: true, reachable: true, nameMatches: true, trusted: true, trustError: null, host: 'rtc.example.com', port, error: null });
    expect(r.names).toEqual(['rtc.example.com']);
    expect(r.daysLeft).toBeGreaterThanOrEqual(88);
    expect(r.daysLeft).toBeLessThanOrEqual(90);
    expect(r.protocol).toMatch(/^TLSv1\.[23]$/);
    expect(r.subject).toContain('rtc.example.com');
    expect(new Date(r.validTo!).getTime()).toBeGreaterThan(Date.now());
  });

  (good && other ? it : it.skip)('a certificate that is not in the trust store is reachable but not ok', async () => {
    const port = await serve(good!);
    const r = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => '127.0.0.1', testing: { port, allowLoopback: true } });
    expect(r).toMatchObject({ ok: false, reachable: true, nameMatches: true, trusted: false });
    expect(r.trustError).toBeTruthy();
  });

  (good && other ? it : it.skip)('a certificate for another name does not match', async () => {
    const port = await serve(other!);
    const r = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => '127.0.0.1', testing: { port, allowLoopback: true, ca: other!.cert } });
    expect(r).toMatchObject({ ok: false, reachable: true, nameMatches: false });
  });

  it('a closed port is reported as an error, and loopback stays refused without the test switch', async () => {
    const r = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => '127.0.0.1', testing: { port: 1, allowLoopback: true }, timeoutMs: 2000 });
    expect(r).toMatchObject({ ok: false, reachable: false });
    expect(r.error).toBeTruthy();
    const refused = await runTlsTest('rtc.example.com', 'rtc', { resolve: async () => '127.0.0.1', testing: { port: 1 } });
    expect(refused.error).toMatch(/loopback/);
  });
});
