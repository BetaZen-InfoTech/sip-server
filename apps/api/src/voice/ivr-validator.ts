import { E164_STRICT, type DialTarget } from './contracts';
import { isValidTimezone } from './hours';
import {
  IvrGraphSchema,
  MAX_GRAPH_BYTES,
  MAX_NODES,
  UNSUPPORTED_NODE_REASON,
  UNSUPPORTED_NODE_TYPES,
  dialTargetsOf,
  hasExternalTransfer,
  isTerminal,
  isWaiting,
  promptKeys,
  successors,
  type IvrGraph,
  type IvrNode,
} from './ivr-model';

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  nodeId: string | null;
  path: string;
  message: string;
}

/**
 * Lookups the validator needs from the database. The service resolves them for the flow's scope
 * (owner flow or one application's flow); the validator itself stays pure and testable.
 */
export interface ValidationContext {
  /** Flow scope: null = owner flow. */
  appId: string | null;
  /** Tenant of a tenant-bound flow; voice accounts of another tenant are refused. */
  tenantId?: string | null;
  limits: { externalPrefixes: string[] };
  /** Endpoint ids that exist and are enabled; `appId` is the owning application of the endpoint. */
  endpoints: Map<string, { enabled: boolean; appId: string | null }>;
  voiceAccounts: Map<string, { active: boolean; appId: string; tenantId?: string | null }>;
  trunks: Map<string, { enabled: boolean }>;
  /** enabled DIDs per trunk id. */
  dids: Map<string, Set<string>>;
  /** Agents and translators visible to the flow. `allowed` false = the application may not use it. */
  agents: Map<string, { kind: 'voice_agent' | 'translator'; published: boolean; archived: boolean; ownerAppId: string | null; allowed: boolean }>;
  /** Webhook endpoints of the flow's application that `api_tool` nodes may call. */
  webhookEndpoints: Map<string, { enabled: boolean; appId: string }>;
  /** Languages that have audio for a prompt key: key -> set of languages (null = not checked). */
  promptCoverage: Map<string, Set<string>> | null;
}

export function emptyContext(over: Partial<ValidationContext> = {}): ValidationContext {
  return {
    appId: null,
    limits: { externalPrefixes: ['+91'] },
    endpoints: new Map(),
    voiceAccounts: new Map(),
    trunks: new Map(),
    dids: new Map(),
    agents: new Map(),
    webhookEndpoints: new Map(),
    promptCoverage: null,
    ...over,
  };
}

const err = (code: string, nodeId: string | null, path: string, message: string): ValidationIssue => ({ severity: 'error', code, nodeId, path, message });
const warn = (code: string, nodeId: string | null, path: string, message: string): ValidationIssue => ({ severity: 'warning', code, nodeId, path, message });

/** Tarjan strongly connected components over the node ids that are reachable. */
function sccs(ids: string[], edges: Map<string, string[]>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  // Iterative to stay safe on 200-node graphs of any shape.
  for (const root of ids) {
    if (idx.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    idx.set(root, index);
    low.set(root, index);
    index++;
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const top = work[work.length - 1]!;
      const next = edges.get(top.v) ?? [];
      if (top.i < next.length) {
        const w = next[top.i++]!;
        if (!idx.has(w)) {
          idx.set(w, index);
          low.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        }
      } else {
        work.pop();
        const parent = work[work.length - 1];
        if (parent) low.set(parent.v, Math.min(low.get(parent.v)!, low.get(top.v)!));
        if (low.get(top.v) === idx.get(top.v)) {
          const comp: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
          } while (w !== top.v);
          out.push(comp);
        }
      }
    }
  }
  return out;
}

function reach(start: string[], edges: Map<string, string[]>): Set<string> {
  const seen = new Set<string>();
  const q = [...start];
  while (q.length) {
    const v = q.pop()!;
    if (seen.has(v)) continue;
    seen.add(v);
    for (const w of edges.get(v) ?? []) if (!seen.has(w)) q.push(w);
  }
  return seen;
}

