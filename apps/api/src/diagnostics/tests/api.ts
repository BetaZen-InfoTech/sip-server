import type { DiagTestDef } from '../catalog';
import { fail, fixOf, httpGet, pass, warn } from './helpers';

const BASES = { admin: 'http://127.0.0.1:3001', public: 'http://127.0.0.1:3000', nginx: 'https://127.0.0.1' };

export const apiTests: DiagTestDef[] = [
  {
    id: 'api.admin_health',
    category: 'api',
    title: 'Admin API health',
    critical: false,
    explanation: 'The owner API answers on its loopback port.',
    async run(c) {
      const base = (c.opts.httpBase ?? BASES).admin;
      try {
        const r = await httpGet(`${base}/admin/v1/health`, { timeoutMs: 4000 });
        return r.status === 200 ? pass('GET /admin/v1/health returned 200') : fail(`GET /admin/v1/health returned ${r.status}`);
      } catch (e) {
        return fail(`admin API did not answer: ${e instanceof Error ? e.message : 'error'}`, fixOf('Check the betazen-api service.', '#/server'));
      }
    },
  },
  {
    id: 'api.public_health',
    category: 'api',
    title: 'Public API health',
    critical: true,
    explanation: 'The application API answers on its loopback port.',
    async run(c) {
      const base = (c.opts.httpBase ?? BASES).public;
      try {
        const r = await httpGet(`${base}/v1/health`, { timeoutMs: 4000 });
        return r.status === 200 ? pass('GET /v1/health returned 200') : fail(`GET /v1/health returned ${r.status}`);
      } catch (e) {
        return fail(`public API did not answer: ${e instanceof Error ? e.message : 'error'}`, fixOf('Check the betazen-api service.', '#/server'));
      }
    },
  },
  {
    id: 'api.nginx_public',
    category: 'api',
    title: 'Public API through Nginx',
    critical: false,
    explanation: 'Requests the public API through Nginx on port 443 with the API hostname, as an application would.',
    async run(c) {
      const base = (c.opts.httpBase ?? BASES).nginx;
      const host = (await c.apiHost()) ?? undefined;
      try {
        const r = await httpGet(`${base}/v1/health`, { timeoutMs: 5000, insecure: true, ...(host ? { servername: host, hostHeader: host } : {}) });
        return r.status === 200 ? pass(`GET ${host ?? 'IP'}/v1/health through Nginx returned 200`) : warn(`Nginx returned ${r.status} for /v1/health`, fixOf('Check the Nginx site for the API hostname.', '#/domains'));
      } catch (e) {
        return fail(`Nginx did not answer on 443: ${e instanceof Error ? e.message : 'error'}`, fixOf('Check Nginx on the Server page.', '#/server'));
      }
    },
  },
  {
    id: 'api.webhooks',
    category: 'api',
    title: 'Webhook delivery backlog',
    critical: false,
    explanation: 'Dead letters and a growing backlog mean an application cannot receive its events.',
    async run(c) {
      const col = c.store.col<{ state: string; created_at?: Date }>('webhook_dispatches');
      const [dead, pending] = await Promise.all([col.countDocuments({ state: 'dead' } as never), col.countDocuments({ state: { $in: ['pending', 'retrying'] } } as never)]);
      if (dead > 0) return warn(`${dead} webhook deliveries are dead-lettered.`, fixOf('Check the receiving application and replay the dead letters.', '#/applications'));
      return pending > 500 ? warn(`${pending} deliveries are waiting.`, fixOf('Check the receiving application.', '#/applications')) : pass(`no dead letters, ${pending} deliveries waiting`);
    },
  },
];
