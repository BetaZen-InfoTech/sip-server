import { z } from 'zod';
import { E164_STRICT, LANG_RE, type DialTarget } from './contracts';

/**
 * IVR graph model (design §5.1). The graph is plain JSON validated by zod; the semantic checks
 * (reachability, cycles, targets, prompts) live in ivr-validator.ts. Node types that are described in
 * the blueprint but not built in this phase are not part of the schema; the validator reports them as
 * `node_type_not_supported`.
 */

export const NODE_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const PROMPT_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const VAR_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '#'] as const;
export type Digit = (typeof DIGITS)[number];
/** Node types that need external input (an STT provider key, the WAapi contract): reported as `node_type_not_supported` with the reason below. */
export const UNSUPPORTED_NODE_TYPES = ['speech_input', 'whatsapp', 'sms'] as const;
export const UNSUPPORTED_NODE_REASON: Record<(typeof UNSUPPORTED_NODE_TYPES)[number], string> = {
  speech_input: 'speech input needs a speech-to-text provider key; add one under AI providers first (blocked until then)',
  whatsapp: 'the WhatsApp message node needs the WAapi message contract, which is not available yet (blocked)',
  sms: 'the SMS node needs a carrier SMS contract, which is not available yet (blocked)',
};

const nodeId = z.string().regex(NODE_ID_RE, 'a node id starts with a letter and has at most 32 lowercase letters, digits, - or _');
const promptKey = z.string().regex(PROMPT_KEY_RE, 'a prompt key starts with a letter and has at most 40 lowercase letters, digits or _');
const lang = z.string().regex(LANG_RE, 'a language such as en, hi or en-IN');
const label = z.string().max(80).optional();
const digitMap = <T extends z.ZodType>(v: T) => z.partialRecord(z.enum(DIGITS), v).refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 12, 'between 1 and 12 options');
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM');

export const DialTargetSchema: z.ZodType<DialTarget> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('endpoint'), endpointId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal('voice_account'), voiceAccountId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal('external'), trunkId: z.string().min(1).max(64), number: z.string().regex(E164_STRICT), callerDid: z.string().regex(E164_STRICT) }).strict(),
]);

export const HandoverTargetSchema = z.union([DialTargetSchema, z.object({ kind: z.literal('ivr'), flowId: z.string().min(1).max(64), node: nodeId.optional() }).strict()]);

const IvrCondition = z.union([
  z.object({ source: z.enum(['caller', 'did']), op: z.enum(['equals', 'prefix', 'in']), value: z.union([z.string().max(40), z.array(z.string().max(40)).min(1).max(50)]) }).strict(),
  z.object({ source: z.literal('language'), op: z.enum(['equals', 'in']), value: z.union([lang, z.array(lang).min(1).max(10)]) }).strict(),
  z.object({
    source: z.literal('variable'),
    variable: z.string().regex(VAR_RE),
    op: z.enum(['equals', 'prefix', 'in', 'exists']),
    value: z.union([z.string().max(40), z.array(z.string().max(40)).min(1).max(50)]).optional(),
  }).strict(),
]);
export type IvrCondition = z.infer<typeof IvrCondition>;

const timeout = z.number().int().min(1).max(60);
const dialTargets = (max: number) => z.array(DialTargetSchema).min(1).max(max);
const toolName = z.string().regex(/^[a-z][a-z0-9_.-]{0,39}$/, 'a tool name starts with a letter and has at most 40 lowercase letters, digits, . - or _');
const paramName = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const retries = z.number().int().min(0).max(5);

