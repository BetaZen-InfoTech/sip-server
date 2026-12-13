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
  it('masks the value of command-line options in every form', () => {
    expect(redactText('mongosh --username app --password hunter2 --host db')).toBe(`mongosh --username app --password ${REDACTED} --host db`);
    expect(redactText('tool --token=abc,def next')).toBe(`tool --token=${REDACTED} next`);
    expect(redactText('tool --api-key "two words" -v')).toBe(`tool --api-key ${REDACTED} -v`);
    expect(redactText("tool --db-password 'it is' -v")).toBe(`tool --db-password ${REDACTED} -v`);
    expect(redactText('tool -psk s3cr3t')).toBe(`tool -psk ${REDACTED}`);
    expect(redactText('aws --secret-access-key wJalr/XUtn+FEMI')).toBe(`aws --secret-access-key ${REDACTED}`);
    for (const l of [
      `spawn failed: ["tool","--password","hunter2","--host","db"]`,
      `Command '['tool', '--password', 'hunter2', '--host', 'db']' failed`,
      `{"cmd":"tool --password hunter2 --host db"}`,
      `{\\"args\\":[\\"--password\\",\\"hunter2\\",\\"--host\\",\\"db\\"]}`,
      'tool --password \\"hunter2 x\\" --host db',
    ]) {
      expect(redactText(l)).not.toContain('hunter2');
      expect(redactText(l)).toContain('host');
    }
  });
  it('masks secrets in JSON whose quotes are escaped, at any nesting', () => {
    expect(redactText(String.raw`log: {\"user\":\"app\",\"password\":\"hunter2\",\"port\":5432}`)).toBe(String.raw`log: {\"user\":\"app\",\"password\":${REDACTED},\"port\":5432}`);
    let nested = JSON.stringify({ password: 'hun"ter2, x', port: 1 });
    for (let i = 0; i < 3; i++) {
      expect(redactText(nested)).not.toMatch(/hun|ter2/);
      expect(redactText(nested)).toContain('port');
      nested = JSON.stringify({ msg: nested });
    }
  });
  it('masks a quoted value completely when it holds an escaped quote or was cut off', () => {
    expect(redactText(String.raw`{"password":"ab\"cd","port":1}`)).toBe(`{"password":${REDACTED},"port":1}`);
    expect(redactText('{"password":"hunter2 and mo')).toBe(`{"password":${REDACTED}`);
    expect(redactText(String.raw`{\"password\":\"hunter2 and mo`)).toBe(String.raw`{\"password\":${REDACTED}`);
  });
  it('leaves options that carry no secret and prose about options untouched', () => {
    for (const l of [
      'the --password option is required',
      'error: --token is missing or empty',
      'tool --password --verbose',
      'tool --token-ttl 3600 --password-file /run/x --password-stdin now',
      'tool --bypass cache --no-password root --compass north',
      String.raw`{\"status\":\"ok\",\"port\":5432}`,
      'first-pass results: 12 ok',
      '2026-12-13 - password reset page reloaded',
    ])
      expect(redactText(l)).toBe(l);
  });
  it('never splits a secret over two pieces of a very long line', () => {
    // At every offset around the old 2000-character slice border and the current limit.
    for (const at of [1985, 1990, 1995, 2000, 3985, 3990, 3995, 4000]) {
      const out = redactText(`${'x'.repeat(at - 1)} --password hunter2hunter2`);
      expect(out).not.toMatch(/hunter|ter2/);
    }
    expect(redactText('x'.repeat(5000))).toBe(`${'x'.repeat(4000)}...[truncated]`);
  });
  it('masks an option value that continues on the next line', () => {
    expect(['tool --password \\', '  hunter2 \\', '  --host db'].map(createLineRedactor())).toEqual(['tool --password \\', `  ${REDACTED} \\`, '  --host db']);
    expect(['  "--password",', '  "hunter2",', '  "--host"'].map(createLineRedactor())).toEqual(['  "--password",', `  ${REDACTED},`, '  "--host"']);
    expect(['missing --password', 'Usage: tool'].map(createLineRedactor())).toEqual(['missing --password', 'Usage: tool']);
  });
  it('drops a PEM key that starts or ends in the middle of a line', () => {
    const out = [String.raw`{"key":"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN`, 'abcdef', 'lastbytes-----END PRIVATE KEY-----', 'after'].map(createLineRedactor());
    expect(out).toEqual([`{"key":"-----BEGIN PRIVATE KEY-----${REDACTED}`, REDACTED, `${REDACTED}-----END PRIVATE KEY-----`, 'after']);
  });
  it('has no runaway backtracking in the option and escaped-JSON rules', () => {
    const n = 4000;
    const fill = (s: string) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
    for (const l of [fill('--password '), fill('--token'), fill('--a.b-'), fill('\\'), fill('\\"password\\":\\"'), fill('password\\'), fill('"password":"\\'), fill("--password '\\"), `--password${fill(' ')}`, `password${fill(' ')}`, fill('eyJaaaaaaaa-'), fill('a.'), `-----BEGIN ${fill('PRIVATE KEY ')}`]) {
      const t = Date.now();
      createLineRedactor()(l);
      // Generous on purpose: exponential backtracking takes minutes, a loaded machine does not.
      expect(Date.now() - t).toBeLessThan(2000);
    }
  });
});
