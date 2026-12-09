import { redactUrl } from '../../src/apps/webhook.service';
import { assertSafeMongoUri, loadConfig } from '../../src/config';
import { RateLimiter } from '../../src/http/http-support';
import { clientKey, ipBucket } from '../../src/security/login-throttle';

describe('rate-limit keys and limiter', () => {
  it('keys IPv6 clients by /64 and unwraps IPv4-mapped addresses', () => {
    expect(clientKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(clientKey('2001:db8:1:2::1'));
    expect(clientKey('2001:db8:1:2::1')).not.toBe(clientKey('2001:db8:1:3::1'));
    expect(clientKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey(undefined)).toBe('unknown');
    expect(ipBucket('2001:db8:1:2:1::9')).toBe(ipBucket('2001:db8:1:2:2::7'));
  });

  it('refuses new keys once the table is full instead of scanning it on every request', () => {
    let t = 0;
    const rl = new RateLimiter(5, 60_000, () => t);
    for (let i = 0; i < 50_000; i++) expect(rl.check(`k${i}`)).toBe(0);
    expect(rl.check('one-more')).toBeGreaterThan(0);
    expect(rl.check('k1')).toBe(0); // existing clients are unaffected
    t = 61_000;
    expect(rl.check('one-more')).toBe(0); // expired entries are swept
  });
});

describe('redactUrl', () => {
  it('keeps scheme, host and path; hides query strings and userinfo', () => {
    expect(redactUrl('https://hooks.example.com/bz/path?token=abc')).toBe('https://hooks.example.com/bz/path?[REDACTED]');
    expect(redactUrl('https://user:pw@hooks.example.com/x')).toBe('https://hooks.example.com/x?[REDACTED]');
    expect(redactUrl('https://hooks.example.com/x')).toBe('https://hooks.example.com/x');
    expect(redactUrl('nonsense')).toBe('[invalid url]');
  });
});

describe('production configuration checks', () => {
  const prod = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1:27017/x' };
  it('requires loopback listen hosts', () => {
    expect(() => loadConfig({ ...prod, ADMIN_LISTEN_HOST: '0.0.0.0' })).toThrow(/ADMIN_LISTEN_HOST/);
    expect(() => loadConfig({ ...prod, PUBLIC_LISTEN_HOST: '10.0.0.5' })).toThrow(/PUBLIC_LISTEN_HOST/);
    expect(() => loadConfig({ ...prod, ADMIN_LISTEN_HOST: '::1' })).not.toThrow();
    expect(() => loadConfig(prod)).not.toThrow();
  });
  it('checks the admin URI too and refuses disabled certificate verification', () => {
    expect(() => loadConfig({ ...prod, MONGODB_ADMIN_URI: 'mongodb://db.example.com:27017/x' })).toThrow(/TLS/);
    expect(() => assertSafeMongoUri('mongodb://db.example.com/x?tls=true&tlsAllowInvalidCertificates=true')).toThrow(/verification/);
    expect(() => assertSafeMongoUri('mongodb://db.example.com/x?tls=true&tlsInsecure=true')).toThrow(/verification/);
    expect(() => assertSafeMongoUri('mongodb+srv://db.example.com/x?tlsAllowInvalidHostnames=true')).toThrow(/verification/);
    expect(() => assertSafeMongoUri('mongodb://db.example.com/x?tls=true')).not.toThrow();
  });
});
