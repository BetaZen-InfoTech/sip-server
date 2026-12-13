import type { Digit, IvrGraph, IvrNode, IvrNodeType } from '../../api-voice';

export const NODE_TYPES: { type: IvrNodeType; label: string; help: string }[] = [
  { type: 'play', label: 'Play a message', help: 'Plays a prompt, then continues.' },
  { type: 'menu', label: 'Menu (press a key)', help: 'Plays a prompt and waits for one key press. Each key leads to a node.' },
  { type: 'collect', label: 'Collect digits', help: 'Reads several digits (for example an account number). Digits are kept only in memory for this call.' },
  { type: 'language', label: 'Language choice', help: 'Plays the prompt in every flow language and sets the call language from the key pressed.' },
  { type: 'set_language', label: 'Set language', help: 'Switches the call language without asking.' },
  { type: 'condition', label: 'Condition', help: 'Branches on caller number, dialed number, language or a collected value.' },
  { type: 'hours', label: 'Opening hours', help: 'Goes to "open" or "closed" by day, time and holidays in a time zone.' },
  { type: 'transfer', label: 'Transfer to a person', help: 'Rings an extension, voice account or fixed external number and joins the caller.' },
  { type: 'translation', label: 'Translated call', help: 'Rings a person and starts live voice translation between caller and person when they answer.' },
  { type: 'conference', label: 'Conference', help: 'Rings several people at once; everyone who answers joins the caller in one conference.' },
  { type: 'queue', label: 'Ring group (queue)', help: 'Rings several people at once; the first to answer takes the caller and the others stop ringing.' },
  { type: 'api_tool', label: 'API tool', help: 'Sends a signed request to your application, waits for the answer and keeps the returned values as variables. Application flows only.' },
  { type: 'voicemail', label: 'Voicemail', help: 'Plays a greeting and records the caller. A recording and a voicemail.ready event are produced.' },
  { type: 'callback', label: 'Call-back request', help: 'Stores a request to call the caller back on the number they are calling from; your application receives a callback.requested event.' },
  { type: 'ai_agent', label: 'AI agent', help: 'Hands the call to a published AI voice agent.' },
  { type: 'hangup', label: 'Hang up', help: 'Ends the call, optionally after a last message.' },
];

/** Node types the blueprint lists that cannot be built yet, and what each needs (shown disabled in the builder). */
export const BLOCKED_NODE_TYPES: { type: string; label: string; reason: string }[] = [
  { type: 'speech_input', label: 'Speech input (blocked)', reason: 'Needs a speech-to-text provider key. Add one under AI providers; the node is not available until then.' },
  { type: 'whatsapp', label: 'WhatsApp message (blocked)', reason: 'Needs the WAapi message contract, which is not available yet.' },
  { type: 'sms', label: 'SMS message (blocked)', reason: 'Needs a carrier SMS contract, which is not available yet.' },
];

export function isTerminal(n: IvrNode): boolean {
  return n.type === 'hangup' || n.type === 'transfer' || n.type === 'ai_agent' || n.type === 'translation' || n.type === 'conference' || n.type === 'queue';
}

/** Outgoing edges of a node: label and target node id (empty ids are kept so the form can show them). */
export function edgesOf(n: IvrNode): { label: string; to: string }[] {
  switch (n.type) {
    case 'play':
    case 'set_language':
      return [{ label: 'next', to: n.next }];
    case 'menu':
      return [...Object.entries(n.options).map(([d, to]) => ({ label: `key ${d}`, to: to ?? '' })), { label: 'failure', to: n.onFailure }];
    case 'collect':
      return [
        { label: 'next', to: n.next },
        { label: 'failure', to: n.onFailure },
      ];
    case 'language':
      return [{ label: 'next', to: n.next }];
    case 'condition':
      return [...n.rules.map((r, i) => ({ label: `rule ${i + 1}`, to: r.next })), { label: 'else', to: n.else }];
    case 'hours':
      return [
        { label: 'open', to: n.open },
        { label: 'closed', to: n.closed },
      ];
    case 'transfer':
    case 'translation':
    case 'conference':
    case 'queue':
      return [{ label: 'failure', to: n.onFailure }];
    case 'api_tool':
    case 'voicemail':
    case 'callback':
      return [
        { label: 'next', to: n.next },
        { label: 'failure', to: n.onFailure },
      ];
    case 'ai_agent':
      return [...(n.onHandover ? [{ label: 'handover', to: n.onHandover }] : []), { label: 'failure', to: n.onFailure }];
    case 'hangup':
      return [];
  }
}

/** Rewrites every node reference in a node (rename or delete). */
export function mapRefs(n: IvrNode, f: (id: string) => string): IvrNode {
  switch (n.type) {
    case 'play':
    case 'set_language':
    case 'language':
      return { ...n, next: f(n.next) };
    case 'menu':
      return { ...n, options: Object.fromEntries(Object.entries(n.options).map(([d, to]) => [d, f(to ?? '')])) as Partial<Record<Digit, string>>, onFailure: f(n.onFailure) };
    case 'collect':
      return { ...n, next: f(n.next), onFailure: f(n.onFailure) };
    case 'condition':
      return { ...n, rules: n.rules.map((r) => ({ ...r, next: f(r.next) })), else: f(n.else) };
    case 'hours':
      return { ...n, open: f(n.open), closed: f(n.closed) };
    case 'transfer':
    case 'translation':
    case 'conference':
    case 'queue':
      return { ...n, onFailure: f(n.onFailure) };
    case 'api_tool':
    case 'voicemail':
    case 'callback':
      return { ...n, next: f(n.next), onFailure: f(n.onFailure) };
    case 'ai_agent':
      return { ...n, ...(n.onHandover ? { onHandover: f(n.onHandover) } : {}), onFailure: f(n.onFailure) };
    case 'hangup':
      return n;
  }
}

