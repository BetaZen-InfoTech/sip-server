/**
 * Jest only. The MongoDB 7.x driver inspects the environment during the connection handshake and,
 * when it detects an AI coding agent (CLAUDECODE, CURSOR_AGENT, CODEX_SANDBOX, AI_AGENT, ...),
 * adds an `env.agent` sub-document to the `hello` client metadata. The mongod 8.0 binary that
 * mongodb-memory-server starts rejects that handshake ("Missing required sub-document 'driver' in
 * the client metadata document"), so every test that opens a connection fails — but only when the
 * suite is run from inside such a tool. CI and production never set these variables, so they are
 * unaffected and this file is a no-op there (the driver, server, and product behaviour are unchanged).
 *
 * Removing the markers in the test process restores the handshake. No product code reads these
 * variables (verified by grep), so deleting them here changes nothing the application depends on.
 *
 * Loaded both from jest `setupFiles` (runs in every worker before any connection) and by requiring
 * it at the top of the global setup (the replica-set bootstrap connects from the main process).
 */
const AGENT_ENV_KEYS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CURSOR_AGENT',
  'CODEX_SANDBOX',
  'CLINE_ACTIVE',
  'GEMINI_CLI',
  'AUGMENT_AGENT',
  'OPENCODE',
  'OPENCODE_CLIENT',
  'TRAE_AI_SHELL_ID',
  'GOOSE_TERMINAL',
  'GOOSE_AGENT',
  'AI_AGENT',
];

for (const key of AGENT_ENV_KEYS) delete process.env[key];

module.exports = {};
