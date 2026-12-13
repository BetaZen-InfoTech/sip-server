import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { MetaHttpTransport } from '../../src/integrations/meta/graph-client';
import type { MetaConnectionDoc } from '../../src/integrations/meta/model';
import { makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';

/** Obviously fake values: nothing here is a real credential. */
export const TOKEN = 'EAAG-test-token-not-real';
export const APP_SECRET = 'test-app-secret';
export const PNID = '109876543210987';
export const WABA = '209876543210987';
export const META_APP = '309876543210987';
export const BIZ = '+919800012345';
export const WA_USER = '+919811122233';
export const SIP_HOST = 'sip-meta.example.com';
export const API_HOST = 'sip-api.example.com';
export const GENERATED_SIP_PASSWORD = 'MetaGenerated-Passw0rd.abc123';
export const OWNER = { type: 'owner' as const, id: 'owner-1' };

export interface FakeGraph {
  transport: MetaHttpTransport;
  log: { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | null; headers: Record<string, string> }[];
  state: {
    display: string;
    platform: string;
    servers: { hostname: string; port: string; app_id?: string }[];
    sipStatus: 'ENABLED' | 'DISABLED';
    callingStatus: 'ENABLED' | 'DISABLED';
    password: string;
    perms: Map<string, { status: 'no_permission' | 'temporary' | 'permanent'; allowed: boolean; expired?: boolean }>;
    sent: Record<string, unknown>[];
    fail: { status: number; code: number; message: string } | null;
    wabaPhones: string[];
    subscribed: string[];
    canReceiveSip: 'AVAILABLE' | 'LIMITED' | 'BLOCKED';
  };
}

/** An in-memory Graph API: just enough of Meta's responses for the module. Never a network. */
export function fakeGraph(): FakeGraph {
  const g: FakeGraph = {
    log: [],
    state: { display: '+91 98000 12345', platform: 'CLOUD_API', servers: [], sipStatus: 'DISABLED', callingStatus: 'DISABLED', password: GENERATED_SIP_PASSWORD, perms: new Map(), sent: [], fail: null, wabaPhones: [PNID], subscribed: [META_APP], canReceiveSip: 'AVAILABLE' },
    transport: async (req) => {
      const u = new URL(req.url);
      const path = u.pathname.replace(/^\/v\d+\.\d+\//, '');
      const body = req.body ? (JSON.parse(req.body.toString('utf8')) as Record<string, unknown>) : null;
      g.log.push({ method: req.method, path, query: u.searchParams, body, headers: req.headers });
      const s = g.state;
      const ok = (o: unknown) => ({ status: 200, body: Buffer.from(JSON.stringify(o)) });
      if (s.fail) return { status: s.fail.status, body: Buffer.from(JSON.stringify({ error: { message: s.fail.message, code: s.fail.code, fbtrace_id: 'TRACE1' } })) };
      const parts = path.split('/');
      if (parts.length === 1 && parts[0] === PNID && req.method === 'GET') {
        const fields = u.searchParams.get('fields') ?? '';
        if (fields.includes('whatsapp_business_manager_messaging_limit')) return ok({ id: PNID, whatsapp_business_manager_messaging_limit: 'TIER_2K' });
        return ok({ id: PNID, display_phone_number: s.display, verified_name: 'Test Business', quality_rating: 'GREEN', platform_type: s.platform, status: 'CONNECTED', health_status: { entities: [{ entity_type: 'PHONE_NUMBER', id: PNID, can_receive_call_sip: s.canReceiveSip }] } });
      }
      if (parts.length === 1 && parts[0] === WABA) return ok({ id: WABA, name: 'Test WABA' });
      if (parts[0] === WABA && parts[1] === 'phone_numbers') return ok({ data: s.wabaPhones.map((id) => ({ id })) });
      if (parts[0] === WABA && parts[1] === 'subscribed_apps') return ok({ data: s.subscribed.map((id) => ({ whatsapp_business_api_data: { id } })) });
      if (parts[0] === PNID && parts[1] === 'settings') {
        if (req.method === 'GET') {
          const withPw = u.searchParams.get('include_sip_credentials') === 'true';
          return ok({ calling: { status: s.callingStatus, srtp_key_exchange_protocol: 'SDES', call_permission_mode: 'ENABLED', call_icon_visibility: 'DEFAULT', sip: { status: s.sipStatus, servers: s.servers.map((x) => ({ ...x, ...(withPw ? { sip_user_password: s.password } : {}) })) } } });
        }
        const calling = (body?.calling ?? {}) as Record<string, unknown>;
        const sip = calling.sip as { status?: 'ENABLED' | 'DISABLED'; servers?: { hostname: string; port: string }[] } | undefined;
        if (calling.status === 'ENABLED' || calling.status === 'DISABLED') s.callingStatus = calling.status;
        if (sip?.status) s.sipStatus = sip.status;
        if (sip?.servers) s.servers = sip.servers.map((x) => ({ hostname: x.hostname, port: x.port, app_id: META_APP }));
        return ok({ success: true });
      }
      if (parts[0] === PNID && parts[1] === 'call_permissions') {
        const wa = u.searchParams.get('user_wa_id') ?? '';
        const p = s.perms.get(wa) ?? { status: 'no_permission' as const, allowed: false };
        return ok({ messaging_product: 'whatsapp', permission: { status: p.status, ...(p.status === 'temporary' ? { expiration_time: Math.floor(Date.now() / 1000) + (('expired' in p && p.expired) ? -60 : 86_400) } : {}) }, actions: [{ action_name: 'start_call', can_perform_action: p.allowed, limits: [{ time_period: 'PT24H', max_allowed: 10, current_usage: 0 }] }] });
      }
      if (parts[0] === PNID && parts[1] === 'messages' && req.method === 'POST') {
        s.sent.push(body ?? {});
        return ok({ messages: [{ id: 'wamid.TESTMESSAGE' }] });
      }
      return { status: 404, body: Buffer.from(JSON.stringify({ error: { message: 'Unknown path', code: 100 } })) };
    },
  };
  return g;
}

export interface MetaWorld {
  h: V1Harness;
  a: TestApp;
  graph: FakeGraph;
  /** Creates the connection as the owner (the app mapping matches the fixtures). */
  create(over?: Record<string, unknown>): Promise<MetaConnectionDoc>;
  /** Everything the owner must do before a connection can be configured, using the module's real functions. */
  prepareServer(): Promise<void>;
  /** token + secret -> checks -> configure -> apply (revision containing the trunk). Returns the connection after configure. */
  bringUp(c: MetaConnectionDoc): Promise<MetaConnectionDoc>;
  /** Records a config version that contains the trunk, as a successful apply would. */
  markTrunkApplied(c: MetaConnectionDoc): Promise<void>;
  tlsProbeOk: { value: boolean };
  close(): Promise<void>;
}

let revision = 5000;

export async function metaWorld(opts: { direction?: 'inbound' | 'outbound' | 'both' } = {}): Promise<MetaWorld> {
  const graph = fakeGraph();
  const tlsProbeOk = { value: true };
  const h = await makeV1Harness({
    appOpts: {
      meta: {
        transport: (req: Parameters<MetaHttpTransport>[0]) => graph.transport(req),
        tlsProbe: async () => (tlsProbeOk.value ? { ok: true, detail: 'certificate valid' } : { ok: false, detail: 'nothing listens on TCP 5061' }),
        whois: async () => 'route: 203.0.113.0/25\nroute: 203.0.113.128/25\nroute: 198.51.100.0/24\n',
      },
    },
  });
  const a = await h.mkApp('Meta app', {
    kind: 'meta_whatsapp',
    mapping: { wabaId: WABA, phoneNumberId: PNID, businessNumber: BIZ, callingDirection: opts.direction ?? 'both' },
  });
  const w: MetaWorld = {
    h,
    a,
    graph,
    tlsProbeOk,
    async create(over = {}) {
      return h.ctx.meta.connections.create(
        { appId: a.app._id, tenantId: null, label: 'Test WhatsApp', wabaId: WABA, phoneNumberId: PNID, businessNumber: BIZ, metaAppId: META_APP, messagingAccountId: null, callingDirection: opts.direction ?? 'both', ...over },
        OWNER,
      );
    },
    async prepareServer() {
      await h.db.col('domain_hosts').insertOne({ _id: 'sip-meta', role: 'sip-meta', fqdn: SIP_HOST, enabled: true, dns_status: 'ok', cert_ready: true, updated_at: new Date() } as never);
      await h.db.col('server_settings').updateOne({ _id: 'domains.active' as never }, { $set: { value: { adminHost: 'sip-admin.example.com', apiHost: API_HOST, staging: false, activatedAt: new Date().toISOString(), jobId: 'j' }, updated_at: new Date(), updated_by: 'test' } }, { upsert: true });
      appendFileSync(h.envFile, `\nMETA_SIP_TLS_HOST=${SIP_HOST}\n`);
      const p = await h.ctx.meta.ipRanges.fetchProposal('owner-1');
      await h.ctx.meta.ipRanges.confirm({ cidrs: p.cidrs, source: 'radb', proposalSha256: p.sha256 }, 'owner-1');
    },
    async markTrunkApplied(c) {
      await h.db.col('config_versions').insertOne({
        _id: randomUUID(), kind: 'asterisk', revision: ++revision, status: 'applied', sha256: { pjsip: 'x', dialplan: 'y' }, content_sha256: 'z',
        files: { pjsip: `[trunk-${c.trunk_name}]\ntype = endpoint\n`, dialplan: '' }, job_id: null, created_at: new Date(), created_by: 'test', render_started_at: new Date(),
      } as never);
      await h.ctx.meta.connections.onApplied();
    },
    async bringUp(c) {
      await h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
      await h.ctx.meta.connections.runChecks(c._id, OWNER);
      const r = await h.ctx.meta.connections.configureSip(c._id, {}, OWNER);
      await w.markTrunkApplied(r.connection);
      return h.ctx.meta.connections.getDoc(c._id);
    },
    async close() {
      await h.closeAll();
    },
  };
  return w;
}
