import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { fill, listRoutes } from '../support/route-registry';
import { ADMIN_PREFIX, FAKE_UUID, makeSecurityHarness, type SecurityHarness } from '../support/security-harness';

/**
 * TST-04: a scripted scenario creates every kind of one-time secret, then scans everything the system stores or
 * returns afterwards (every collection, every later GET response, console and stderr output) for the raw value
 * and its base64 / URL-encoded forms. A hit fails with the location.
 */

const AI_KEY = 'sk-test-not-a-key-0123456789abcdefghijklmnop';
const BACKUP_PASSPHRASE = 'Leak-Test-Passphrase-2026!xyz';

interface Needle {
  label: string;
  forms: string[];
}

function formsOf(value: string): string[] {
  const set = new Set<string>([value, Buffer.from(value, 'utf8').toString('base64'), Buffer.from(value, 'utf8').toString('base64url'), encodeURIComponent(value), Buffer.from(value, 'utf8').toString('hex')]);
  return [...set].filter((f) => f.length >= 8);
}

/** Walks any value (documents, JSON) and returns the paths whose string content contains a needle. */
function scan(value: unknown, needles: Needle[], path: string, hits: string[], depth = 0): void {
  if (depth > 25 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    for (const n of needles) if (n.forms.some((f) => value.includes(f))) hits.push(`${path} contains ${n.label}`);
    return;
  }
  if (Buffer.isBuffer(value)) {
    scan(value.toString('utf8'), needles, `${path}(buffer)`, hits, depth + 1);
    return;
  }
  if (value instanceof Date || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((v, i) => scan(v, needles, `${path}[${i}]`, hits, depth + 1));
    return;
  }
  const bin = value as { _bsontype?: string; buffer?: Uint8Array };
  if (bin._bsontype === 'Binary' && bin.buffer) {
    scan(Buffer.from(bin.buffer).toString('utf8'), needles, `${path}(binary)`, hits, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    scan(k, needles, `${path}.<key>`, hits, depth + 1);
    scan(v, needles, `${path}.${k}`, hits, depth + 1);
  }
}

describe('no secret value outlives its one-time response', () => {
  let h: SecurityHarness;
  const logs: string[] = [];
  const restore: (() => void)[] = [];
  const needles: Needle[] = [];

  beforeAll(async () => {
    // Capture everything printed while the scenario runs.
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const orig = console[m];
      console[m] = (...a: unknown[]) => void logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
      restore.push(() => (console[m] = orig));
    }
    for (const stream of [process.stdout, process.stderr]) {
      const orig = stream.write.bind(stream);
      (stream as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => {
        logs.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        return (orig as (...a: unknown[]) => boolean)(chunk, ...rest);
      };
      restore.push(() => ((stream as { write: unknown }).write = orig));
    }

    h = await makeSecurityHarness({ appRateOverride: 1_000_000 });
    const add = (label: string, v: string | undefined | null) => {
      if (v) needles.push({ label, forms: formsOf(v) });
    };
    for (const [label, v] of Object.entries(h.secrets)) add(label, v);

    // ---- more secrets, created through the real services and routes
    // voice account: rotation hands out a new SIP password once; the original one must be gone from the views
    const rotated = await h.A.app.post(`/v1/voice-accounts/${h.A.voiceAccountId}/rotate`, {}, 'rotate-leak-0001').expect(200);
    add('sip.password.rotated', rotated.body.sip?.password);
    // an idempotent create: the stored replay record must not keep the password
    const created = await h.A.app.post('/v1/voice-accounts', { tenantId: h.A.tenantId, displayName: 'Idem secret' }, 'create-leak-0001').expect(201);
    add('sip.password.idempotent', created.body.sip.password);
    // webhook secret rotation
    const rot = await h.ctx.webhooks.rotateSecret(h.A.app.app._id, h.A.webhookId, { overlapHours: 1 }, 'owner-1');
    add('webhook.signingSecret.rotated', rot.signingSecret);
    // a new client credential and a token
    const cred = await h.ctx.apps.createCredential(h.B.app.app._id, 'second', 'owner-1');
    add('app.clientSecret.second', cred.clientSecret);
    const tok = await h.ctx.apps.issueToken(cred.clientId, cred.clientSecret, null);
    add('app.token.second', tok.accessToken);
    // TURN credentials and the WebRTC session (the voice account must be applied to Asterisk, as in production)
    await h.v1.markApplied();
    const session = await h.A.app.post('/v1/webrtc/session', { voiceAccountId: h.A.voiceAccountId });
    if (session.status === 200) {
      for (const s of session.body.iceServers ?? []) {
        add('turn.credential', s.credential);
        add('turn.username', s.username);
      }
      add('webrtc.wsTicket', session.body.wsTicket?.ticket);
    }
    // WebSocket tickets (Phase 13) when the service exists
    const wsSvc = (h.ctx as unknown as { wsTickets?: { issue(s: unknown, o: unknown): Promise<{ ticket: string }> } }).wsTickets;
    if (wsSvc) {
      const t = await wsSvc.issue({ kind: 'voice_account', appId: h.A.app.app._id, voiceAccountId: h.A.voiceAccountId }, { boundIp: null });
      add('ws.ticket', t.ticket);
    }
    // AI provider key
    const prov = (await h.ctx.ai.providers.create({ name: 'Leak test provider', kind: 'openai', models: { tts: 'gpt-4o-mini-tts' } }, 'owner-1')) as { id: string };
    await h.ctx.ai.providers.setKey(prov.id, { apiKey: AI_KEY }, 'owner-1');
    add('ai.apiKey', AI_KEY);
    // push credentials (FCM service account, APNs .p8)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    await h.ctx.push.setFcm(h.A.app.app._id, { serviceAccountJson: JSON.stringify({ type: 'service_account', project_id: 'leak-test-proj', client_email: 'svc@leak-test-proj.iam.gserviceaccount.com', private_key: rsa }) }, 'owner-1');
    await h.ctx.push.setApns(h.A.app.app._id, { keyId: 'ABCDE12345', teamId: 'FGHIJ67890', bundleId: 'com.example.leak', privateKeyPem: ec, environment: 'sandbox' }, 'owner-1');
    for (const pem of [rsa, ec]) add('push.privateKey', pem.split('\n').filter((l) => l && !l.startsWith('-----')).join('').slice(0, 120));
    // the owner's backup passphrase
    await h.ctx.ops.backups.setOwnerPassphrase(BACKUP_PASSPHRASE, 'owner-1', { ip: '127.0.0.1', requestId: 'leak' });
    add('backup.passphrase', BACKUP_PASSPHRASE);
    // a SIP trunk credential: registration trunks keep a password in the vault
    await h.ctx.sip
      .createTrunk({ name: 'leak-trunk', operator: 'jio', authMode: 'registration', host: '203.0.113.20', username: 'leakuser', password: 'Trunk-Password-Leak-1234', maxChannels: 2 } as never, 'owner-1')
      .then(() => add('trunk.password', 'Trunk-Password-Leak-1234'))
      .catch(() => undefined);
    // a failed owner login with a (wrong) password the attacker typed: it must not reach the audit log either
    const typed = 'typed-wrong-password-LEAK-77';
    await h.a().post(`${ADMIN_PREFIX}/auth/login`).send({ email: 'owner@example.com', password: typed }).expect(401);
    add('typed.wrongPassword', typed);
    // exercise a few reads so views exist
    await h.owner.auth(h.a().get(`${ADMIN_PREFIX}/applications`));
  }, 180_000);

  afterAll(async () => {
    while (restore.length) restore.pop()!();
    await h?.close();
  });

  it('collected a meaningful set of secrets (the scan cannot pass vacuously)', () => {
    const labels = needles.map((n) => n.label);
    for (const must of ['owner.password', 'owner.totpSecret', 'a.app.clientSecret', 'a.app.token', 'a.sip.password', 'a.webhook.signingSecret', 'ai.apiKey', 'backup.passphrase', 'sip.password.rotated', 'webhook.signingSecret.rotated', 'push.privateKey']) {
      expect(labels).toContain(must);
    }
    expect(needles.length).toBeGreaterThan(30);
  });

  it('is in no stored document: audit log, jobs, idempotency, call events, outbox, deliveries, AI collections, settings, config versions', async () => {
    const hits: string[] = [];
    const cols = (await h.v1.db.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.'));
    expect(cols).toEqual(expect.arrayContaining(['audit_logs', 'idempotency_keys', 'call_sessions', 'secrets', 'webhook_endpoints']));
    for (const name of cols) {
      const docs = await h.v1.db.db.collection(name).find({}).toArray();
      for (const d of docs) scan(d, needles, `${name}/${String((d as { _id: unknown })._id).slice(0, 36)}`, hits);
    }
    // The only legitimate home of a secret is the encrypted vault (AES-GCM): the scan above includes it and found no plaintext.
    expect(hits).toEqual([]);
  }, 120_000);

  it('is in no later GET response of the admin API or /v1', async () => {
    const hits: string[] = [];
    const get = async (r: request.Test, label: string) => {
      const res = await r;
      scan(res.body, needles, label, hits);
      scan(JSON.stringify(res.headers), needles, `${label} headers`, hits);
    };
    const routes = listRoutes(h.admin, ADMIN_PREFIX).filter((r) => r.method === 'GET' && r.ownerGuarded && !/stream|download|export|audio|recording\/.*\/file/i.test(r.path));
    for (const r of routes) {
      const path = fill(r.path, FAKE_UUID);
      await get(h.owner.auth(h.a().get(path)), `admin ${path}`);
    }
    // the real ids of A's objects, for the detail views
    for (const p of [`/applications/${h.A.app.app._id}`, `/applications/${h.A.app.app._id}/webhooks`, `/applications/${h.A.app.app._id}/push`, '/ai/providers', `/rtc/settings`, '/backups/owner-key']) {
      await get(h.owner.auth(h.a().get(`${ADMIN_PREFIX}${p}`)), `admin ${p}`);
    }
    for (const app of [h.A.app, h.B.app]) {
      for (const p of ['me', 'tenants', 'voice-accounts', `voice-accounts/${h.A.voiceAccountId}`, 'dids', 'calls', 'usage', 'webhooks', 'devices', 'ivr/flows', 'ai/agents', 'billing/summary', 'compliance/opt-outs/%2B919800000001']) {
        await get(app.get(`/v1/${p}`), `v1 ${p}`);
      }
    }
    expect(hits).toEqual([]);
  }, 180_000);

  it('is in no console or stderr output produced while the scenario ran', () => {
    const hits: string[] = [];
    scan(logs, needles, 'log', hits);
    expect(hits).toEqual([]);
  });

  it('the one-time responses themselves did carry the secrets (the scenario is real)', async () => {
    expect(h.secrets['a.sip.password']).toMatch(/\S{12,}/);
    const row = await h.v1.db.col('secrets').findOne({});
    expect(row).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(h.secrets['a.webhook.signingSecret']!);
  });
});

// Documented here because the scan covers it: Phase 13 ticket storage is hash-only.
export const WS_TICKET_SERVICE_PRESENT = existsSync(join(__dirname, '..', '..', 'src', 'security', 'ws-ticket.service.ts'));
