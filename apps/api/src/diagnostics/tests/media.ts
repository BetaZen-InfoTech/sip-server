import type { DiagTestDef } from '../catalog';
import { fail, fixOf, pass, skipped, warn } from './helpers';

export const mediaTests: DiagTestDef[] = [
  {
    id: 'media.rtp_firewall',
    category: 'media',
    title: 'RTP firewall rule',
    critical: false,
    explanation: 'When trunks exist the firewall must admit the operator addresses to the SIP and RTP ports.',
    async run(c) {
      const { trunks } = await c.counts();
      if (trunks === 0) return skipped('no trunks configured, so no operator rules are needed');
      const fw = await c.firewall();
      if (!fw) return warn('No firewall inspection exists yet.', fixOf('Run "Inspect firewall" on the Recovery page.', '#/recovery'));
      if (fw.active === false) return fail('The firewall is not active.', fixOf('Enable ufw (the installer does this) and inspect again.', '#/recovery'));
      return (fw.sipRules ?? 0) > 0 ? pass(`${fw.sipRules} SIP/RTP rules present`) : fail('No SIP/RTP allow rule exists although trunks are configured.', fixOf('Apply the SIP configuration so the operator rules are written.', '#/sip'));
    },
  },
  {
    id: 'media.webrtc',
    category: 'media',
    title: 'WebRTC path',
    critical: false,
    explanation: 'Runs the STUN, TURN allocation, Asterisk WebSocket and Nginx WSS probes of the WebRTC page.',
    async run(c) {
      const r0 = await c.rtc();
      if (!r0.installed || !r0.enabled) return skipped('WebRTC is not enabled');
      await c.rtcProbe();
      const r = await c.rtc();
      const rows = Object.entries(r.probes);
      const bad = rows.filter(([, p]) => p.ok === false);
      const unknown = rows.filter(([, p]) => p.ok === null);
      if (bad.length) return fail(bad.map(([k, p]) => `${k}: ${p.detail}`).join('; ').slice(0, 300), fixOf('Open the WebRTC page for the failing probe.', '#/webrtc'));
      return unknown.length ? warn(`${unknown.map(([k]) => k).join(', ')} could not be checked`) : pass('STUN, TURN, Asterisk WebSocket and Nginx WSS all answered');
    },
  },
  {
    id: 'media.turn_service',
    category: 'media',
    title: 'TURN service',
    critical: false,
    explanation: 'coturn must run when WebRTC is enabled.',
    async run(c) {
      const r = await c.rtc();
      if (!r.installed || !r.enabled) return skipped('TURN is not enabled');
      const s = (await c.serviceStates(['coturn'])).coturn;
      return s === 'active' ? pass('coturn is active') : fail(`coturn is ${s ?? 'unknown'}`, fixOf('Start coturn from the Server page.', '#/server'));
    },
  },
];
