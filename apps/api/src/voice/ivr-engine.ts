import type { DialTarget } from './contracts';
import { isOpen } from './hours';
import type { IvrCondition, IvrGraph, IvrNode } from './ivr-model';

/**
 * The pure IVR step engine (design §5.5). `step(state, input, env)` returns a new state and a list of
 * actions; it performs no I/O and reads no clock (the clock is `env.nowMs`), so the live runner and the
 * simulator execute exactly the same logic. Collected digits live only in `state.vars` and
 * `state.collected` in memory: they never appear in an action, so they can never reach the database,
 * a log or an event.
 */

export type EngineInput =
  | { t: 'start' }
  | { t: 'digit'; d: string }
  | { t: 'timer'; token: string }
  | { t: 'playback'; id: number; ok: boolean }
  | { t: 'dial'; result: 'answered' | 'failed' }
  | { t: 'mode'; outcome: 'handover' | 'failed' | 'completed' }
  /** The runtime restarted: resume at the fallback node. */
  | { t: 'recover' };

export type IvrOutcome = 'transferred' | 'ai' | 'hangup' | 'caller_hangup' | 'error' | 'limit' | 'translation';

export type EngineAction =
  | { a: 'play'; id: number; media: string[]; keys: string[]; lang: string }
  | { a: 'stopPlayback' }
  | { a: 'setTimer'; token: string; ms: number }
  | { a: 'clearTimer'; token: string }
  | { a: 'ringback'; on: boolean; kind: 'tone' | 'moh' }
  | { a: 'dial'; target: DialTarget; timeoutSec: number }
  | { a: 'startAi'; agentId: string; lang: string }
  | { a: 'startTranslation'; translatorId: string }
  | { a: 'setMode'; mode: 'human' }
  | { a: 'hangup'; reason: 'normal' | 'busy' | 'rejected' }
  | { a: 'log'; node: string; type: string }
  | { a: 'end'; outcome: IvrOutcome };

export interface EngineEnv {
  graph: IvrGraph;
  caller: string;
  did: string | null;
  nowMs: number;
  limits: { maxSteps: number; maxVisits: number; maxMs: number };
  /** Media URI for a prompt in a language, or null when no audio exists. */
  media(key: string, lang: string): string | null;
}

export interface EngineState {
  node: string | null;
  phase: '' | 'prompt' | 'wait' | 'first' | 'inter' | 'play' | 'announce' | 'dial' | 'ai' | 'bye';
  lang: string;
  vars: Record<string, string>;
  steps: number;
  visits: Record<string, number>;
  startedMs: number;
  fallbackUsed: boolean;
  outcomeHint: IvrOutcome | null;
  buffer: string;
  attempt: number;
  collected: string;
  timer: string | null;
  timerSeq: number;
  playSeq: number;
  playing: number | null;
  /** Prompt list currently playing may be stopped by a digit. */
  interruptible: boolean;
  ended: boolean;
  transferTo: string | null;
}

export function initialState(env: Pick<EngineEnv, 'graph' | 'nowMs'>): EngineState {
  return {
    node: null,
    phase: '',
    lang: env.graph.defaultLanguage,
    vars: {},
    steps: 0,
    visits: {},
    startedMs: env.nowMs,
    fallbackUsed: false,
    outcomeHint: null,
    buffer: '',
    attempt: 0,
    collected: '',
    timer: null,
    timerSeq: 0,
    playSeq: 0,
    playing: null,
    interruptible: false,
    ended: false,
    transferTo: null,
  };
}

interface Ctx {
  s: EngineState;
  env: EngineEnv;
  out: EngineAction[];
}

const MAX_BUFFER = 32;
const HANGUP_WAIT_MS = 15_000;

export function step(state: EngineState, input: EngineInput, env: EngineEnv): { state: EngineState; actions: EngineAction[] } {
  const s = structuredClone(state);
  const c: Ctx = { s, env, out: [] };
  if (!s.ended) dispatch(c, input);
  return { state: s, actions: c.out };
}

// ------------------------------------------------------------------------------------------ helpers

const node = (c: Ctx, id: string | null): IvrNode | null => (id ? (c.env.graph.nodes[id] ?? null) : null);