export const IvrNodeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('play'), prompt: promptKey, interruptible: z.boolean().optional(), next: nodeId, label }).strict(),
  z
    .object({
      type: z.literal('menu'),
      prompt: promptKey,
      options: digitMap(nodeId),
      timeoutSec: timeout.optional(),
      retries: retries.optional(),
      invalidPrompt: promptKey.optional(),
      timeoutPrompt: promptKey.optional(),
      onFailure: nodeId,
      label,
    })
    .strict(),
  z
    .object({
      type: z.literal('collect'),
      prompt: promptKey,
      variable: z.string().regex(VAR_RE),
      minDigits: z.number().int().min(1).max(32),
      maxDigits: z.number().int().min(1).max(32),
      terminator: z.enum(['#', '*']).nullable().optional(),
      firstDigitTimeoutSec: timeout.optional(),
      interDigitTimeoutSec: z.number().int().min(1).max(20).optional(),
      retries: retries.optional(),
      allowedPrefixes: z.array(z.string().regex(/^[0-9]{1,10}$/)).max(20).optional(),
      invalidPrompt: promptKey.optional(),
      sensitive: z.boolean().optional(),
      next: nodeId,
      onFailure: nodeId,
      label,
    })
    .strict(),
  z
    .object({ type: z.literal('language'), prompt: promptKey, options: digitMap(lang), timeoutSec: timeout.optional(), retries: retries.optional(), default: lang, next: nodeId, label })
    .strict(),
  z.object({ type: z.literal('set_language'), language: lang, next: nodeId, label }).strict(),
  z.object({ type: z.literal('condition'), rules: z.array(z.object({ when: IvrCondition, next: nodeId }).strict()).min(1).max(10), else: nodeId, label }).strict(),
  z
    .object({
      type: z.literal('hours'),
      timezone: z.string().min(1).max(64),
      weekly: z
        .array(z.object({ days: z.array(z.number().int().min(1).max(7)).min(1).max(7), from: hhmm, to: hhmm }).strict())
        .max(14),
      holidays: z.array(z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)).max(100).optional(),
      open: nodeId,
      closed: nodeId,
      label,
    })
    .strict(),
  z
    .object({
      type: z.literal('transfer'),
      target: DialTargetSchema,
      ringTimeoutSec: z.number().int().min(5).max(120).optional(),
      ringback: z.enum(['tone', 'moh']).optional(),
      announcePrompt: promptKey.optional(),
      translation: z.object({ translatorId: z.string().min(1).max(64) }).strict().nullable().optional(),
      onFailure: nodeId,
      label,
    })
    .strict(),
  // Dial nodes (AI-01): the same ring, announce and failure behaviour as `transfer`.
  z
    .object({
      type: z.literal('translation'),
      target: DialTargetSchema,
      translatorId: z.string().min(1).max(64),
      ringTimeoutSec: z.number().int().min(5).max(120).optional(),
      ringback: z.enum(['tone', 'moh']).optional(),
      announcePrompt: promptKey.optional(),
      onFailure: nodeId,
      label,
    })
    .strict(),
  z
    .object({
      type: z.literal('conference'),
      targets: dialTargets(8),
      ringTimeoutSec: z.number().int().min(5).max(120).optional(),
      ringback: z.enum(['tone', 'moh']).optional(),
      announcePrompt: promptKey.optional(),
      onFailure: nodeId,
      label,
    })
    .strict(),
  z
    .object({
      type: z.literal('queue'),
      targets: dialTargets(10),
      ringTimeoutSec: z.number().int().min(5).max(120).optional(),
      ringback: z.enum(['tone', 'moh']).optional(),
      announcePrompt: promptKey.optional(),
      onFailure: nodeId,
      label,
    })
    .strict(),
  z
    .object({
      type: z.literal('api_tool'),
      /** A webhook endpoint registered by the flow's application (its signing secret signs the request). */
      endpointId: z.string().min(1).max(64),
      tool: toolName,
      /** Request parameter name -> flow variable whose value is sent. Variables collected as `sensitive` are refused. */
      params: z.record(paramName, z.string().regex(VAR_RE)).refine((o) => Object.keys(o).length <= 8, 'at most 8 parameters').optional(),
      /** Variables the response must return (all of them, as short plain strings). */
      outputs: z.array(z.string().regex(VAR_RE)).max(8).optional(),
      timeoutSec: z.number().int().min(1).max(10).optional(),
      next: nodeId,
      onFailure: nodeId,
      label,
    })
    .strict(),
  z
    .object({ type: z.literal('voicemail'), greetingPrompt: promptKey.optional(), maxSeconds: z.number().int().min(5).max(300).optional(), next: nodeId, onFailure: nodeId, label })
    .strict(),
  z.object({ type: z.literal('callback'), delayMinutes: z.number().int().min(0).max(1440).optional(), next: nodeId, onFailure: nodeId, label }).strict(),
  z.object({ type: z.literal('ai_agent'), agentId: z.string().min(1).max(64), onHandover: nodeId.optional(), onFailure: nodeId, label }).strict(),
  z.object({ type: z.literal('hangup'), prompt: promptKey.optional(), cause: z.enum(['normal', 'busy', 'rejected']).optional(), label }).strict(),
]);
export type IvrNode = z.infer<typeof IvrNodeSchema>;
export type NodeType = IvrNode['type'];

export const IvrGraphSchema = z
  .object({
    schemaVersion: z.literal(1),
    entry: nodeId,
    fallback: nodeId,
    languages: z.array(lang).min(1).max(10),
    defaultLanguage: lang,
    limits: z
      .object({ maxVisitsPerNode: z.number().int().min(1).max(50).optional(), maxSteps: z.number().int().min(10).max(1000).optional(), maxMinutes: z.number().int().min(1).max(120).optional() })
      .strict()
      .optional(),
    nodes: z.record(nodeId, IvrNodeSchema).refine((n) => Object.keys(n).length >= 1 && Object.keys(n).length <= 200, 'between 1 and 200 nodes'),
    layout: z.record(nodeId, z.object({ x: z.number().finite(), y: z.number().finite() }).strict()).optional(),
  })
  .strict();
