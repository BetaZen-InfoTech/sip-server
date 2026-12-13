import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import type { CallSessionDoc } from '../../src/telephony/call-model';
import { AriStub } from './ari-stub';
import { liveHarnesses as live, sweepGeneration } from './harness-registry';
import { createTestStore, type TestStore } from './mongo-db';

export const OWNER = 'owner-1';
export const noAgent = process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock';

export async function until<T>(fn: () => Promise<T | false | undefined | null> | T | false | undefined | null, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 15));
  }
}

export interface Harness {
  db: TestStore;
  stub: AriStub;
  ctx: AppContext;
  envFile: string;
  ids: { alice: string; bob: string; carol: string; trunk: string };
  close(): Promise<void>;
  session(sid: string): Promise<CallSessionDoc | null>;
  /** A call enters Stasis and the runtime sets it up; resolves once the callee leg is dialing. */
  startCall(o: { args: string[]; context: string; exten: string; caller?: string; name?: string }): Promise<{ a: string; sid: string; b: string }>;
  /** Callee answers: waits until the session is active. */
  connect(c: { a: string; sid: string; b: string }): Promise<void>;
}

export async function makeHarness(opts: { start?: boolean; callRuntime?: Record<string, unknown>; recordings?: Record<string, unknown>; /** Phase 11: extra createAppContext options (e.g. { meta: { transport } }). */ appOpts?: Record<string, unknown> } = {}): Promise<Harness> {
  const generation = sweepGeneration();
  const cleanups: Array<() => Promise<void>> = [];
  const teardown = async (): Promise<void> => {
    live.delete(teardown);
    for (const c of cleanups.splice(0).reverse()) await c().catch(() => undefined);
  };
  live.add(teardown);
  try {
    return await buildHarness(opts, cleanups, generation, teardown);
  } catch (e) {
    await teardown();
    throw e;
  }
}

async function buildHarness(opts: Parameters<typeof makeHarness>[0] = {}, cleanups: Array<() => Promise<void>>, generation: number, teardown: () => Promise<void>): Promise<Harness> {
  const aborted = (): void => {
    if (generation !== sweepGeneration()) throw new Error('harness build finished after its test file was torn down');
  };
  const db = await createTestStore();
  cleanups.push(() => db.close());
  aborted();
  const stub = await AriStub.start();
  cleanups.push(() => stub.close());
  aborted();
  const dir = mkdtempSync(join(tmpdir(), 'bz-rt-'));
  const envFile = join(dir, 'runtime.env');
  writeFileSync(envFile, stub.envText());
  const ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_RUNTIME_ENV_FILE: envFile, BETAZEN_CDR_FILE: join(dir, 'betazen.csv') }), {
    store: db,
    keyring: parseKeyring(generateKeyringJson()),
    agentSocket: noAgent,
    voice: { promptsDir: join(dir, 'prompts') }, // Phase 10
    callRuntime: { backoffInitialMs: 20, backoffMaxMs: 100, healthIntervalMs: 3_600_000, replacedBackoffMs: 300, orphanMinAgeMs: 0, ...opts.callRuntime },
    recordings: { statfs: async () => ({ bavail: 100_000_000, bsize: 4096, blocks: 200_000_000 }), ...opts.recordings },
    ...opts.appOpts,
  });
  cleanups.push(() => ctx.calls.stop());
  aborted();
  const sip = ctx.sip;
  const trunk = (await sip.createTrunk({ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'], maxChannels: 10 }, OWNER)).trunk;
  const alice = (await sip.createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER)).endpoint;
  const bob = (await sip.createEndpoint({ username: 'bob', extension: '1002', displayName: 'Bob' }, OWNER)).endpoint;
  const carol = (await sip.createEndpoint({ username: 'carol', extension: '1003', displayName: 'Carol' }, OWNER)).endpoint;
  await sip.createDid({ number: '+911140000001', trunkId: trunk.id, routeEndpointId: bob.id }, OWNER);
  await sip.updateEndpoint(alice.id, { outboundTrunkId: trunk.id, outboundDid: '+911140000001', allowedPrefixes: ['+91'] }, OWNER);
  if (opts.start !== false) {
    ctx.calls.start();
    await ctx.calls.waitConnected();
    aborted();
  }
  const h: Harness = {
    db,
    stub,
    ctx,
    envFile,
    ids: { alice: alice.id, bob: bob.id, carol: carol.id, trunk: trunk.id },
    async close() {
      await teardown();
    },
    session: (sid) => db.col<CallSessionDoc>('call_sessions').findOne({ _id: sid }),
    async startCall(o) {
      const a = stub.inbound({ context: o.context, exten: o.exten, args: o.args, caller: o.caller, name: o.name, id: `a-${randomUUID().slice(0, 8)}` });
      const doc = await until(async () => {
        const d = await db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a });
        if (d && (d.state === 'failed' || (d.bridge_id && d.legs.length >= 2 && stub.channels.get(d.legs[1]!.channel_id)?.state === 'Ringing'))) return d;
        return null;
      });
      return { a, sid: doc._id, b: `bz-${doc._id}-b1` };
    },
    async connect(c) {
      stub.answer(c.b);
      await until(async () => (await h.session(c.sid))?.state === 'active');
    },
  };
  void randomUUID;
  return h;
}