function setTimer(c: Ctx, ms: number): void {
  clearTimer(c);
  const token = `ivr:${++c.s.timerSeq}`;
  c.s.timer = token;
  c.out.push({ a: 'setTimer', token, ms });
}
function clearTimer(c: Ctx): void {
  if (c.s.timer) c.out.push({ a: 'clearTimer', token: c.s.timer });
  c.s.timer = null;
}
function stopPlayback(c: Ctx): void {
  if (c.s.playing !== null) c.out.push({ a: 'stopPlayback' });
  c.s.playing = null;
}

/** Plays prompts in order in the caller's language (default language when a language has no audio). False when a prompt has no audio at all. */
function play(c: Ctx, keys: string[], interruptible: boolean, langs?: string[]): boolean {
  const media: string[] = [];
  const usedKeys: string[] = [];
  const list = langs ? keys.flatMap((k) => langs.map((l) => [k, l] as const)) : keys.map((k) => [k, c.s.lang] as const);
  for (const [key, lang] of list) {
    const m = c.env.media(key, lang) ?? c.env.media(key, c.env.graph.defaultLanguage);
    if (!m) return false;
    media.push(m);
    usedKeys.push(key);
  }
  const id = ++c.s.playSeq;
  c.s.playing = id;
  c.s.interruptible = interruptible;
  c.out.push({ a: 'play', id, media, keys: usedKeys, lang: c.s.lang });
  return true;
}

function finish(c: Ctx, outcome: IvrOutcome): void {
  if (c.s.ended) return;
  clearTimer(c);
  c.s.ended = true;
  c.out.push({ a: 'end', outcome });
}

function hangupNow(c: Ctx, outcome: IvrOutcome, reason: 'normal' | 'busy' | 'rejected' = 'normal'): void {
  stopPlayback(c);
  clearTimer(c);
  if (c.s.ended) return;
  c.out.push({ a: 'hangup', reason });
  finish(c, outcome);
}

/** Runtime error (missing audio, ARI failure): the fallback node once, then hangup. */
function fail(c: Ctx): void {
  stopPlayback(c);
  clearTimer(c);
  if (c.s.fallbackUsed) return hangupNow(c, 'error');
  c.s.fallbackUsed = true;
  c.s.outcomeHint = 'error';
  enter(c, c.env.graph.fallback);
}

/** How long past the call limit the fallback path may keep running (to play its goodbye or transfer). */
const FALLBACK_GRACE_MS = 120_000;

function limit(c: Ctx): void {
  stopPlayback(c);
  clearTimer(c);
  if (c.s.fallbackUsed) return hangupNow(c, 'limit');
  c.s.fallbackUsed = true;
  c.s.outcomeHint = 'limit';
  enter(c, c.env.graph.fallback);
}

// ------------------------------------------------------------------------------------------ node entry

function enter(c: Ctx, id: string): void {
  const n = node(c, id);
  if (!n) return fail(c);
  const s = c.s;
  s.steps++;
  s.visits[id] = (s.visits[id] ?? 0) + 1;
  const { limits } = c.env;
  if (s.fallbackUsed) {
    // The fallback path is allowed to finish, within a hard cap.
    // Time and visits stay enforced with a grace period, so a looping fallback cannot outlive the call limit.
    if (s.steps > limits.maxSteps + 50 || (s.visits[id] ?? 0) > limits.maxVisits + 20 || c.env.nowMs - s.startedMs > limits.maxMs + FALLBACK_GRACE_MS) return hangupNow(c, s.outcomeHint ?? 'limit');
  } else if (s.steps > limits.maxSteps || (s.visits[id] ?? 0) > limits.maxVisits || c.env.nowMs - s.startedMs > limits.maxMs) {
    return limit(c);
  }
  c.out.push({ a: 'log', node: id, type: n.type });
  s.node = id;
  s.attempt = 0;
  s.phase = '';
  s.collected = '';
  switch (n.type) {
    case 'play':
      if (!play(c, [n.prompt], n.interruptible === true)) return fail(c);
      s.phase = 'play';
      return;
    case 'menu':
      return enterMenu(c, n);
    case 'collect':
      return enterCollect(c, n);
    case 'language':
      return enterLanguage(c, n);
    case 'set_language':
      s.lang = n.language;
      return enter(c, n.next);
    case 'condition': {
      const hit = n.rules.find((r) => matches(c, r.when));
      return enter(c, hit ? hit.next : n.else);
    }
    case 'hours':
      return enter(c, isOpen(new Date(c.env.nowMs), n.timezone, n.weekly, n.holidays ?? []) ? n.open : n.closed);
    case 'transfer':
      if (n.announcePrompt) {
        if (!play(c, [n.announcePrompt], false)) return fail(c);
        s.phase = 'announce';
        return;
      }
      return startDial(c, n);
    case 'ai_agent':
      s.phase = 'ai';
      c.out.push({ a: 'startAi', agentId: n.agentId, lang: s.lang });
      return;
    case 'hangup':
      if (n.prompt) {
        if (!play(c, [n.prompt], false)) return hangupNow(c, s.outcomeHint ?? 'hangup', n.cause);
        s.phase = 'bye';
        setTimer(c, HANGUP_WAIT_MS);
        return;
      }
      return hangupNow(c, s.outcomeHint ?? 'hangup', n.cause);
  }
}