/** Full validation of a graph (errors block publishing, warnings do not). `raw` may be anything. */
export function validateGraph(raw: unknown, ctx: ValidationContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  let size = 0;
  try {
    size = Buffer.byteLength(JSON.stringify(raw ?? null), 'utf8');
  } catch {
    return [err('schema', null, '', 'the graph is not valid JSON')];
  }
  if (size > MAX_GRAPH_BYTES) issues.push(err('too_large', null, '', `the graph is ${Math.round(size / 1024)} KB; the limit is ${MAX_GRAPH_BYTES / 1024} KB`));

  // Node types that exist in the blueprint but are not built yet: reported by name, then treated as hangup so the rest is still checked.
  let g: unknown = raw;
  const rawNodes = (raw as { nodes?: Record<string, { type?: unknown }> } | null)?.nodes;
  if (rawNodes && typeof rawNodes === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [id, n] of Object.entries(rawNodes)) {
      const t = (n as { type?: unknown } | null)?.type;
      if (typeof t === 'string' && (UNSUPPORTED_NODE_TYPES as readonly string[]).includes(t)) {
        issues.push(err('node_type_not_supported', id, `nodes.${id}.type`, `the node type "${t}" is not available: ${UNSUPPORTED_NODE_REASON[t as keyof typeof UNSUPPORTED_NODE_REASON]}`));
        copy[id] = { type: 'hangup' };
      } else copy[id] = n;
    }
    g = { ...(raw as object), nodes: copy };
  }
  const parsed = IvrGraphSchema.safeParse(g);
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      const nodeId = i.path[0] === 'nodes' && typeof i.path[1] === 'string' ? i.path[1] : null;
      issues.push(err('schema', nodeId, i.path.join('.'), i.message));
    }
    if (rawNodes && typeof rawNodes === 'object' && Object.keys(rawNodes).length > MAX_NODES) issues.push(err('too_large', null, 'nodes', `at most ${MAX_NODES} nodes`));
    return issues;
  }
  const graph: IvrGraph = parsed.data;
  const ids = Object.keys(graph.nodes);
  const nodes = graph.nodes;

  if (!nodes[graph.entry]) issues.push(err('entry_missing', null, 'entry', `the entry node "${graph.entry}" does not exist`));
  if (!nodes[graph.fallback]) issues.push(err('fallback_missing', null, 'fallback', `the fallback node "${graph.fallback}" does not exist`));

  // Languages
  const langs = new Set(graph.languages);
  if (langs.size !== graph.languages.length) issues.push(err('schema', null, 'languages', 'languages must be unique'));
  if (!langs.has(graph.defaultLanguage)) issues.push(err('language_not_in_flow', null, 'defaultLanguage', 'the default language is not one of the flow languages'));

  const edges = new Map<string, string[]>();
  for (const id of ids) {
    const n = nodes[id]!;
    const list: string[] = [];
    for (const s of successors(n)) {
      if (!nodes[s.to]) issues.push(err('dangling_next', id, `nodes.${id}.${s.path}`, `"${s.to}" is not a node`));
      else list.push(s.to);
    }
    edges.set(id, list);
  }

  // Variables a node may send: assigned by a collect node (not sensitive) or returned by an api_tool node.
  const assigned = new Set<string>();
  const sensitive = new Set<string>();
  for (const n of Object.values(nodes)) {
    if (n.type === 'collect') (n.sensitive ? sensitive : assigned).add(n.variable);
    if (n.type === 'api_tool') for (const o of n.outputs ?? []) assigned.add(o);
  }

  // Per-node rules
  for (const id of ids) {
    const n = nodes[id]!;
    nodeRules(id, n, graph, langs, ctx, issues, { assigned, sensitive });
  }

  // Reachability, cycles, exits
  if (nodes[graph.entry] && nodes[graph.fallback]) {
    const fromBoth = reach([graph.entry, graph.fallback], edges);
    for (const id of ids) if (!fromBoth.has(id)) issues.push(warn('unreachable_node', id, `nodes.${id}`, 'no path leads to this node'));

    // Unguarded cycles: an SCC that loops and contains no node that waits for the caller.
    const live = [...fromBoth];
    for (const comp of sccs(live, edges)) {
      const loops = comp.length > 1 || (edges.get(comp[0]!) ?? []).includes(comp[0]!);
      if (loops && !comp.some((id) => isWaiting(nodes[id]!))) {
        issues.push(err('unguarded_cycle', comp[0]!, `nodes.${comp[0]!}`, `these nodes loop without waiting for the caller: ${comp.join(', ')}`));
      }
    }

    // Every reachable node must be able to reach a terminal (reverse BFS from terminals).
    const rev = new Map<string, string[]>();
    for (const [a, list] of edges) for (const b of list) rev.set(b, [...(rev.get(b) ?? []), a]);
    const terminals = ids.filter((id) => isTerminal(nodes[id]!));
    const canExit = reach(terminals, rev);
    for (const id of fromBoth) if (!canExit.has(id)) issues.push(err('no_exit', id, `nodes.${id}`, 'the caller can reach this node but never reach a transfer, AI agent or hangup from it'));
    if (!canExit.has(graph.fallback)) issues.push(err('fallback_not_terminal_path', null, 'fallback', 'the fallback node has no path to a hangup, transfer or AI agent'));
  }
  return issues;
}

