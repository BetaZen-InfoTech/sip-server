import { installJsonConsole } from '../logging/json-console';
import { AgentServer } from './agent-server';

/**
 * Entry point of betazen-agent.service (User=betazen-agent). The socket path and helper are fixed
 * here, not read from the environment: the agent can only ever run the installed root helper.
 */
const SOCKET = '/run/betazen-sip/agent.sock';
const HELPER = ['/usr/bin/sudo', '-n', '/usr/lib/betazen-sip/helpers/bz-helper'];

async function main() {
  // Phase 15: JSON log lines with redaction, like the API (ADR-81).
  installJsonConsole({ component: 'betazen-agent', nodeId: /^[a-z0-9][a-z0-9-]{0,39}$/.test(process.env.BETAZEN_NODE_ID ?? '') ? process.env.BETAZEN_NODE_ID! : 'primary-node' });
  if (process.getuid?.() === 0) {
    console.error('betazen-agent must not run as root');
    process.exit(78);
  }
  const agent = new AgentServer({ socketPath: SOCKET, helper: HELPER });
  await agent.listen();
  const stop = () => {
    agent.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

process.on('unhandledRejection', (err) => {
  console.error(`unhandled rejection: ${err instanceof Error ? err.message : String(err)}`);
});

main().catch((err: unknown) => {
  console.error(`agent failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
