import { OP_SCHEMAS, helperSteps } from '../../src/agent/ops';
import { createHash } from 'node:crypto';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const files = { pjsip: '[x]\ntype = endpoint\n', dialplan: '[bz-internal]\n' };
const base = { revision: 3, sha256: { pjsip: sha(files.pjsip), dialplan: sha(files.dialplan) }, firewallCidrs: ['203.0.113.0/24'] };

describe('agent operations of the WhatsApp (Meta) module', () => {
  it('meta.tls maps to one fixed helper call and accepts nothing else', () => {
    expect(helperSteps('meta.tls', { host: 'sip-meta.example.com', email: null })).toEqual([{ argv: ['meta-tls', 'production', '-', 'sip-meta.example.com'] }]);
    expect(helperSteps('meta.tls', { host: 'sip-meta.example.com', email: 'ops@example.com' })[0]!.argv).toEqual(['meta-tls', 'production', 'ops@example.com', 'sip-meta.example.com']);
    expect(() => helperSteps('meta.tls', { host: 'Sip-Meta.example.com', email: null })).toThrow();
    expect(() => helperSteps('meta.tls', { host: 'sip-meta.example.com; id', email: null })).toThrow();
    expect(() => helperSteps('meta.tls', { host: 'sip-meta.example.com', email: null, staging: true })).toThrow();
    expect(OP_SCHEMAS['meta.tls']).toBeDefined();
  });

  it('asterisk.apply adds the Meta firewall step only when metaCidrs is sent', () => {
    const plain = helperSteps('asterisk.apply', base, files).map((s) => s.argv[0]);
    expect(plain).toEqual(['asterisk-validate', 'firewall-sip', 'asterisk-apply']);
    const withMeta = helperSteps('asterisk.apply', { ...base, metaCidrs: ['198.51.100.0/24', '198.51.100.0/24'] }, files);
    expect(withMeta.map((s) => s.argv[0])).toEqual(['asterisk-validate', 'firewall-sip', 'firewall-meta', 'asterisk-apply']);
    expect(withMeta[2]!.argv).toEqual(['firewall-meta', '198.51.100.0/24']);
    expect(helperSteps('asterisk.apply', { ...base, metaCidrs: [] }, files)[2]!.argv).toEqual(['firewall-meta', '-']);
    expect(() => helperSteps('asterisk.apply', { ...base, metaCidrs: ['not-a-cidr'] }, files)).toThrow();
    expect(() => helperSteps('asterisk.apply', { ...base, metaCidrs: Array.from({ length: 65 }, (_, i) => `198.51.${i}.0/24`) }, files)).toThrow();
  });
});
