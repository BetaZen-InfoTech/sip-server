import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createAppContext } from './app-context';
import { callRuntimeEnabled, loadConfig } from './config';
import { assertSchemaCurrent, migrate } from './database/migrator';
import { createAdminApp } from './http/admin-app';
import { installJsonConsole, JsonNestLogger } from './logging/json-console';
import { createPublicApp } from './public-api/public-app';
import { startWsAuthServer } from './security/ws-auth-server';

/**
 * Controller API process. Both listeners are loopback only; Nginx terminates TLS and is the only
 * public entry point (ADR-13): the owner admin API on 127.0.0.1:3001 (/admin/v1) and the
 * application API on 127.0.0.1:3000 (/v1).
 */
async function bootstrap() {
  const config = loadConfig();
  // Phase 15: one JSON line per log record, with secrets redacted (ADR-81).
  installJsonConsole({ component: 'betazen-api', nodeId: config.BETAZEN_NODE_ID });
  const log = new Logger('betazen-api');
  const ctx = await createAppContext(config);
  if (config.NODE_ENV === 'production') {
    // The service's database user cannot change the schema; the installer migrates first.
    await assertSchemaCurrent(ctx.store);
  } else {
    await migrate(ctx.store);
  }
  const interrupted = await ctx.jobs.recoverInterrupted();
  if (interrupted) log.warn(`${interrupted} privileged job(s) were interrupted by a restart and marked failed`);

  const admin = await createAdminApp(ctx);
  admin.useLogger(new JsonNestLogger('admin'));
  await admin.listen(config.ADMIN_LISTEN_PORT, config.ADMIN_LISTEN_HOST);
  log.log(`admin API listening on ${config.ADMIN_LISTEN_HOST}:${config.ADMIN_LISTEN_PORT}`);
  const pub = await createPublicApp(ctx);
  pub.useLogger(new JsonNestLogger('public'));
  await pub.listen(config.PUBLIC_LISTEN_PORT, config.PUBLIC_LISTEN_HOST);
  log.log(`application API listening on ${config.PUBLIC_LISTEN_HOST}:${config.PUBLIC_LISTEN_PORT}`);
  // Phase 13: loopback-only ticket check for nginx auth_request on /rtc/ws (0 = off).
  const wsAuth = config.BETAZEN_WS_AUTH_PORT === 0 ? null : await startWsAuthServer(ctx.wsTickets, { host: config.BETAZEN_WS_AUTH_HOST, port: config.BETAZEN_WS_AUTH_PORT, log: (m) => log.warn(m) });
  if (wsAuth) log.log(`WebSocket ticket check listening on ${config.BETAZEN_WS_AUTH_HOST}:${wsAuth.port}`);
  // Phase 8: WebSocket stream on the public listener, webhook delivery worker, usage flush, originate sweeper.
  ctx.events.stream.attach(pub.getHttpServer());
  ctx.events.worker.start();
  ctx.usage.start();
  ctx.apps.startRevocationSweeper(); // D13: scheduled credential revocations (also enforced at authentication time)
  ctx.callRequests.startSweeper();
  ctx.meta.calls.startSweeper(); // WhatsApp business-initiated requests nobody answered
  // Phase 12: usage rating, metrics collector, alert evaluation and the loopback metrics listener (a port conflict is logged, not fatal).
  ctx.billing.start();
  ctx.monitoring.start();
  ctx.ops.start();
  ctx.p15.start(); // Phase 15
  ctx.network.start();

  if (callRuntimeEnabled(config)) {
    ctx.calls.start();
    ctx.voice.start(); // Phase 10
    ctx.ai.start();
    ctx.cdr.start();
    ctx.recordings.startSweeper();
    ctx.spendWatcher.start(); // Phase 13
    void ctx.fraud.warm().catch(() => undefined);
    log.log('call runtime started (Stasis application bz-calls)');
  } else {
    log.log('call runtime is off (BETAZEN_CALL_RUNTIME=off)');
  }

  ctx.orphans.start(); // Phase 13: flags and disables, never deletes
  ctx.bzScheduler.start(); // 0.9.0: Bizenly integration jobs (DID release and quarantine, health, capacity, sync)
  const shutdown = async () => {
    ctx.orphans.stop();
    await ctx.bzScheduler.stop().catch(() => undefined);
    ctx.apps.stopRevocationSweeper();
    ctx.spendWatcher.stop();
    await ctx.fraud.flush().catch(() => undefined);
    await wsAuth?.close().catch(() => undefined);
    // Reverse order of start: stream, worker (waits for in-flight deliveries), usage flush, sweepers.
    await ctx.events.stream.close().catch(() => undefined);
    await ctx.events.worker.stop().catch(() => undefined);
    await ctx.usage.stop().catch(() => undefined);
    ctx.callRequests.stopSweeper();
    await ctx.monitoring.stop().catch(() => undefined);
    await ctx.billing.stop().catch(() => undefined);
    await ctx.p15.stop().catch(() => undefined); // Phase 15
    await ctx.ops.stop().catch(() => undefined);
    await ctx.network.stop().catch(() => undefined);
    ctx.provisioning.stop();
    await ctx.ai.stop().catch(() => undefined); // Phase 10
    ctx.voice.stop();
    await ctx.calls.stop();
    ctx.cdr.stop();
    await ctx.recordings.stopSweeper().catch(() => undefined);
    await Promise.allSettled([admin.close(), pub.close()]);
    await ctx.store.close();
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
