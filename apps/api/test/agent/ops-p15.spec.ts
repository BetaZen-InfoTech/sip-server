import { OP_SCHEMAS_P15, PAYLOAD_SCHEMAS_P15, MANAGED_FILES, MANAGED_FILE_IDS, BASELINE_RESTORABLE_IDS, UNIT_ACTIONS, ALLOWED_UNITS, helperStepsP15 } from '../../src/agent/ops-p15';
import { OP_SCHEMAS } from '../../src/agent/ops';

describe('Phase 15 agent ops', () => {
  it('are registered in the shared op table with valid names', () => {
    for (const name of Object.keys(OP_SCHEMAS_P15)) {
      expect(name).toMatch(/^[a-z]+\.[a-z_]+$/);
      expect(Object.keys(OP_SCHEMAS)).toContain(name);
    }
    expect(Object.keys(OP_SCHEMAS_P15)).toHaveLength(15);
  });

  it('rejects unexpected fields and bad values', () => {
    const s = OP_SCHEMAS_P15 as Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
    expect(s['service.control']!.safeParse({ unit: 'asterisk', action: 'restart' }).success).toBe(true);
    expect(s['service.control']!.safeParse({ unit: 'sshd', action: 'restart' }).success).toBe(false);
    expect(s['service.control']!.safeParse({ unit: 'asterisk', action: 'restart', extra: 1 }).success).toBe(false);
    expect(s['service.control']!.safeParse({ unit: 'asterisk; id', action: 'restart' }).success).toBe(false);
  });

  it('unit/action allowlist covers each allowed unit and never allows stopping the API', () => {
    for (const u of ALLOWED_UNITS) expect(UNIT_ACTIONS[u].length).toBeGreaterThan(0);
    expect(UNIT_ACTIONS['betazen-api']).not.toContain('stop');
  });

  it('managed file table is unique, absolute and flags secret files as non-restorable', () => {
    expect(new Set(MANAGED_FILE_IDS).size).toBe(MANAGED_FILES.length);
    for (const f of MANAGED_FILES) expect(f.path.startsWith('/')).toBe(true);
    for (const id of BASELINE_RESTORABLE_IDS) expect(MANAGED_FILES.find((m) => m.id === id)!.secret).toBeFalsy();
    for (const id of ['asterisk.betazen_pjsip', 'asterisk.ari', 'asterisk.manager', 'coturn.conf']) {
      expect(BASELINE_RESTORABLE_IDS).not.toContain(id);
    }
  });

  it('ssh.key_add takes the key on stdin, never in argv', () => {
    const fp = 'SHA256:' + 'A'.repeat(43);
    const steps = helperStepsP15('ssh.key_add', { user: 'root', fingerprint: fp }, { publicKey: 'ssh-ed25519 AAAA secret-key-material', label: 'x' });
    expect(JSON.stringify(steps.map((x) => x.argv))).not.toContain('secret-key-material');
    expect(steps[0]!.stdin).toContain('secret-key-material');
    expect(() => helperStepsP15('ssh.key_add', { user: 'root', fingerprint: fp }, { publicKey: 'a\nb', label: '' })).toThrow();
    expect(() => helperStepsP15('ssh.key_add', { user: 'root; id', fingerprint: fp }, { publicKey: 'a', label: '' })).toThrow();
  });

  it('refuses root login with PermitRootLogin no (would lock the key user out)', () => {
    const fp = 'SHA256:' + 'A'.repeat(43);
    expect(() => helperStepsP15('ssh.harden_apply', { runId: '11111111-2222-3333-4444-555555555555', user: 'root', fingerprint: fp, verifiedSince: 1_700_000_000, permitRootLogin: 'no', rollbackSeconds: 300 })).toThrow();
  });
});
