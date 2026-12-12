import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { JobDoc, JobService } from '../../jobs/job.service';
import { NetError, type NetActor, type NetStatusApi, type WgStatus } from '../contracts';

const MAX_BYTES = 1_048_576;

/** Reads a root-written JSON file of <opsDir>/network. Untrusted: size-capped, JSON only. */
export async function readNetJson(dir: string, name: string): Promise<unknown | null> {
  const file = join(dir, name);
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/** Waits for a started job and turns a failure into a NetError. */
export async function runJob(jobs: JobService, start: () => Promise<JobDoc>, waitMs: number): Promise<JobDoc> {
  const job = await start();
  let done: JobDoc;
  try {
    done = await jobs.waitFor(job._id, waitMs);
  } catch {
    throw new NetError('busy', 'the privileged job did not finish in time; check the Operations page');
  }
  if (done.status !== 'succeeded') {
    const msg = done.error ?? 'the privileged job failed';
    throw new NetError(/agent|betazen-agent|unavailable/i.test(msg) && /is betazen-agent running/i.test(msg) ? 'agent_unavailable' : 'agent_failed', msg);
  }
  return done;
}

const WgPeer = z.object({
  publicKey: z.string().max(64),
  endpoint: z.string().max(120).nullable(),
  allowedIps: z.array(z.string().max(40)).max(64),
  latestHandshake: z.number().min(0),
  rxBytes: z.number().min(0),
  txBytes: z.number().min(0),
  keepalive: z.number().nullable(),
});
const WgFile = z.object({
  at: z.string().max(40),
  interfaces: z
    .array(z.object({ name: z.string().max(20), up: z.boolean(), publicKey: z.string().max(64).nullable().optional(), listenPort: z.number().nullable().optional(), peers: z.array(WgPeer).max(300) }))
    .max(4),
});

export class NetStatus implements NetStatusApi {
  constructor(
    private readonly jobs: JobService,
    private readonly dir: string,
    private readonly waitMs: number,
  ) {}

  async wireguard(): Promise<WgStatus | null> {
    const raw = await readNetJson(this.dir, 'wg.json');
    const p = WgFile.safeParse(raw);
    if (!p.success) return null;
    return { at: p.data.at, interfaces: p.data.interfaces.map((i) => ({ name: i.name, up: i.up, publicKey: i.publicKey ?? null, listenPort: i.listenPort ?? null, peers: i.peers })) };
  }

  async refreshWireguard(actor: NetActor): Promise<WgStatus | null> {
    await runJob(this.jobs, () => this.jobs.start('vpn.status', {}, actor.id, actor.meta), this.waitMs);
    return this.wireguard();
  }
}

export const newRequestId = () => randomUUID();
