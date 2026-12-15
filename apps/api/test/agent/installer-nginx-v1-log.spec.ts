import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Recording access URLs (/v1/recordings/:id/audio?t=<bearer token>) must never reach the nginx access log. */
const installer = readFileSync(join(__dirname, '..', '..', '..', '..', 'install.sh'), 'utf8').replace(/\r\n/g, '\n');

describe('installer nginx: /v1/ access log omits the query string', () => {
  it('the generic /v1/ location logs with betazen_noargs', () => {
    const start = installer.indexOf('location /v1/ {');
    expect(start).toBeGreaterThan(0);
    const block = installer.slice(start, installer.indexOf('\n}\n', start));
    expect(block).toContain('access_log /var/log/nginx/access.log betazen_noargs;');
    expect(installer).toMatch(/log_format betazen_noargs '[^']*"\$request_method \$uri \$server_protocol"/);
  });
});