export function promptKeysOf(n: IvrNode): string[] {
  const keys: (string | undefined)[] = [];
  switch (n.type) {
    case 'play':
    case 'language':
      keys.push(n.prompt);
      break;
    case 'menu':
      keys.push(n.prompt, n.invalidPrompt, n.timeoutPrompt);
      break;
    case 'collect':
      keys.push(n.prompt, n.invalidPrompt);
      break;
    case 'transfer':
    case 'translation':
    case 'conference':
    case 'queue':
      keys.push(n.announcePrompt);
      break;
    case 'voicemail':
      keys.push(n.greetingPrompt);
      break;
    case 'hangup':
      keys.push(n.prompt);
      break;
    default:
      break;
  }
  return keys.filter((k): k is string => !!k);
}

export function allPromptKeys(g: IvrGraph): string[] {
  const set = new Set<string>();
  for (const n of Object.values(g.nodes)) for (const k of promptKeysOf(n)) set.add(k);
  return [...set].sort();
}

export function defaultNode(type: IvrNodeType, g: IvrGraph, self: string): IvrNode {
  const other = Object.keys(g.nodes).find((id) => id !== self) ?? g.fallback;
  const key = 'msg_' + self.replace(/[^a-z0-9]/g, '_').slice(0, 30);
  switch (type) {
    case 'play':
      return { type, prompt: key, next: other };
    case 'menu':
      return { type, prompt: key, options: { '1': other }, timeoutSec: 5, retries: 2, onFailure: g.fallback };
    case 'collect':
      return { type, prompt: key, variable: 'digits', minDigits: 1, maxDigits: 10, terminator: '#', sensitive: true, next: other, onFailure: g.fallback };
    case 'language':
      return { type, prompt: key, options: { '1': g.defaultLanguage }, default: g.defaultLanguage, next: other };
    case 'set_language':
      return { type, language: g.defaultLanguage, next: other };
    case 'condition':
      return { type, rules: [{ when: { source: 'caller', op: 'prefix', value: '+91' }, next: other }], else: other };
    case 'hours':
      return { type, timezone: 'Asia/Kolkata', weekly: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }], open: other, closed: other };
    case 'transfer':
      return { type, target: { kind: 'endpoint', endpointId: '' }, ringTimeoutSec: 30, ringback: 'tone', onFailure: g.fallback };
    case 'translation':
      return { type, target: { kind: 'endpoint', endpointId: '' }, translatorId: '', ringTimeoutSec: 30, ringback: 'tone', onFailure: g.fallback };
    case 'conference':
    case 'queue':
      return { type, targets: [{ kind: 'endpoint', endpointId: '' }], ringTimeoutSec: 30, ringback: 'tone', onFailure: g.fallback };
    case 'api_tool':
      return { type, endpointId: '', tool: 'lookup', params: {}, outputs: [], timeoutSec: 5, next: other, onFailure: g.fallback };
    case 'voicemail':
      return { type, maxSeconds: 120, next: other, onFailure: g.fallback };
    case 'callback':
      return { type, delayMinutes: 15, next: other, onFailure: g.fallback };
    case 'ai_agent':
      return { type, agentId: '', onFailure: g.fallback };
    case 'hangup':
      return { type };
  }
}

export function newGraph(languages: string[], defaultLanguage: string): IvrGraph {
  return {
    schemaVersion: 1,
    entry: 'welcome',
    fallback: 'goodbye',
    languages,
    defaultLanguage,
    nodes: { welcome: { type: 'play', prompt: 'welcome', next: 'goodbye' }, goodbye: { type: 'hangup' } },
  };
}

export function renameNodeIn(g: IvrGraph, from: string, to: string): IvrGraph {
  const f = (id: string) => (id === from ? to : id);
  const nodes: Record<string, IvrNode> = {};
  for (const [id, n] of Object.entries(g.nodes)) nodes[id === from ? to : id] = mapRefs(n, f);
  const layout = g.layout ? Object.fromEntries(Object.entries(g.layout).map(([id, p]) => [f(id), p])) : undefined;
  return { ...g, entry: f(g.entry), fallback: f(g.fallback), nodes, ...(layout ? { layout } : {}) };
}

/** Removes a node; references to it are redirected to `redirect`. */
export function removeNodeIn(g: IvrGraph, id: string, redirect: string): IvrGraph {
  const f = (x: string) => (x === id ? redirect : x);
  const nodes: Record<string, IvrNode> = {};
  for (const [nid, n] of Object.entries(g.nodes)) if (nid !== id) nodes[nid] = mapRefs(n, f);
  return { ...g, entry: f(g.entry), fallback: f(g.fallback), nodes };
}

/** BFS layers from entry (and fallback); unreachable nodes go in a last layer. */
export function layersOf(g: IvrGraph): string[][] {
  const seen = new Map<string, number>();
  const queue: [string, number][] = [];
  for (const root of [g.entry, g.fallback]) if (g.nodes[root] && !seen.has(root)) (seen.set(root, 0), queue.push([root, 0]));
  while (queue.length) {
    const [id, depth] = queue.shift()!;
    for (const e of edgesOf(g.nodes[id]!)) {
      if (e.to && g.nodes[e.to] && !seen.has(e.to)) {
        seen.set(e.to, depth + 1);
        queue.push([e.to, depth + 1]);
      }
    }
  }
  const layers: string[][] = [];
  for (const [id, d] of seen) (layers[d] ??= []).push(id);
  const orphans = Object.keys(g.nodes).filter((id) => !seen.has(id));
  if (orphans.length) layers.push(orphans);
  return layers;
}
