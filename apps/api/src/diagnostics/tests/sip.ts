import type { DiagTestDef } from '../catalog';
import { sipOptionsUdp } from '../sip-options';
import { blocked, fail, fixOf, pass, warn } from './helpers';

export const sipTests: DiagTestDef[] = [
  {
    id: 'sip.ari',
    category: 'sip',
    title: 'Asterisk ARI reachable',
    critical: true,
    explanation: 'The call runtime controls every call through the Asterisk REST Interface on loopback.',
    async run(c) {
      const { ariStatus } = await import('../../system/system-info');
      const r = await ariStatus(c.runtimeEnvFile, 3000);
      return r.reachable ? pass(`Asterisk ${r.version ?? ''} answers on loopback ARI`.replace('  ', ' ')) : fail(`ARI is not reachable: ${r.error ?? 'no answer'}`, fixOf('Start Asterisk from the Server page and check the SIP page.', '#/server', 'runbooks/server-discovery-and-services'));
    },
  },
  {
    id: 'sip.runtime',
    category: 'sip',
    title: 'Call runtime connected',
    critical: false,
    explanation: 'The controller must hold its Stasis connection to Asterisk to answer, route and record calls.',
    async run(c) {
      const s = await c.callRuntime();
      if (!s.configured) return blocked('The call runtime is not configured.', fixOf('Install and apply the SIP configuration.', '#/sip', 'runbooks/sip-first-trunk-and-test-call'));
      return s.connected ? pass('connected to Asterisk') : fail(`not connected${s.lastError ? `: ${s.lastError}` : ''}`, fixOf('Check that Asterisk runs and the ARI settings match.', '#/calls'));
    },
  },
  {
    id: 'sip.options_local',
    category: 'sip',
    title: 'SIP answers OPTIONS',
    critical: true,
    explanation: 'Sends a SIP OPTIONS request to the local SIP port; any SIP reply proves the stack is listening.',
    async run(c) {
      const t = c.opts.sipTarget ?? { host: '127.0.0.1', port: 5060 };
      const r = await sipOptionsUdp(t.host, t.port, 3000);
      return r.ok ? pass(`${r.line} from ${t.host}:${t.port} in ${r.ms} ms`) : fail(`No SIP reply from ${t.host}:${t.port}: ${r.error}`, fixOf('Check that Asterisk runs and that the PJSIP transport is applied.', '#/sip', 'runbooks/sip-first-trunk-and-test-call'));
    },
  },
  {
    id: 'sip.applied_revision',
    category: 'sip',
    title: 'Configuration applied',
    critical: false,
    explanation: 'Saved SIP changes only take effect after they are applied as a revision.',
    async run(c) {
      const applied = await c.store.col<{ status: string }>('config_versions').countDocuments({ kind: 'asterisk', status: 'applied' } as never);
      if (applied === 0) {
        const { trunks, endpoints } = await c.counts();
        return trunks + endpoints === 0 ? blocked('Nothing is configured yet.', fixOf('Add an endpoint or a trunk on the SIP page.', '#/sip', 'runbooks/sip-first-trunk-and-test-call')) : warn('Configuration exists but no revision has been applied.', fixOf('Apply the configuration on the SIP page.', '#/sip'));
      }
      return (await c.sipPending()) ? warn('There are saved changes that are not applied yet.', fixOf('Review and apply the configuration on the SIP page.', '#/sip')) : pass('the latest configuration is applied');
    },
  },
  {
    id: 'sip.endpoints',
    category: 'sip',
    title: 'Registered endpoints',
    critical: false,
    explanation: 'Counts how many configured SIP endpoints are currently registered according to Asterisk.',
    async run(c) {
      const { endpoints } = await c.counts();
      if (endpoints === 0) return blocked('No SIP endpoint exists.', fixOf('Create a SIP account on the SIP page.', '#/sip'));
      const live = await c.sipLive();
      if (!live.reachable) return warn(`Asterisk could not be queried: ${live.error ?? 'unreachable'}`);
      const eps = live.endpoints.filter((e) => !/^trunk-/.test(e.resource));
      const online = eps.filter((e) => /^(not in use|in use|busy|ringing)$/i.test(e.state)).length;
      return online > 0 ? pass(`${online} of ${endpoints} endpoints registered`) : warn(`0 of ${endpoints} endpoints are registered.`, fixOf('Register a softphone with the credentials from the SIP page.', '#/sip'));
    },
  },
  {
    id: 'sip.trunks',
    category: 'sip',
    title: 'Trunks online',
    critical: false,
    explanation: 'A trunk is online when Asterisk reports its qualify check as reachable. Needs the operator to have activated the line.',
    async run(c) {
      const { trunks } = await c.counts();
      if (trunks === 0) return blocked('No SIP trunk is configured (the operator trunk is an external dependency).', fixOf('Add the operator trunk once the operator has provisioned it.', '#/sip', 'runbooks/sip-first-trunk-and-test-call'));
      const live = await c.sipLive();
      if (!live.reachable) return warn(`Asterisk could not be queried: ${live.error ?? 'unreachable'}`);
      const t = live.endpoints.filter((e) => /^trunk-/.test(e.resource));
      const online = t.filter((e) => /^(not in use|in use|busy|ringing)$/i.test(e.state)).length;
      return online > 0 ? pass(`${online} of ${trunks} trunks online`) : warn(`0 of ${trunks} trunks are online.`, fixOf('Check the trunk address, credentials and the operator side.', '#/sip', 'runbooks/sip-first-trunk-and-test-call'));
    },
  },
];
