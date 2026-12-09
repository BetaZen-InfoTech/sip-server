import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import type { AgentEvent, OpName } from './ops';

export class AgentUnavailableError extends Error {}

/**
 * API side of the agent socket. Sends one request and reports every event; resolves with the
 * final `done`/`rejected` event. If the connection drops mid-job the result is reported as failed
 * (the agent finishes its step regardless; the job log says the outcome is unknown).
 */
export class AgentClient {
  constructor(private readonly socketPath: string) {}

  run(id: string, op: OpName, params: unknown, onEvent: (e: AgentEvent) => void, payload?: unknown): Promise<Extract<AgentEvent, { type: 'done' | 'rejected' }>> {
    return new Promise((resolve, reject) => {
      const socket = connect(this.socketPath);
      let final: Extract<AgentEvent, { type: 'done' | 'rejected' }> | null = null;
      let connected = false;
      socket.setEncoding('utf8');
      socket.on('connect', () => {
        connected = true;
        // readline re-emits input errors as its own 'error' event; the socket handlers below own them.
        const rl = createInterface({ input: socket });
        rl.on('error', () => undefined);
        rl.on('line', (line) => {
          let e: AgentEvent;
          try {
            e = JSON.parse(line) as AgentEvent;
          } catch {
            return;
          }
          if (e.type === 'done' || e.type === 'rejected') final = e;
          onEvent(e);
        });
        // The payload (generated files) travels only over this socket: it is never stored or logged.
        socket.write(`${JSON.stringify({ v: 1, id, op, params, ...(payload === undefined ? {} : { payload }) })}\n`);
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        if (!connected) reject(new AgentUnavailableError(`privileged agent not reachable (${err.code ?? err.message})`));
      });
      socket.on('close', () => {
        if (!connected) return;
        resolve(final ?? { type: 'done', ok: false, exitCode: null, error: 'connection to the agent was lost; check the job outcome on the server' });
      });
    });
  }
}