function matches(c: Ctx, cond: IvrCondition): boolean {
  const list = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : v === undefined ? [] : [String(v)]);
  let actual: string | undefined;
  switch (cond.source) {
    case 'caller':
      actual = c.env.caller;
      break;
    case 'did':
      actual = c.env.did ?? '';
      break;
    case 'language':
      actual = c.s.lang;
      break;
    case 'variable':
      actual = c.s.vars[cond.variable];
      if (cond.op === 'exists') return actual !== undefined;
      break;
  }
  if (actual === undefined) return false;
  const values = list(cond.value);
  if (cond.op === 'equals') return values[0] === actual;
  if (cond.op === 'prefix') return values.some((v) => v.length > 0 && actual!.startsWith(v));
  if (cond.op === 'in') return values.includes(actual);
  return false;
}

// ------------------------------------------------------------------------------------------ menu

function enterMenu(c: Ctx, n: Extract<IvrNode, { type: 'menu' }>): void {
  const s = c.s;
  if (s.buffer) {
    s.phase = 'wait';
    return drainBuffer(c);
  }
  if (!play(c, [n.prompt], true)) return fail(c);
  s.phase = 'prompt';
}

function menuDigit(c: Ctx, n: Extract<IvrNode, { type: 'menu' }>, d: string): void {
  const target = (n.options as Record<string, string | undefined>)[d];
  stopPlayback(c);
  clearTimer(c);
  if (target) return enter(c, target);
  retry(c, n.retries ?? 2, n.onFailure, [n.invalidPrompt, n.prompt]);
}

/** Counts a failed attempt: another go (notice, then the prompt again) or the failure node. */
function retry(c: Ctx, retries: number, onFailure: string, prompts: (string | undefined)[], langs?: string[]): void {
  const s = c.s;
  s.attempt++;
  if (s.attempt > retries) return enter(c, onFailure);
  const keys = prompts.filter((k): k is string => !!k);
  if (langs && keys.length) {
    // A language menu repeats its prompt in every language.
    if (!play(c, keys, true, langs)) return fail(c);
  } else if (!play(c, keys, true)) return fail(c);
  s.phase = 'prompt';
  s.collected = '';
}

// ------------------------------------------------------------------------------------------ collect

function enterCollect(c: Ctx, n: Extract<IvrNode, { type: 'collect' }>): void {
  const s = c.s;
  if (s.buffer) {
    s.phase = 'first';
    return drainBuffer(c);
  }
  if (!play(c, [n.prompt], true)) return fail(c);
  s.phase = 'prompt';
}

