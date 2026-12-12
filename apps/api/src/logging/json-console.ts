import { format } from 'node:util';
import type { LoggerService } from '@nestjs/common';
import { redactFields, redactText } from './redact';

/**
 * One JSON line per log record (FND-04, ADR-81): {"ts","level","component","nodeId","msg","fields"?}.
 * The process console is patched, so existing console.log/console.error calls become structured
 * without touching their call sites; Nest's logger gets the same format through JsonNestLogger.
 * journald (size and time capped by the installer) and logrotate handle rotation.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface JsonConsoleOptions {
  component: string;
  nodeId: string;
  level?: LogLevel;
  stream?: { out: NodeJS.WritableStream; err: NodeJS.WritableStream };
}

interface Sink {
  component: string;
  nodeId: string;
  min: number;
  out: NodeJS.WritableStream;
  err: NodeJS.WritableStream;
}

function line(s: Sink, level: LogLevel, msg: string, fields?: unknown): string {
  const rec: Record<string, unknown> = { ts: new Date().toISOString(), level, component: s.component, nodeId: s.nodeId, msg: redactText(msg) };
  if (fields !== undefined) rec.fields = redactFields(fields);
  return `${JSON.stringify(rec)}\n`;
}

function emit(s: Sink, level: LogLevel, args: unknown[]) {
  if (ORDER[level] < s.min) return;
  // A trailing plain object is kept as structured fields; everything else is formatted like console does.
  let fields: unknown;
  const last = args[args.length - 1];
  const rest = args.length > 1 && last && typeof last === 'object' && !Array.isArray(last) && !(last instanceof Error) && Object.getPrototypeOf(last) === Object.prototype ? ((fields = last), args.slice(0, -1)) : args;
  const stream = level === 'error' || level === 'warn' ? s.err : s.out;
  stream.write(line(s, level, format(...(rest as [unknown, ...unknown[]])), fields));
}

/** Patches console.*; returns the function that restores it. Does nothing when NODE_ENV=test. */
export function installJsonConsole(o: JsonConsoleOptions): () => void {
  if (process.env.NODE_ENV === 'test' && !o.stream) return () => undefined;
  const sink: Sink = { component: o.component, nodeId: o.nodeId, min: ORDER[o.level ?? 'info'], out: o.stream?.out ?? process.stdout, err: o.stream?.err ?? process.stderr };
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  console.log = (...a: unknown[]) => emit(sink, 'info', a);
  console.info = (...a: unknown[]) => emit(sink, 'info', a);
  console.warn = (...a: unknown[]) => emit(sink, 'warn', a);
  console.error = (...a: unknown[]) => emit(sink, 'error', a);
  console.debug = (...a: unknown[]) => emit(sink, 'debug', a);
  return () => {
    console.log = saved.log;
    console.info = saved.info;
    console.warn = saved.warn;
    console.error = saved.error;
    console.debug = saved.debug;
  };
}

/** Nest logger writing the same format (the framework logs to stdout/stderr directly otherwise). */
export class JsonNestLogger implements LoggerService {
  private readonly sink: Sink;
  constructor(
    context: string,
    o: { nodeId?: string; level?: LogLevel; stream?: { out: NodeJS.WritableStream; err: NodeJS.WritableStream } } = {},
  ) {
    this.sink = { component: `nest:${context}`, nodeId: o.nodeId ?? process.env.BETAZEN_NODE_ID ?? 'primary-node', min: ORDER[o.level ?? 'info'], out: o.stream?.out ?? process.stdout, err: o.stream?.err ?? process.stderr };
  }
  log(message: unknown, ...optional: unknown[]) {
    emit(this.sink, 'info', [message, ...optional.filter((x) => typeof x !== 'string' || x.length < 200)]);
  }
  error(message: unknown, ...optional: unknown[]) {
    emit(this.sink, 'error', [message, ...optional.filter((x) => typeof x !== 'string' || x.length < 2000)]);
  }
  warn(message: unknown, ...optional: unknown[]) {
    emit(this.sink, 'warn', [message, ...optional]);
  }
  debug(message: unknown, ...optional: unknown[]) {
    emit(this.sink, 'debug', [message, ...optional]);
  }
  verbose(message: unknown, ...optional: unknown[]) {
    emit(this.sink, 'debug', [message, ...optional]);
  }
}
