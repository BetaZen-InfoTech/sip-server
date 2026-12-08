import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createAppContext, defaultMigrationsDir } from './app-context';
import { loadConfig } from './config';
import { migrate } from './database/migrator';
import { createAdminApp } from './http/admin-app';

/**
 * Owner admin API process. Listens on loopback only (127.0.0.1:3001); Nginx terminates TLS and
 * is the only public entry point (ADR-13).
 */
async function bootstrap() {
  const config = loadConfig();
  const ctx = await createAppContext(config);
  // Applies pending migrations idempotently (advisory-locked; refuses unknown/edited ones).
  await migrate(ctx.db, config.BETAZEN_MIGRATIONS_DIR ?? defaultMigrationsDir());
  const app = await createAdminApp(ctx);
  await app.listen(config.ADMIN_LISTEN_PORT, config.ADMIN_LISTEN_HOST);
  new Logger('betazen-api').log(`admin API listening on ${config.ADMIN_LISTEN_HOST}:${config.ADMIN_LISTEN_PORT}`);
  const shutdown = async () => {
    await app.close();
    await ctx.db.close();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  // Configuration and startup errors: message only (never dump env or secrets).
  console.error(`betazen-api failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