export type IvrGraph = z.infer<typeof IvrGraphSchema>;

export const MAX_GRAPH_BYTES = 96 * 1024;
export const MAX_NODES = 200;

/** The graph a new flow starts with: welcome (play) then goodbye (hangup). */
export function templateGraph(languages: string[], defaultLanguage: string): IvrGraph {
  return {
    schemaVersion: 1,
    entry: 'welcome',
    fallback: 'goodbye',
    languages,
    defaultLanguage,
    nodes: { welcome: { type: 'play', prompt: 'welcome', next: 'goodbye' }, goodbye: { type: 'hangup' } },
  };
}

/** Every successor node id of a node, with the field that holds it (the validator and the preview use this). */
export function successors(node: IvrNode): { to: string; path: string }[] {
  switch (node.type) {
    case 'play':
      return [{ to: node.next, path: 'next' }];
    case 'menu':
      return [...Object.entries(node.options).map(([d, to]) => ({ to: to as string, path: `options.${d}` })), { to: node.onFailure, path: 'onFailure' }];
    case 'collect':
      return [{ to: node.next, path: 'next' }, { to: node.onFailure, path: 'onFailure' }];
    case 'language':
      return [{ to: node.next, path: 'next' }];
    case 'set_language':
      return [{ to: node.next, path: 'next' }];
    case 'condition':
      return [...node.rules.map((r, i) => ({ to: r.next, path: `rules.${i}.next` })), { to: node.else, path: 'else' }];
    case 'hours':
      return [{ to: node.open, path: 'open' }, { to: node.closed, path: 'closed' }];
    case 'transfer':
    case 'translation':
    case 'conference':
    case 'queue':
      return [{ to: node.onFailure, path: 'onFailure' }];
    case 'api_tool':
    case 'voicemail':
    case 'callback':
      return [{ to: node.next, path: 'next' }, { to: node.onFailure, path: 'onFailure' }];
    case 'ai_agent':
      return [...(node.onHandover ? [{ to: node.onHandover, path: 'onHandover' }] : []), { to: node.onFailure, path: 'onFailure' }];
    case 'hangup':
      return [];
  }
}

export const DIAL_NODE_TYPES = ['transfer', 'translation', 'conference', 'queue'] as const;
export type DialNode = Extract<IvrNode, { type: (typeof DIAL_NODE_TYPES)[number] }>;
export const isDialNode = (n: IvrNode): n is DialNode => (DIAL_NODE_TYPES as readonly string[]).includes(n.type);
/** Every dial target of a dial node. */
export const dialTargetsOf = (n: DialNode): DialTarget[] => (n.type === 'conference' || n.type === 'queue' ? n.targets : [n.target]);

export const isTerminal = (n: IvrNode): boolean => isDialNode(n) || n.type === 'ai_agent' || n.type === 'hangup';
/** `transfer` and `ai_agent` hand the call on; they still have an `onFailure`. A cycle needs one waiting node to be safe. */
export const isWaiting = (n: IvrNode): boolean => n.type === 'menu' || n.type === 'collect' || n.type === 'language' || n.type === 'voicemail';

/** Prompt keys a node references. */
export function promptKeys(node: IvrNode): string[] {
  const out: string[] = [];
  const add = (k: string | undefined) => k && out.push(k);
  switch (node.type) {
    case 'play':
    case 'language':
      add(node.prompt);
      break;
    case 'menu':
      add(node.prompt);
      add(node.invalidPrompt);
      add(node.timeoutPrompt);
      break;
    case 'collect':
      add(node.prompt);
      add(node.invalidPrompt);
      break;
    case 'transfer':
    case 'translation':
    case 'conference':
    case 'queue':
      add(node.announcePrompt);
      break;
    case 'voicemail':
      add(node.greetingPrompt);
      break;
    case 'hangup':
      add(node.prompt);
      break;
  }
  return out;
}

export function graphPromptKeys(g: IvrGraph): string[] {
  const set = new Set<string>();
  for (const n of Object.values(g.nodes)) for (const k of promptKeys(n)) set.add(k);
  return [...set].sort();
}

export function hasExternalTransfer(g: IvrGraph): boolean {
  return Object.values(g.nodes).some((n) => isDialNode(n) && dialTargetsOf(n).some((t) => t.kind === 'external'));
}
