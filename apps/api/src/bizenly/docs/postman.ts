/** Postman Collection v2.1 and environment generated from an OpenAPI 3.x document. */

type Json = Record<string, unknown>;

const SCHEMA_URL = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'] as const;

function resolveRef(root: Json, ref: string): Json | null {
  if (!ref.startsWith('#/')) return null;
  let cur: unknown = root;
  for (const part of ref.slice(2).split('/')) {
    cur = (cur as Json | undefined)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (cur === undefined) return null;
  }
  return cur && typeof cur === 'object' ? (cur as Json) : null;
}

/** Builds an example value for a JSON Schema (draft 2020-12 as emitted by zod), resolving local refs. */
export function exampleFromSchema(root: Json, schema: unknown, seen: string[] = [], depth = 0): unknown {
  if (!schema || typeof schema !== 'object' || depth > 8) return null;
  let s = schema as Json;
  if (typeof s.$ref === 'string') {
    if (seen.includes(s.$ref)) return null;
    const target = resolveRef(root, s.$ref);
    return target ? exampleFromSchema(root, target, [...seen, s.$ref], depth + 1) : null;
  }
  if ('example' in s) return s.example;
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if ('default' in s) return s.default;
  if ('const' in s) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (Array.isArray(s.allOf)) {
    const merged: Json = {};
    for (const part of s.allOf) {
      const e = exampleFromSchema(root, part, seen, depth + 1);
      if (e && typeof e === 'object' && !Array.isArray(e)) Object.assign(merged, e);
    }
    return merged;
  }
  for (const k of ['oneOf', 'anyOf'] as const) {
    if (Array.isArray(s[k])) {
      const options = (s[k] as unknown[]).filter((o) => !(o && typeof o === 'object' && (o as Json).type === 'null'));
      return options.length ? exampleFromSchema(root, options[0], seen, depth + 1) : null;
    }
  }
  let type = s.type;
  if (Array.isArray(type)) type = type.find((t) => t !== 'null') ?? 'null';
  if (!type) type = s.properties ? 'object' : s.items ? 'array' : undefined;
  s = s as Json;
  switch (type) {
    case 'object': {
      const out: Json = {};
      for (const [k, v] of Object.entries((s.properties as Json | undefined) ?? {})) out[k] = exampleFromSchema(root, v, seen, depth + 1);
      return out;
    }
    case 'array': {
      const item = exampleFromSchema(root, s.items, seen, depth + 1);
      return item === null && !s.items ? [] : [item];
    }
    case 'integer':
    case 'number': {
      if (typeof s.minimum === 'number') return s.minimum;
      if (typeof s.exclusiveMinimum === 'number') return s.exclusiveMinimum + 1;
      return type === 'integer' ? 0 : 0;
    }
    case 'boolean':
      return false;
    case 'string': {
      switch (s.format) {
        case 'uuid':
          return '00000000-0000-4000-8000-000000000000';
        case 'date-time':
          return '2026-01-01T00:00:00Z';
        case 'date':
          return '2026-01-01';
        case 'email':
          return 'user@example.com';
        case 'uri':
        case 'url':
          return 'https://example.com';
        default:
          return typeof s.minLength === 'number' && s.minLength > 6 ? 'x'.repeat(Math.min(s.minLength, 64)) : 'string';
      }
    }
    default:
      return null;
  }
}

function varName(n: string): string {
  return n;
}

