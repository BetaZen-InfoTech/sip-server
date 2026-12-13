import { createLineRedactor, redactText, REDACTED } from '../../src/jobs/redact';

describe('job output redaction (UI-14)', () => {
  it('masks key=value and key: value secrets but keeps the key', () => {
    expect(redactText('DB_PASSWORD=hunter2 started')).toBe(`DB_PASSWORD=${REDACTED} started`);
    expect(redactText('api_key: abc123def456')).toBe(`api_key: ${REDACTED}`);
    expect(redactText('{"clientSecret": "s3cr3t-value"}')).toContain(REDACTED);
    expect(redactText('{"clientSecret": "s3cr3t-value"}')).not.toContain('s3cr3t');
    expect(redactText('token=eyJabc')).toBe(`token=${REDACTED}`);
  });
  it('masks bearer tokens, URL credentials, age identities and JWTs', () => {
    expect(redactText('curl -H "Authorization: Bearer abcdefghijklmnop1234"')).not.toContain('abcdefghijklmnop1234');
    expect(redactText('fetch https://user:p4ss@example.com/x')).toBe(`fetch https://user:${REDACTED}@example.com/x`);
    expect(redactText('AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ')).toBe(REDACTED);
    expect(redactText('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk')).toBe(`jwt ${REDACTED}`);
  });
  it('masks WireGuard key lines', () => {
    expect(redactText('PrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')).toBe(`PrivateKey = ${REDACTED}`);
  });
  it('leaves ordinary output untouched', () => {
    for (const l of ['--- step 1: tls-issue', 'nginx: configuration file /etc/nginx/nginx.conf test is successful', 'active (running) since Mon', 'Password authentication disabled']) expect(redactText(l)).toBe(l);
  });
  it('drops the body of a PEM private key across lines and resumes afterwards', () => {
    const r = createLineRedactor();
    const out = ['before', '-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'abcdef', '-----END PRIVATE KEY-----', 'after'].map(r);
    expect(out).toEqual(['before', '-----BEGIN PRIVATE KEY-----', REDACTED, REDACTED, '-----END PRIVATE KEY-----', 'after']);
    // A certificate is public and stays readable.
    const c = createLineRedactor();
    expect(c('-----BEGIN CERTIFICATE-----')).toBe('-----BEGIN CERTIFICATE-----');
    expect(c('MIIDdzCCAl+gAwIBAgIE')).toBe('MIIDdzCCAl+gAwIBAgIE');
  });
  it('stays fast on adversarial lines (bounded work per line)', () => {
    for (const l of ['pass.'.repeat(200), 'psk-'.repeat(250), 'a'.repeat(5000), `${'token.'.repeat(300)}x`]) {
      const t = Date.now();
      redactText(l);
      expect(Date.now() - t).toBeLessThan(100);
    }
  });
  it('masks space-separated key names', () => {
    expect(redactText('api key: abc123')).toBe(`api key: ${REDACTED}`);
    expect(redactText('private key = abc123')).toBe(`private key = ${REDACTED}`);
  });
});