function collectDigit(c: Ctx, n: Extract<IvrNode, { type: 'collect' }>, d: string): void {
  const s = c.s;
  stopPlayback(c);
  if (n.terminator && d === n.terminator) return collectDone(c, n);
  if (!/^[0-9*#]$/.test(d)) return;
  s.collected += d;
  if (s.collected.length >= n.maxDigits) return collectDone(c, n);
  s.phase = 'inter';
  setTimer(c, (n.interDigitTimeoutSec ?? 4) * 1000);
}

function collectDone(c: Ctx, n: Extract<IvrNode, { type: 'collect' }>): void {
  const s = c.s;
  clearTimer(c);
  stopPlayback(c);
  const v = s.collected;
  const ok = v.length >= n.minDigits && v.length <= n.maxDigits && (!n.allowedPrefixes?.length || n.allowedPrefixes.some((p) => v.startsWith(p)));
  s.collected = '';
  if (ok) {
    s.vars[n.variable] = v;
    return enter(c, n.next);
  }
  retry(c, n.retries ?? 2, n.onFailure, [n.invalidPrompt, n.prompt]);
}

// ------------------------------------------------------------------------------------------ language

function enterLanguage(c: Ctx, n: Extract<IvrNode, { type: 'language' }>): void {
  const s = c.s;
  if (s.buffer) {
    s.phase = 'wait';
    return drainBuffer(c);
  }
  // The same prompt key in every flow language, one after the other.
  if (!play(c, [n.prompt], true, c.env.graph.languages)) return fail(c);
  s.phase = 'prompt';
}

function languageDigit(c: Ctx, n: Extract<IvrNode, { type: 'language' }>, d: string): void {
  stopPlayback(c);
  clearTimer(c);
  const l = (n.options as Record<string, string | undefined>)[d];
  if (l) {
    c.s.lang = l;
    return enter(c, n.next);
  }
  c.s.attempt++;
  if (c.s.attempt > (n.retries ?? 2)) {
    c.s.lang = n.default;
    return enter(c, n.next);
  }
  if (!play(c, [n.prompt], true, c.env.graph.languages)) return fail(c);
  c.s.phase = 'prompt';
}

// ------------------------------------------------------------------------------------------ transfer

function startDial(c: Ctx, n: Extract<IvrNode, { type: 'transfer' }>): void {
  const kind = n.ringback ?? 'tone';
  c.s.phase = 'dial';
  c.out.push({ a: 'ringback', on: true, kind });
  c.out.push({ a: 'dial', target: n.target, timeoutSec: n.ringTimeoutSec ?? 30 });
}

// ------------------------------------------------------------------------------------------ inputs

function drainBuffer(c: Ctx): void {
  const s = c.s;
  const start = s.node;
  while (s.buffer && s.node === start && !s.ended) {
    const d = s.buffer[0]!;
    s.buffer = s.buffer.slice(1);
    onDigit(c, d);
  }
}

function onDigit(c: Ctx, d: string): void {
  const s = c.s;
  const n = node(c, s.node);
  if (!n || !/^[0-9*#]$/.test(d)) return;
  switch (n.type) {
    case 'play':
      if (s.phase === 'play' && n.interruptible && s.playing !== null) {
        if (s.buffer.length < MAX_BUFFER) s.buffer += d;
        stopPlayback(c);
        enter(c, n.next);
      }
      return;
    case 'menu':
      if (s.phase === 'prompt' || s.phase === 'wait') menuDigit(c, n, d);
      return;
    case 'collect':
      if (s.phase === 'prompt' || s.phase === 'first' || s.phase === 'inter') collectDigit(c, n, d);
      return;
    case 'language':
      if (s.phase === 'prompt' || s.phase === 'wait') languageDigit(c, n, d);
      return;
    default:
      return; // digits are ignored while announcing, dialing, in the AI agent or hanging up
  }
}

function dispatch(c: Ctx, i: EngineInput): void {
  const s = c.s;
  switch (i.t) {
    case 'start':
      if (s.node === null) enter(c, c.env.graph.entry);
      return;
    case 'recover':
      s.fallbackUsed = true;
      s.outcomeHint = 'error';
      enter(c, c.env.graph.fallback);
      return;
    case 'digit':
      return onDigit(c, i.d);
    case 'timer':
      if (i.token !== s.timer) return; // stale
      s.timer = null;
      return onTimer(c);
    case 'playback':
      if (i.id !== s.playing) return; // stopped or stale
      s.playing = null;
      if (!i.ok) return fail(c);
      return onPlaybackDone(c);
    case 'dial':
      return onDial(c, i.result);
    case 'mode':
      return onMode(c, i.outcome);
  }
}

function onTimer(c: Ctx): void {
  const s = c.s;
  const n = node(c, s.node);
  if (!n) return;
  if (!s.fallbackUsed && c.env.nowMs - s.startedMs > c.env.limits.maxMs) return limit(c);
  if (s.fallbackUsed && c.env.nowMs - s.startedMs > c.env.limits.maxMs + FALLBACK_GRACE_MS) return hangupNow(c, s.outcomeHint ?? 'limit');
  if (n.type === 'menu' && s.phase === 'wait') {
    stopPlayback(c);
    return retry(c, n.retries ?? 2, n.onFailure, [n.timeoutPrompt ?? n.invalidPrompt, n.prompt]);
  }
  if (n.type === 'language' && s.phase === 'wait') {
    stopPlayback(c);
    s.attempt++;
    if (s.attempt > (n.retries ?? 2)) {
      s.lang = n.default;
      return enter(c, n.next);
    }
    if (!play(c, [n.prompt], true, c.env.graph.languages)) return fail(c);
    s.phase = 'prompt';
    return;
  }
  if (n.type === 'collect' && (s.phase === 'first' || s.phase === 'inter')) {
    if (s.phase === 'inter') return collectDone(c, n);
    return retry(c, n.retries ?? 2, n.onFailure, [n.invalidPrompt, n.prompt]);
  }
  if (n.type === 'hangup' && s.phase === 'bye') {
    stopPlayback(c);
    return hangupNow(c, s.outcomeHint ?? 'hangup', n.cause);
  }
}

function onPlaybackDone(c: Ctx): void {
  const s = c.s;
  const n = node(c, s.node);
  if (!n) return;
  switch (n.type) {
    case 'play':
      if (s.phase === 'play') enter(c, n.next);
      return;
    case 'menu':
      if (s.phase === 'prompt') {
        s.phase = 'wait';
        setTimer(c, (n.timeoutSec ?? 5) * 1000);
      }
      return;
    case 'language':
      if (s.phase === 'prompt') {
        s.phase = 'wait';
        setTimer(c, (n.timeoutSec ?? 8) * 1000);
      }
      return;
    case 'collect':
      if (s.phase === 'prompt') {
        s.phase = 'first';
        setTimer(c, (n.firstDigitTimeoutSec ?? 8) * 1000);
      }
      return;
    case 'transfer':
      if (s.phase === 'announce') startDial(c, n);
      return;
    case 'hangup':
      if (s.phase === 'bye') hangupNow(c, s.outcomeHint ?? 'hangup', n.cause);
      return;
    default:
      return;
  }
}

function onDial(c: Ctx, result: 'answered' | 'failed'): void {
  const s = c.s;
  const n = node(c, s.node);
  if (!n || n.type !== 'transfer' || s.phase !== 'dial') return;
  c.out.push({ a: 'ringback', on: false, kind: n.ringback ?? 'tone' });
  if (result === 'failed') return enter(c, n.onFailure);
  c.out.push({ a: 'setMode', mode: 'human' });
  if (n.translation) {
    c.out.push({ a: 'startTranslation', translatorId: n.translation.translatorId });
    return finish(c, 'translation');
  }
  finish(c, 'transferred');
}

function onMode(c: Ctx, outcome: 'handover' | 'failed' | 'completed'): void {
  const s = c.s;
  const n = node(c, s.node);
  if (!n || n.type !== 'ai_agent' || s.phase !== 'ai') return;
  if (outcome === 'handover') {
    if (n.onHandover) return enter(c, n.onHandover);
    return finish(c, 'ai');
  }
  if (outcome === 'failed') return enter(c, n.onFailure);
  hangupNow(c, 'ai');
}

/** The node an ai_agent node continues at after a handover (null when the orchestrator performs the handover). */
export function aiHandoverNode(s: EngineState, g: IvrGraph): string | null {
  const n = s.node ? g.nodes[s.node] : undefined;
  return n && n.type === 'ai_agent' && s.phase === 'ai' ? (n.onHandover ?? null) : null;
}