function nodeRules(id: string, n: IvrNode, graph: IvrGraph, langs: Set<string>, ctx: ValidationContext, issues: ValidationIssue[], vars: { assigned: Set<string>; sensitive: Set<string> }): void {
  const p = (s: string) => `nodes.${id}.${s}`;
  // Prompts
  if (ctx.promptCoverage) {
    for (const key of promptKeys(n)) {
      const have = ctx.promptCoverage.get(key) ?? new Set<string>();
      if (!have.has(graph.defaultLanguage)) issues.push(err('prompt_missing', id, p(key), `prompt "${key}" has no audio in the default language (${graph.defaultLanguage})`));
      else {
        const missing = graph.languages.filter((l) => !have.has(l));
        if (missing.length) issues.push(warn('prompt_language_missing', id, p(key), `prompt "${key}" has no audio in ${missing.join(', ')}; callers in those languages hear the default language`));
      }
    }
  }
  switch (n.type) {
    case 'menu':
      break;
    case 'collect':
      if (n.minDigits > n.maxDigits) issues.push(err('min_gt_max', id, p('minDigits'), 'minDigits is larger than maxDigits'));
      break;
    case 'language': {
      for (const [d, l] of Object.entries(n.options)) if (!langs.has(l as string)) issues.push(err('language_not_in_flow', id, p(`options.${d}`), `"${l}" is not a flow language`));
      if (!langs.has(n.default)) issues.push(err('language_not_in_flow', id, p('default'), `"${n.default}" is not a flow language`));
      const seen = new Set<string>();
      for (const l of Object.values(n.options)) {
        if (seen.has(l as string)) issues.push(err('duplicate_option', id, p('options'), `language "${l}" is offered on two digits`));
        seen.add(l as string);
      }
      break;
    }
    case 'set_language':
      if (!langs.has(n.language)) issues.push(err('language_not_in_flow', id, p('language'), `"${n.language}" is not a flow language`));
      break;
    case 'condition':
      for (const [i, r] of n.rules.entries()) if (r.when.source === 'language') for (const l of [r.when.value].flat()) if (!langs.has(l)) issues.push(err('language_not_in_flow', id, p(`rules.${i}.when`), `"${l}" is not a flow language`));
      break;
    case 'hours': {
      if (!isValidTimezone(n.timezone)) issues.push(err('hours_invalid', id, p('timezone'), `"${n.timezone}" is not a valid IANA time zone`));
      for (const [i, w] of n.weekly.entries()) if (w.from >= w.to) issues.push(err('bad_time', id, p(`weekly.${i}`), '"from" must be earlier than "to" (use two windows for a night shift)'));
      break;
    }
    case 'transfer':
      for (const t of dialTargetsOf(n)) targetRules(id, t, 'target', ctx, issues);
      if (n.translation) translatorRules(id, n.translation.translatorId, 'translation', ctx, issues);
      break;
    case 'translation':
      targetRules(id, n.target, 'target', ctx, issues);
      translatorRules(id, n.translatorId, 'translatorId', ctx, issues);
      break;
    case 'conference':
    case 'queue':
      for (const [i, t] of n.targets.entries()) targetRules(id, t, `targets.${i}`, ctx, issues);
      break;
    case 'api_tool': {
      if (ctx.appId === null) {
        issues.push(err('target_not_allowed', id, p('endpointId'), 'an API tool calls a webhook endpoint of an application: use it in an application flow'));
      } else {
        const e = ctx.webhookEndpoints.get(n.endpointId);
        if (!e || !e.enabled) issues.push(err('target_not_found', id, p('endpointId'), 'this webhook endpoint does not exist or is disabled'));
        else if (e.appId !== ctx.appId) issues.push(err('target_not_allowed', id, p('endpointId'), 'this webhook endpoint belongs to another application'));
      }
      for (const [k, v] of Object.entries(n.params ?? {})) {
        if (vars.sensitive.has(v)) issues.push(err('sensitive_variable', id, p(`params.${k}`), `"${v}" is collected as sensitive and is never sent to an application`));
        else if (!vars.assigned.has(v)) issues.push(err('variable_unknown', id, p(`params.${k}`), `no collect node or API tool sets the variable "${v}"`));
      }
      if (new Set(n.outputs ?? []).size !== (n.outputs ?? []).length) issues.push(err('duplicate_option', id, p('outputs'), 'an output variable is listed twice'));
      break;
    }
    case 'ai_agent': {
      const a = ctx.agents.get(n.agentId);
      if (!a || a.archived || a.kind !== 'voice_agent') issues.push(err('target_not_found', id, p('agentId'), 'this AI agent does not exist or is archived'));
      else if (!a.allowed || (ctx.appId !== null && a.ownerAppId !== null && a.ownerAppId !== ctx.appId)) issues.push(err('target_not_allowed', id, p('agentId'), 'this application may not use this AI agent'));
      else if (!a.published) issues.push(err('agent_not_published', id, p('agentId'), 'the AI agent has no published version'));
      break;
    }
    default:
      break;
  }
  if (n.type === 'menu' || n.type === 'collect') void 0;
}

