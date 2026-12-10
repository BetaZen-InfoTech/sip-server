import type { Store } from '../database/mongo';
import { aiCol } from './db';
import { AiError } from './errors';
import { flat } from './usage.service';

/** Panel shapes of AI and translation sessions (AiSessionView in api-voice.ts). */
export interface AiMetricsView {
  turns: number;
  bargeIns: number;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  latencyMaxMs: number | null;
  rxPackets: number;
  rxLost: number;
  txFrames: number;
  txUnderruns: number;
  loopLagMaxMs: number | null;
  latencies: number[];
}

interface RawSession {
  _id: string;
  call_session_id: string;
  agent_id?: string;
  translator_id?: string;
  version: number;
  app_id: string | null;
  state: 'starting' | 'active' | 'handing_over' | 'ended' | 'failed';
  pipeline?: 'realtime' | 'cascade';
  started_at: Date;
  ended_at?: Date;
  end_reason?: string;
  fallback_used?: boolean;
  handover?: { targetKind: string | null; result: string | null; reason: string } | null;
  languages?: string[] | { agent: string; party: string; detected_confidence: number | null };
  metrics: Record<string, unknown>;
  usage: Record<string, number>;
  error?: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

export function metricsView(m: Record<string, unknown> | undefined): AiMetricsView {
  const x = m ?? {};
  return {
    turns: num(x.turns) ?? 0, bargeIns: num(x.bargeIns) ?? 0, latencyP50Ms: num(x.latencyP50Ms), latencyP95Ms: num(x.latencyP95Ms), latencyMaxMs: num(x.latencyMaxMs),
    rxPackets: num(x.rxPackets) ?? 0, rxLost: num(x.rxLost) ?? 0, txFrames: num(x.txFrames) ?? 0, txUnderruns: num(x.txUnderruns) ?? 0, loopLagMaxMs: num(x.loopLagMaxMs),
    latencies: Array.isArray(x.latencies) ? (x.latencies as number[]).filter((n) => typeof n === 'number').slice(0, 500) : [],
  };
}

export function sessionView(kind: 'voice_agent' | 'translator', d: RawSession, agentName: string) {
  const isTr = kind === 'translator';
  const langs = isTr ? (d.languages as { agent: string; party: string; detected_confidence: number | null }) : null;
  const handover = d.handover ? { targetKind: d.handover.targetKind ?? 'none', result: (d.handover.result === 'answered' || d.handover.result === 'failed' ? d.handover.result : 'pending') as 'answered' | 'failed' | 'pending' } : null;
  return {
    id: d._id,
    kind,
    callId: d.call_session_id,
    agentId: (isTr ? d.translator_id : d.agent_id) ?? '',
    agentName,
    version: d.version,
    appId: d.app_id,
    state: d.state,
    pipeline: isTr ? ('translation' as const) : (d.pipeline ?? 'cascade'),
    startedAt: d.started_at.toISOString(),
    endedAt: d.ended_at ? d.ended_at.toISOString() : null,
    endReason: d.end_reason ?? null,
    fallbackUsed: d.fallback_used === true,
    handover,
    languages: isTr && langs ? { party: langs.party, agent: langs.agent, detectedConfidence: langs.detected_confidence } : { party: null, agent: Array.isArray(d.languages) ? (d.languages[0] ?? null) : null, detectedConfidence: null },
    metrics: metricsView(d.metrics),
    usage: flat(d.usage ?? {}),
    error: d.error ? { code: d.end_reason ?? 'error', message: d.error } : null,
  };
}

export interface SessionFilter { kind: 'voice_agent' | 'translator'; agentId?: string; appId?: string | null; state?: string; cursor?: string; limit: number }

export async function listSessions(store: Store, f: SessionFilter) {
  const col = aiCol<RawSession>(store, f.kind === 'translator' ? 'translation_sessions' : 'ai_sessions');
  const q: Record<string, unknown> = {};
  if (f.agentId) q[f.kind === 'translator' ? 'translator_id' : 'agent_id'] = f.agentId;
  if (f.appId !== undefined) q.app_id = f.appId;
  if (f.state) q.state = f.state;
  if (f.cursor) {
    const [t, id] = Buffer.from(f.cursor, 'base64url').toString('utf8').split('|');
    const at = new Date(t ?? '');
    if (!id || Number.isNaN(at.getTime())) throw new AiError('validation_failed', 'invalid cursor');
    q.$or = [{ started_at: { $lt: at } }, { started_at: at, _id: { $lt: id } }];
  }
  const rows = await col.find(q, { sort: { started_at: -1, _id: -1 }, limit: f.limit + 1 }).toArray();
  const page = rows.slice(0, f.limit);
  const ids = [...new Set(page.map((r) => (f.kind === 'translator' ? r.translator_id : r.agent_id)).filter((x): x is string => !!x))];
  const agents = ids.length ? await aiCol<{ _id: string; name: string }>(store, 'ai_agents').find({ _id: { $in: ids } }).toArray() : [];
  const names = new Map(agents.map((a) => [a._id, a.name]));
  const last = page[page.length - 1];
  return {
    sessions: page.map((r) => sessionView(f.kind, r, names.get((f.kind === 'translator' ? r.translator_id : r.agent_id) ?? '') ?? '')),
    nextCursor: rows.length > f.limit && last ? Buffer.from(`${last.started_at.toISOString()}|${last._id}`).toString('base64url') : null,
  };
}

export async function getSession(store: Store, kind: 'voice_agent' | 'translator', id: string, appId?: string | null) {
  const d = await aiCol<RawSession>(store, kind === 'translator' ? 'translation_sessions' : 'ai_sessions').findOne({ _id: id });
  if (!d || (appId !== undefined && d.app_id !== appId)) throw new AiError('not_found', 'session not found');
  const agent = await aiCol<{ _id: string; name: string }>(store, 'ai_agents').findOne({ _id: (kind === 'translator' ? d.translator_id : d.agent_id) ?? '' });
  return sessionView(kind, d, agent?.name ?? '');
}
