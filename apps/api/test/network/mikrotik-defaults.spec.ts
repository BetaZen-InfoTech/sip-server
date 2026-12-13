import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeInfraHarness, seedActiveOffice, type InfraHarness } from '../support/infra-harness';
import { PASTE_KINDS } from '../../src/network/routeros/routeros.service';

describe('MikroTik generation: default profiles, file names, management warning, paste kinds', () => {
  let h: InfraHarness;
  let routerId: string;
  let switchId: string;
  beforeEach(async () => {
    h = await makeInfraHarness();
    await seedActiveOffice(h);
    routerId = (await h.infra.hardware.createDevice({ kind: 'router', model: 'ccr2004-16g-2s+', label: 'CCR 2004 A', os: 'routeros', rosVersion: '7.14.1' }, h.actor))._id;
    switchId = (await h.infra.hardware.createDevice({ kind: 'switch', model: 'crs326-24g-2s+rm', label: 'SW-NOMGMT', os: 'routeros', rosVersion: '7.14.1' }, h.actor))._id;
  });
  afterEach(() => h.close());

  it('default generation makes every file it can and reports why ccr2004-base was skipped', async () => {
    const r = await h.infra.routeros.generate(routerId, {}, h.actor);
    expect(r.artifacts.map((a) => a.profile.name).sort()).toEqual(['ccr2004-firewall', 'ccr2004-wireguard']);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]).toMatchObject({ profile: 'ccr2004-base', code: 'validation_failed' });
    expect(r.skipped[0]!.reason).toMatch(/no activated handoff/);
  });

  it('an explicitly requested profile still fails with its own error', async () => {
    await expect(h.infra.routeros.generate(routerId, { profiles: ['ccr2004-base'] }, h.actor)).rejects.toMatchObject({ code: 'validation_failed', message: expect.stringMatching(/no activated handoff/) });
    await expect(h.infra.routeros.generate(routerId, { profiles: ['ccr2004-firewall', 'ccr2004-base'] }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('the download name equals the import name written in the file header', async () => {
    const r = await h.infra.routeros.generate(routerId, { profiles: ['ccr2004-wireguard', 'rollback'] }, h.actor);
    for (const a of r.artifacts) {
      const text = (await h.infra.artifacts.preview(a.id)).content;
      expect(a.filename).toMatch(/^(ccr2004-wireguard|rollback)-ccr-2004-a\.rsc$/);
      expect(text).toContain(`/import file-name=${a.filename} verbose=yes`);
    }
    const s = await h.infra.routeros.generate(switchId, { profiles: ['crs326-vlans'] }, h.actor);
    expect(s.artifacts[0]!.filename).toBe('crs326-vlans-sw-nomgmt.rsc');
    expect((await h.infra.artifacts.preview(s.artifacts[0]!.id)).content).toContain('/import file-name=crs326-vlans-sw-nomgmt.rsc verbose=yes');
  });

  it('stage 2 for a switch without a management VLAN carries a warning, with one it does not', async () => {
    const r = await h.infra.routeros.generate(switchId, { profiles: ['crs326-vlans', 'crs326-enable-filtering'] }, h.actor);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ profile: 'crs326-enable-filtering' });
    expect(r.warnings[0]!.message).toMatch(/no management VLAN/);
    await h.infra.hardware.updateDevice(switchId, { mgmt: { vlanId: 10, port: 'ether2', address: '192.168.10.2/24', gateway: null } }, h.actor);
    const r2 = await h.infra.routeros.generate(switchId, { profiles: ['crs326-enable-filtering'] }, h.actor);
    expect(r2.warnings).toEqual([]);
  });

  it('the paste kinds of the admin panel are exactly the kinds the API accepts', () => {
    const src = readFileSync(join(__dirname, '../../../admin-web/src/api-network.ts'), 'utf8');
    const m = /export const PASTE_KINDS = \[([^\]]+)\] as const/.exec(src);
    expect(m).not.toBeNull();
    const web = m![1]!.split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean);
    expect([...web].sort()).toEqual([...PASTE_KINDS].sort());
    // and the panel offers a command for every kind and sends only these kinds
    const panel = readFileSync(join(__dirname, '../../../admin-web/src/pages/network/MikrotikManager.tsx'), 'utf8');
    expect(panel).toContain('Record<PasteKind, string>');
    for (const k of PASTE_KINDS) expect(panel).toMatch(new RegExp(`\\b${k}: '/`));
  });
});
