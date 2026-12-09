import { spawn } from 'node:child_process';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { AgentRequest, helperSteps, isOpName, type AgentEvent, type HelperStep } from './ops';

/**
 * The privileged agent (ADR-12): a small process running as `betazen-agent`, reachable only on a
 * Unix socket that the API group can open. It runs ONE job at a time, and only operations from
 * the fixed catalogue in ops.ts, by executing the root helper with fixed argv through sudo.
 * It has no database access and no network listener.
 */
export interface AgentOptions {
  socketPath: string;
  /** argv prefix for the helper, e.g. ['/usr/bin/sudo', '-n', '/usr/lib/betazen-sip/helpers/bz-helper']. */
  helper: string[];
  /** Per-step limit; certbot can take a while on slow ACME responses. */
  stepTimeoutMs?: number;
  log?: (msg: string) => void;
}

const MAX_LINE = 1000;
/** One request line; generated configuration files travel in it (see PAYLOAD_SCHEMAS in ops.ts). */
const MAX_REQUEST = 12 * 1024 * 1024;

export class AgentServer {
  private server: Server | null = null;
  private busy = false;
  private readonly sockets = new Set<Socket>();

  constructor(private readonly opts: AgentOptions) {}

  private log(msg: string) {
    (this.opts.log ?? ((m: string) => console.log(m)))(msg);
  }

  async listen(): Promise<void> {
    const path = this.opts.socketPath;
    // A stale socket from a crashed agent blocks listen(); only remove a non-Windows path we own.
    if (!path.startsWith('\\\\') && existsSync(path)) unlinkSync(path);
    this.server = createServer((socket) => this.handle(socket));
    this.server.maxConnections = 8;
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(path, () => resolve());
    });
    // Owner betazen-agent, group from the setgid directory (betazen-api): API may connect, nobody else.
    if (!path.startsWith('\\\\')) chmodSync(path, 0o660);
    this.log(`agent listening on ${path}`);
  }

  /** Stops accepting connections, then waits up to `graceMs` for the running job before dropping its sockets. */
  async close(graceMs = 60_000): Promise<void> {
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      const timer = setTimeout(() => {
        for (const sock of this.sockets) sock.destroy();
      }, graceMs);
      timer.unref();
      this.server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private handle(socket: Socket) {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.setEncoding('utf8');
    let buf = '';
    let started = false;
    const send = (e: AgentEvent) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(e)}\n`);
    };
    const reject = (error: string) => {
      send({ type: 'rejected', error });
      socket.end();
    };
    socket.setTimeout(10_000, () => {
      if (!started) socket.destroy();
    });
    socket.on('error', () => undefined);
    let overflowed = false;
    socket.on('data', (chunk: string) => {
      if (started || overflowed) return;
      buf += chunk;
      if (Buffer.byteLength(buf, 'utf8') > MAX_REQUEST) {
        overflowed = true;
        buf = '';
        send({ type: 'rejected', error: 'request too large' });
        socket.destroy();
        return;
      }
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      started = true;
      socket.setTimeout(0);
      let req: AgentRequest;
      try {
        req = AgentRequest.parse(JSON.parse(buf.slice(0, nl)));
      } catch {
        return reject('malformed request');
      }
      if (!isOpName(req.op)) return reject(`unknown operation ${req.op}`);
      let steps: HelperStep[];
      try {
        steps = helperSteps(req.op, req.params, req.payload);
      } catch {
        return reject('invalid parameters');
      }
      if (this.busy) return reject('busy: another privileged job is running');
      this.busy = true;
      this.log(`job ${req.id} ${req.op} started (${steps.length} step(s))`);
      send({ type: 'accepted', steps: steps.length });
      this.run(steps, send)
        .then((r) => {
          this.log(`job ${req.id} ${req.op} ${r.ok ? 'succeeded' : 'failed'} (exit ${r.exitCode})`);
          send({ type: 'done', ...r });
        })
        .catch((err: unknown) => {
          this.log(`job ${req.id} ${req.op} crashed: ${err instanceof Error ? err.message : String(err)}`);
          send({ type: 'done', ok: false, exitCode: null, error: 'internal error in the agent' });
        })
        .finally(() => {
          this.busy = false;
          socket.end();
        });
    });
  }

  private async run(steps: HelperStep[], send: (e: AgentEvent) => void): Promise<{ ok: boolean; exitCode: number | null; error?: string }> {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      send({ type: 'step', index: i, name: step.argv[0]! });
      const r = await this.exec(step, send);
      if (r.exitCode !== 0) return { ok: false, exitCode: r.exitCode, error: r.error ?? `step ${step.argv[0]} failed` };
    }
    return { ok: true, exitCode: 0 };
  }

  private exec(step: HelperStep, send: (e: AgentEvent) => void): Promise<{ exitCode: number | null; error?: string }> {
    const [cmd, ...prefix] = this.opts.helper;
    return new Promise((resolve) => {
      const child = spawn(cmd!, [...prefix, ...step.argv], {
        stdio: [step.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8' },
        shell: false,
      });
      if (step.stdin !== undefined) {
        child.stdin!.on('error', () => undefined); // the helper may exit early (validation failure)
        child.stdin!.end(step.stdin, 'utf8');
      }
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      }, this.opts.stepTimeoutMs ?? 15 * 60_000);
      for (const [stream, name] of [
        [child.stdout, 'stdout'],
        [child.stderr, 'stderr'],
      ] as const) {
        const rl = createInterface({ input: stream! }); // stdout/stderr are always piped
        rl.on('error', () => undefined);
        rl.on('line', (line) => send({ type: 'output', stream: name, line: line.slice(0, MAX_LINE) }));
      }
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ exitCode: null, error: `could not run helper: ${err.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(timedOut ? { exitCode: null, error: 'step timed out' } : { exitCode: code });
      });
    });
  }
}
