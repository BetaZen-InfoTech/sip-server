import { ROUTES } from '../../src/public-api/contract';
import { SCOPE_NAMES } from '../../src/apps/catalog';
import { buildOpenApi } from '../../src/public-api/openapi';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

const FORBIDDEN = /(network|vpn|firewall|hardware|mikrotik|artifacts|wireguard|routeros)/i;

describe('applications never see network, VPN, hardware or download data (blueprint section 34)', () => {
  it('no /v1 route, scope or OpenAPI path mentions them', () => {
    expect(ROUTES.filter((r) => FORBIDDEN.test(r.path) || FORBIDDEN.test(r.operationId))).toEqual([]);
    expect((SCOPE_NAMES as readonly string[]).filter((s) => FORBIDDEN.test(s))).toEqual([]);
    const doc = buildOpenApi() as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths).filter((p) => FORBIDDEN.test(p))).toEqual([]);
  });

  describe('live', () => {
    let h: V1Harness;
    beforeAll(async () => (h = await makeV1Harness()));
    afterAll(async () => h.closeAll());
    it('the network, VPN and artifact paths do not exist under /v1, even with every scope', async () => {
      const app = await h.mkApp('net-probe');
      for (const p of ['/v1/network/overview', '/v1/vpn', '/v1/firewall', '/v1/hardware/devices', '/v1/mikrotik/devices', '/v1/artifacts', '/v1/network/allocations']) {
        expect((await app.get(p)).status).toBe(404);
      }
      await h.v1().get('/v1/network/overview').expect((r) => expect([401, 404]).toContain(r.status));
    });
  });
});
