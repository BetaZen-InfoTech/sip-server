/**
 * SDK type generation (API-04) from the OpenAPI document that /v1/openapi.json serves. It supports
 * exactly the JSON Schema subset our zod output uses: object, array, string, number, integer, boolean,
 * enum, const, anyOf/oneOf (also with null), a type list with "null", $ref and additionalProperties.
 * Output is deterministic; a test regenerates it and compares it with the committed SDK files.
 */

type Json = Record<string, unknown>;
type Schema = Json;

const HEADER = 'GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const refName = (r: string) => r.slice(r.lastIndexOf('/') + 1);
const isIdent = (s: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const oneLine = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').replace(/\*\//g, '* /').trim() : '');

interface Op {
  operationId: string;
  method: string;
  path: string;
  scope: string | null;
  idempotent: boolean;
  summary: string;
  query?: Schema;
  body?: Schema;
  response?: Schema;
  status: number;
}

function operations(doc: Json): Op[] {
  const out: Op[] = [];
  const paths = (doc.paths ?? {}) as Record<string, Record<string, Json>>;
  for (const path of Object.keys(paths).sort()) {
    for (const method of Object.keys(paths[path]!).sort()) {
      const o = paths[path]![method]!;
      const params = ((o.parameters as Json[] | undefined) ?? []).filter((p) => p.in === 'query');
      const query: Schema | undefined = params.length
        ? {
            type: 'object',
            properties: Object.fromEntries(params.map((p) => [p.name as string, p.schema as Schema])),
            required: params.filter((p) => p.required === true).map((p) => p.name as string),
          }
        : undefined;
      const body = (((o.requestBody as Json | undefined)?.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema as Schema | undefined;
      const responses = (o.responses ?? {}) as Record<string, Json>;
      const ok = Object.keys(responses).find((s) => /^2/.test(s));
      const response = ok ? ((((responses[ok]!.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema as Schema | undefined) ?? undefined) : undefined;
      out.push({
        operationId: o.operationId as string,
        method,
        path,
        scope: (o['x-required-scope'] as string | undefined) ?? null,
        idempotent: o['x-idempotent'] === true,
        summary: oneLine(o.summary),
        query,
        body,
        response,
        status: ok ? Number(ok) : 200,
      });
    }
  }
  return out.sort((a, b) => a.operationId.localeCompare(b.operationId));
}

function schemas(doc: Json): [string, Schema][] {
  const s = ((doc.components as Json | undefined)?.schemas ?? {}) as Record<string, Schema>;
  return Object.keys(s)
    .sort()
    .map((k) => [k, s[k]!]);
}

// ---------------------------------------------------------------------------- TypeScript

function tsLiteral(v: unknown): string {
  return typeof v === 'string' ? JSON.stringify(v) : String(v);
}

function tsUnion(parts: string[]): string {
  const uniq = [...new Set(parts)];
  return uniq.length === 1 ? uniq[0]! : uniq.join(' | ');
}

function tsType(s: Schema | undefined, indent: string): string {
  if (!s || Object.keys(s).length === 0) return 'unknown';
  if (typeof s.$ref === 'string') return refName(s.$ref);
  if (s.const !== undefined) return tsLiteral(s.const);
  if (Array.isArray(s.enum)) return tsUnion(s.enum.map(tsLiteral));
  const alt = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
  if (alt) return tsUnion(alt.map((a) => tsType(a, indent)));
  if (Array.isArray(s.type)) return tsUnion((s.type as string[]).map((t) => tsType({ ...s, type: t }, indent)));
  switch (s.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const inner = tsType(s.items as Schema | undefined, indent);
      return /[|&]/.test(inner) ? `(${inner})[]` : `${inner}[]`;
    }
    case 'object':
      return tsObject(s, indent);
    default:
      return 'unknown';
  }
}

function tsObject(s: Schema, indent: string): string {
  const props = (s.properties ?? {}) as Record<string, Schema>;
  const keys = Object.keys(props);
  const required = new Set((s.required as string[] | undefined) ?? []);
  const extra = s.additionalProperties;
  if (keys.length === 0) {
    if (extra && typeof extra === 'object' && Object.keys(extra).length) return `Record<string, ${tsType(extra as Schema, indent)}>`;
    return 'Record<string, unknown>';
  }
  const inner = `${indent}  `;
  const lines = keys.map((k) => {
    const doc = oneLine(props[k]!.description);
    return `${doc ? `${inner}/** ${doc} */\n` : ''}${inner}${isIdent(k) ? k : JSON.stringify(k)}${required.has(k) ? '' : '?'}: ${tsType(props[k], inner)};`;
  });
  if (extra === true || (extra && typeof extra === 'object' && Object.keys(extra as object).length === 0)) lines.push(`${inner}[key: string]: unknown;`);
  return `{\n${lines.join('\n')}\n${indent}}`;
}

export function generateTypeScript(doc: Json): string {
  const out: string[] = [`// ${HEADER}`, `// API version ${((doc.info as Json | undefined)?.version as string | undefined) ?? 'unknown'}`, ''];
  for (const [name, s] of schemas(doc)) {
    const d = oneLine(s.description);
    if (d) out.push(`/** ${d} */`);
    const body = tsType(s, '');
    out.push(body.startsWith('{') ? `export interface ${name} ${body}` : `export type ${name} = ${body};`, '');
  }
  const ops = operations(doc);
  for (const op of ops) {
    const base = cap(op.operationId);
    if (op.query) out.push(`export type ${base}Query = ${tsType(op.query, '')};`, '');
    if (op.body) out.push(`export type ${base}Request = ${tsType(op.body, '')};`, '');
    if (op.response) out.push(`export type ${base}Response = ${tsType(op.response, '')};`, '');
  }
  out.push('/** Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key. */');
  out.push('export const OPERATIONS = {');
  for (const op of ops) {
    out.push(`  ${op.operationId}: { method: ${JSON.stringify(op.method)}, path: ${JSON.stringify(op.path)}, scope: ${JSON.stringify(op.scope)}, idempotent: ${op.idempotent}, status: ${op.status} },`);
  }
  out.push('} as const;', '');
  return out.join('\n');
}

// ---------------------------------------------------------------------------- Dart

interface DartField {
  name: string;
  jsonKey: string;
  type: string; // without '?'
  nullable: boolean; // absent or null allowed
  from: (src: string) => string; // expression reading the JSON value `src` (non-null) into the Dart value
  to: (v: string) => string; // expression converting Dart value `v` (non-null) into JSON
}

const DART_RESERVED = new Set(['class', 'default', 'new', 'in', 'is', 'as', 'do', 'if', 'for', 'var', 'null', 'true', 'false', 'this', 'super', 'with', 'switch', 'case', 'enum', 'final', 'const', 'void', 'return', 'while', 'else', 'try', 'catch', 'throw', 'assert', 'break', 'continue', 'import', 'export', 'static', 'extends', 'implements', 'mixin', 'on', 'part', 'set', 'get', 'type']);
const dartName = (k: string) => {
  const n = k.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[0-9]/, '_$&');
  const camel = n.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
  return DART_RESERVED.has(camel) ? `${camel}_` : camel;
};

interface DartCtx {
  classes: Map<string, string>;
  names: Set<string>;
}

function nonNull(s: Schema): { schema: Schema; nullable: boolean } {
  const alt = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
  if (alt) {
    const rest = alt.filter((a) => a.type !== 'null');
    if (rest.length === 1) return { schema: rest[0]!, nullable: alt.length > rest.length };
    return { schema: s, nullable: alt.some((a) => a.type === 'null') };
  }
  if (Array.isArray(s.type)) {
    const t = (s.type as string[]).filter((x) => x !== 'null');
    if (t.length === 1) return { schema: { ...s, type: t[0] }, nullable: true };
  }
  return { schema: s, nullable: false };
}

/** A Dart type, its decoder and its encoder for a schema. Inline objects with properties become their own classes. */
function dartShape(s0: Schema | undefined, ctxName: string, ctx: DartCtx): { type: string; nullable: boolean; from: (src: string) => string; to: (v: string) => string } {
  const dyn = { type: 'dynamic', nullable: false, from: (x: string) => x, to: (x: string) => x };
  if (!s0 || Object.keys(s0).length === 0) return dyn;
  const { schema: s, nullable } = nonNull(s0);
  const wrap = (r: Omit<ReturnType<typeof dartShape>, 'nullable'>) => ({ ...r, nullable });
  if (typeof s.$ref === 'string') {
    const n = refName(s.$ref);
    return wrap({ type: n, from: (x) => `${n}.fromJson(${x} as Map<String, dynamic>)`, to: (v) => `${v}.toJson()` });
  }
  const literal = s.const !== undefined ? s.const : Array.isArray(s.enum) && s.enum.length ? s.enum[0] : undefined;
  if (typeof literal === 'boolean') return wrap({ type: 'bool', from: (x) => `${x} as bool`, to: (v) => v });
  if (typeof literal === 'number') return wrap({ type: 'num', from: (x) => `${x} as num`, to: (v) => v });
  if (Array.isArray(s.enum) || s.const !== undefined) {
    return wrap({ type: 'String', from: (x) => `${x} as String`, to: (v) => v });
  }
  switch (Array.isArray(s.type) ? (s.type as string[])[0] : s.type) {
    case 'string':
      return wrap({ type: 'String', from: (x) => `${x} as String`, to: (v) => v });
    case 'integer':
      return wrap({ type: 'int', from: (x) => `(${x} as num).toInt()`, to: (v) => v });
    case 'number':
      return wrap({ type: 'num', from: (x) => `${x} as num`, to: (v) => v });
    case 'boolean':
      return wrap({ type: 'bool', from: (x) => `${x} as bool`, to: (v) => v });
    case 'array': {
      const inner = dartShape(s.items as Schema | undefined, `${ctxName}Item`, ctx);
      const innerType = inner.nullable ? `${inner.type}?` : inner.type;
      return wrap({
        type: `List<${innerType}>`,
        from: (x) => `(${x} as List<dynamic>).map((e) => ${inner.nullable ? `e == null ? null : ${inner.from('e')}` : inner.from('e')}).toList()`,
        to: (v) => `${v}.map((e) => ${inner.nullable ? `e == null ? null : ${inner.to('e')}` : inner.to('e')}).toList()`,
      });
    }
    case 'object': {
      const props = (s.properties ?? {}) as Record<string, Schema>;
      if (Object.keys(props).length === 0) {
        const extra = s.additionalProperties;
        if (extra && typeof extra === 'object' && Object.keys(extra).length) {
          const inner = dartShape(extra as Schema, `${ctxName}Value`, ctx);
          return wrap({ type: `Map<String, ${inner.type}>`, from: (x) => `(${x} as Map<String, dynamic>).map((k, v) => MapEntry(k, ${inner.from('v')}))`, to: (v) => `${v}.map((k, v) => MapEntry(k, ${inner.to('v')}))` });
        }
        return wrap({ type: 'Map<String, dynamic>', from: (x) => `${x} as Map<String, dynamic>`, to: (v) => v });
      }
      let name = ctxName;
      while (ctx.names.has(name)) name += '_';
      ctx.names.add(name);
      ctx.classes.set(name, dartClass(name, s, ctx));
      return wrap({ type: name, from: (x) => `${name}.fromJson(${x} as Map<String, dynamic>)`, to: (v) => `${v}.toJson()` });
    }
    default:
      return dyn;
  }
}

function dartClass(name: string, s: Schema, ctx: DartCtx): string {
  const props = (s.properties ?? {}) as Record<string, Schema>;
  const required = new Set((s.required as string[] | undefined) ?? []);
  const fields: DartField[] = Object.keys(props).map((k) => {
    const sh = dartShape(props[k], `${name}${cap(dartName(k))}`, ctx);
    return { name: dartName(k), jsonKey: k, type: sh.type, nullable: sh.nullable || !required.has(k), from: sh.from, to: sh.to };
  });
  const out: string[] = [];
  const d = oneLine(s.description);
  if (d) out.push(`/// ${d}`);
  out.push(`class ${name} {`);
  for (const f of fields) out.push(`  final ${f.type}${f.nullable && f.type !== 'dynamic' ? '?' : ''} ${f.name};`);
  out.push('', `  const ${name}({`);
  for (const f of fields) out.push(`    ${f.nullable || f.type === 'dynamic' ? '' : 'required '}this.${f.name},`);
  out.push('  });', '');
  out.push(`  factory ${name}.fromJson(Map<String, dynamic> json) => ${name}(`);
  for (const f of fields) {
    const raw = `json[${JSON.stringify(f.jsonKey)}]`;
    out.push(`        ${f.name}: ${f.type === 'dynamic' ? raw : f.nullable ? `${raw} == null ? null : ${f.from(raw)}` : f.from(raw)},`);
  }
  out.push('      );', '');
  out.push('  Map<String, dynamic> toJson() => {');
  for (const f of fields) {
    out.push(`        ${f.nullable && f.type !== 'dynamic' ? `if (${f.name} != null) ` : ''}${JSON.stringify(f.jsonKey)}: ${f.type === 'dynamic' ? f.name : f.nullable ? f.to(`${f.name}!`) : f.to(f.name)},`);
  }
  out.push('      };', '}');
  return out.join('\n');
}

export function generateDart(doc: Json): string {
  const ctx: DartCtx = { classes: new Map(), names: new Set() };
  const named = schemas(doc);
  for (const [name] of named) ctx.names.add(name);
  const topLevel = new Map<string, string>();
  for (const [name, s] of named) {
    if (s.type === 'object' && s.properties && Object.keys(s.properties as object).length) topLevel.set(name, dartClass(name, s, ctx));
  }
  const ops = operations(doc);
  for (const op of ops) {
    const base = cap(op.operationId);
    for (const [suffix, sch] of [['Request', op.body], ['Response', op.response]] as const) {
      if (!sch || typeof sch.$ref === 'string') continue;
      if (sch.type === 'object' && sch.properties && Object.keys(sch.properties as object).length) {
        const n = `${base}${suffix}`;
        ctx.names.add(n);
        ctx.classes.set(n, dartClass(n, sch, ctx));
      }
    }
  }
  const all = new Map<string, string>([...topLevel, ...ctx.classes]);
  const out: string[] = [`// ${HEADER}`, `// API version ${((doc.info as Json | undefined)?.version as string | undefined) ?? 'unknown'}`, '// ignore_for_file: unnecessary_cast, unnecessary_null_comparison', ''];
  out.push('/// Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key.');
  out.push('const Map<String, Map<String, Object?>> operations = {');
  for (const op of ops) {
    out.push(`  ${JSON.stringify(op.operationId)}: {'method': ${JSON.stringify(op.method)}, 'path': ${JSON.stringify(op.path)}, 'scope': ${op.scope === null ? 'null' : JSON.stringify(op.scope)}, 'idempotent': ${op.idempotent}, 'status': ${op.status}},`);
  }
  out.push('};', '');
  for (const name of [...all.keys()].sort()) out.push(all.get(name)!, '');
  return out.join('\n');
}