function targetRules(id: string, t: DialTarget, base: string, ctx: ValidationContext, issues: ValidationIssue[]): void {
  const p = (s: string) => `nodes.${id}.${base}${s}`;
  if (t.kind === 'endpoint') {
    const e = ctx.endpoints.get(t.endpointId);
    if (!e || !e.enabled) issues.push(err('target_not_found', id, p(''), 'this endpoint does not exist or is disabled'));
    else if (ctx.appId === null ? e.appId !== null : e.appId !== ctx.appId) issues.push(err('target_not_allowed', id, p(''), ctx.appId === null ? 'an owner flow cannot transfer to an application endpoint' : 'this endpoint belongs to another owner'));
  } else if (t.kind === 'voice_account') {
    const v = ctx.voiceAccounts.get(t.voiceAccountId);
    if (!v || !v.active) issues.push(err('target_not_found', id, p(''), 'this voice account does not exist or is not active'));
    else if (ctx.appId === null || v.appId !== ctx.appId) issues.push(err('target_not_allowed', id, p(''), 'a flow may only transfer to voice accounts of its own application'));
    else if (ctx.tenantId && v.tenantId !== ctx.tenantId) issues.push(err('target_not_allowed', id, p(''), 'this voice account belongs to another tenant'));
  } else {
    if (ctx.appId !== null) {
      issues.push(err('target_not_allowed', id, p(''), 'application flows cannot transfer to external numbers'));
      return;
    }
    const trunk = ctx.trunks.get(t.trunkId);
    if (!trunk || !trunk.enabled) issues.push(err('target_not_found', id, p('.trunkId'), 'this trunk does not exist or is disabled'));
    if (!E164_STRICT.test(t.number) || !ctx.limits.externalPrefixes.some((x) => t.number.startsWith(x))) {
      issues.push(err('external_not_allowed', id, p('.number'), `the number must be E.164 and start with one of: ${ctx.limits.externalPrefixes.join(', ') || '(none allowed)'}`));
    }
    if (!ctx.dids.get(t.trunkId)?.has(t.callerDid)) issues.push(err('external_not_allowed', id, p('.callerDid'), 'the caller ID must be an enabled number of this trunk'));
  }
}

function translatorRules(id: string, translatorId: string, path: string, ctx: ValidationContext, issues: ValidationIssue[]): void {
  const p = (s: string) => `nodes.${id}.${s}`;
  const a = ctx.agents.get(translatorId);
  if (!a || a.archived || a.kind !== 'translator') issues.push(err('target_not_found', id, p(path), 'this translator does not exist or is archived'));
  else if (!a.allowed || (ctx.appId !== null && a.ownerAppId !== null && a.ownerAppId !== ctx.appId)) issues.push(err('target_not_allowed', id, p(path), 'this application may not use this translator'));
  else if (!a.published) issues.push(err('agent_not_published', id, p(path), 'the translator has no published version'));
}

/** Menu and language nodes: duplicate digits cannot occur in a JSON object, so `duplicate_option` is about values (see nodeRules). */
export { hasExternalTransfer };
export const errorsOf = (issues: ValidationIssue[]): ValidationIssue[] => issues.filter((i) => i.severity === 'error');
export const warningsOf = (issues: ValidationIssue[]): ValidationIssue[] => issues.filter((i) => i.severity === 'warning');
