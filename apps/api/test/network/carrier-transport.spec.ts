import { renderAsterisk, type RenderInput } from '../../src/telephony/asterisk-render';
import { buildCarrierTransports, trunksFor } from '../../src/network/hardware/carrier-transport';
import { CarrierFieldsSchema, type HandoffDoc } from '../../src/network/hardware/handoff-model';

const base = (): RenderInput => ({
  revision: 3,
  endpoints: [],
  trunks: [
    {
      name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.5', port: 5060, transport: 'udp', matchCidrs: ['203.0.113.0/28'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'e164', maxChannels: 5, username: null, password: null, fromDomain: null, dids: [],
    },
    {
      name: 'airtel-main', operator: 'airtel', authMode: 'register', host: '192.0.2.9', port: 5060, transport: 'udp', matchCidrs: [], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'e164', maxChannels: 5, username: 'u', password: 'p', fromDomain: null, dids: [],
    },
  ],
});

const handoff = (over: Partial<HandoffDoc> = {}): HandoffDoc => ({
  _id: 'h1', operator: 'jio', label: 'JIO-1', handoff_type: 'ethernet_untagged', local_vlan: 101,
  carrier: CarrierFieldsSchema.parse({ customerIp: '198.51.100.2', prefix: 30, gateway: '198.51.100.1', signallingCidrs: ['203.0.113.0/24'], mediaCidrs: ['203.0.113.64/26'] }),
  carrier_reference: null, switch: null, router: null, transport_port: 5071, activated: true, activated_at: new Date(), verified_at: null, last_diagnostic: null, created_at: new Date(), updated_at: new Date(), ...over,
});

describe('carrier transports in the Asterisk configuration', () => {
  it('without transports the output is byte-identical to the previous release', () => {
    const a = renderAsterisk(base());
    const b = renderAsterisk({ ...base(), carrierTransports: [] });
    expect(b.pjsip).toBe(a.pjsip);
    expect(b.dialplan).toBe(a.dialplan);
    expect(b.sha256).toEqual(a.sha256);
    expect(a.pjsip).not.toContain('transport-carrier');
  });

  it('renders one transport per active handoff bound to the tunnel address, and switches the listed trunk to it', () => {
    const r = renderAsterisk({
      ...base(),
      carrierTransports: [{ name: 'transport-carrier-jio', bind: '10.240.20.1:5071', externalAddress: '198.51.100.2', localNets: ['10.240.20.0/30'], trunkIds: ['jio-main'] }],
    });
    expect(r.pjsip).toMatch(/\[transport-carrier-jio\]\ntype = transport\nprotocol = udp\nbind = 10\.240\.20\.1:5071\nexternal_media_address = 198\.51\.100\.2\nexternal_signaling_address = 198\.51\.100\.2\nlocal_net = 10\.240\.20\.0\/30\nallow_reload = yes/);
    expect(r.pjsip).toMatch(/\[trunk-jio-main\]\ntype = endpoint\ncontext = bz-in-jio-main\ntransport = transport-carrier-jio/);
    expect(r.pjsip).toMatch(/\[trunk-airtel-main\]\ntype = endpoint\ncontext = bz-in-airtel-main\ntransport = transport-udp/);
    expect(r.pjsip).toMatch(/type = registration\ntransport = transport-udp/);
    expect(r.pjsip).not.toMatch(/bind = 0\.0\.0\.0:5071/);
  });

  it('a registration trunk on the carrier transport registers through it', () => {
    const r = renderAsterisk({ ...base(), carrierTransports: [{ name: 'transport-carrier-airtel', bind: '10.240.20.1:5072', externalAddress: '198.51.100.6', localNets: ['10.240.20.0/30'], trunkIds: ['airtel-main'] }] });
    expect(r.pjsip).toMatch(/type = registration\ntransport = transport-carrier-airtel/);
  });

  it('picks only trunks whose match networks all lie inside the signalling networks', () => {
    const trunks = [
      { name: 'a', match_cidrs: ['203.0.113.0/28'], enabled: true },
      { name: 'b', match_cidrs: ['203.0.113.0/28', '192.0.2.0/24'], enabled: true },
      { name: 'c', match_cidrs: [], enabled: true },
      { name: 'd', match_cidrs: ['203.0.113.8/32'], enabled: false },
      { name: 'e', match_cidrs: ['203.0.113.9'], enabled: true },
    ];
    expect(trunksFor(handoff(), trunks)).toEqual(['a', 'e']);
  });

  it('builds transports only for activated handoffs and names duplicates apart', () => {
    const hs = [handoff(), handoff({ _id: 'h2', label: 'JIO-2', transport_port: 5072 }), handoff({ _id: 'h3', operator: 'airtel', transport_port: 5073, activated: false })];
    const t = buildCarrierTransports({ handoffs: hs, vpsTunnelIp: '10.240.20.1', localNets: ['10.240.20.0/30'], trunks: [] });
    expect(t.map((x) => x.name)).toEqual(['transport-carrier-jio-5071', 'transport-carrier-jio-5072']);
    expect(t.map((x) => x.bind)).toEqual(['10.240.20.1:5071', '10.240.20.1:5072']);
    for (const x of t) expect(x.name).toMatch(/^transport-carrier-[a-z0-9-]{1,30}$/);
  });
});