export function toPostmanCollection(openapi: Json, opts: { name: string; baseUrlVar?: string }): Json {
  const baseVar = opts.baseUrlVar ?? 'baseUrl';
  const info = (openapi.info as Json | undefined) ?? {};
  const paths = (openapi.paths as Record<string, Record<string, Json>> | undefined) ?? {};
  const tagOrder = ((openapi.tags as Json[] | undefined) ?? []).map((t) => String(t.name));
  const folders = new Map<string, Json[]>();
  for (const t of tagOrder) folders.set(t, []);

  for (const [path, item] of Object.entries(paths)) {
    if (path === '/v1/auth/token') continue; // replaced by the prebuilt "Get token" request
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const tag = String(((op.tags as string[] | undefined) ?? ['default'])[0]);
      const params = [...((item.parameters as Json[] | undefined) ?? []), ...((op.parameters as Json[] | undefined) ?? [])].map((p) =>
        typeof p.$ref === 'string' ? (resolveRef(openapi, p.$ref) ?? p) : p,
      );
      const header: Json[] = [{ key: 'Authorization', value: `Bearer {{accessToken}}`, type: 'text' }];
      const query: Json[] = [];
      const variable: Json[] = [];
      for (const p of params) {
        const desc = typeof p.description === 'string' ? p.description : undefined;
        if (p.in === 'query') query.push({ key: String(p.name), value: '', disabled: true, ...(desc ? { description: desc } : {}) });
        else if (p.in === 'path') variable.push({ key: String(p.name), value: '', ...(desc ? { description: desc } : {}) });
        else if (p.in === 'header' && String(p.name).toLowerCase() !== 'idempotency-key') header.push({ key: String(p.name), value: '', disabled: true, type: 'text' });
      }
      if (op['x-idempotent']) header.push({ key: 'Idempotency-Key', value: '{{$guid}}', type: 'text', description: 'Repeating a request with the same key and body returns the stored result instead of acting twice.' });

      const reqBody = op.requestBody as Json | undefined;
      const jsonSchema = ((reqBody?.content as Json | undefined)?.['application/json'] as Json | undefined)?.schema;
      let body: Json | undefined;
      if (jsonSchema) {
        header.push({ key: 'Content-Type', value: 'application/json', type: 'text' });
        body = { mode: 'raw', raw: JSON.stringify(exampleFromSchema(openapi, jsonSchema), null, 2), options: { raw: { language: 'json' } } };
      }
      const segments = path.split('/').filter(Boolean).map((seg) => seg.replace(/^\{(.+)\}$/, ':$1'));
      const descParts = [op.description, op['x-required-scope'] ? `Required scope: \`${op['x-required-scope']}\`` : null].filter((x): x is string => typeof x === 'string' && x !== '');
      const query_s = query.length ? `?${query.map((q) => `${q.key}=`).join('&')}` : '';
      const request: Json = {
        method: method.toUpperCase(),
        header,
        ...(body ? { body } : {}),
        url: {
          raw: `{{${baseVar}}}/${segments.join('/')}${query_s}`,
          host: [`{{${baseVar}}}`],
          path: segments,
          ...(query.length ? { query } : {}),
          ...(variable.length ? { variable } : {}),
        },
        ...(descParts.length ? { description: descParts.join('\n\n') } : {}),
      };
      const entry: Json = { name: String(op.summary ?? op.operationId ?? `${method.toUpperCase()} ${path}`), request, response: [] };
      if (!folders.has(tag)) folders.set(tag, []);
      folders.get(tag)!.push(entry);
    }
  }

  const getToken: Json = {
    name: 'Get token',
    event: [
      {
        listen: 'test',
        script: {
          type: 'text/javascript',
          exec: [
            "pm.test('token issued', function () { pm.response.to.have.status(200); });",
            'const body = pm.response.json();',
            "if (body && body.access_token) { pm.collectionVariables.set('accessToken', body.access_token); pm.environment.set('accessToken', body.access_token); }",
          ],
        },
      },
    ],
    request: {
      method: 'POST',
      auth: { type: 'noauth' },
      header: [{ key: 'Content-Type', value: 'application/x-www-form-urlencoded', type: 'text' }],
      body: {
        mode: 'urlencoded',
        urlencoded: [
          { key: 'grant_type', value: 'client_credentials', type: 'text' },
          { key: 'client_id', value: '{{clientId}}', type: 'text' },
          { key: 'client_secret', value: '{{clientSecret}}', type: 'text' },
        ],
      },
      url: { raw: `{{${baseVar}}}/v1/auth/token`, host: [`{{${baseVar}}}`], path: ['v1', 'auth', 'token'] },
      description: 'OAuth 2.0 client credentials. Stores the access token in the accessToken variable. Keep clientSecret in a Postman secret variable, never in a shared file.',
    },
    response: [],
  };

  const item: Json[] = [getToken];
  for (const [name, entries] of folders) if (entries.length) item.push({ name, item: entries });

  return {
    info: {
      name: opts.name,
      description: typeof info.description === 'string' ? info.description : undefined,
      schema: SCHEMA_URL,
      version: typeof info.version === 'string' ? info.version : undefined,
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    variable: [{ key: varName('accessToken'), value: '' }],
    item,
  };
}

/** Postman environment with placeholders only: secrets are always empty. */
export function toPostmanEnvironment(opts: { baseUrl: string; name?: string }): Json {
  return {
    id: undefined,
    name: opts.name ?? 'BetaZen SIP Controller',
    values: [
      { key: 'baseUrl', value: opts.baseUrl, type: 'default', enabled: true },
      { key: 'clientId', value: '', type: 'default', enabled: true },
      { key: 'clientSecret', value: '', type: 'secret', enabled: true },
      { key: 'accessToken', value: '', type: 'secret', enabled: true },
    ],
    _postman_variable_scope: 'environment',
  };
}
