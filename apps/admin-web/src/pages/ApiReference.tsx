import { useMemo, useState } from 'react';
import { api, type JsonSchema, type OpenApiDoc, type OpenApiOperation } from '../api';
import { Badge, CodeBlock, EmptyState, Loading, LoadFailed, PageHeader } from '../ui';
import { usePublicEndpoint } from '../public-endpoint';
import { useResource } from './applications/hooks';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const METHOD_TONE = { get: 'blue', post: 'green', put: 'amber', patch: 'amber', delete: 'red' } as const;

interface Op {
  method: (typeof METHODS)[number];
  path: string;
  op: OpenApiOperation;
}

function isIdempotent(op: OpenApiOperation): boolean {
  return !!op['x-idempotent'] || (op.parameters ?? []).some((p) => p.name.toLowerCase() === 'idempotency-key');
}

function errorsOf(op: OpenApiOperation): string[] {
  if (op['x-errors']?.length) return op['x-errors'];
  return Object.keys(op.responses ?? {})
    .filter((c) => !c.startsWith('2'))
    .map((c) => `${c}${op.responses![c]?.description ? ` ${op.responses![c]!.description}` : ''}`);
}

function scopeOf(op: OpenApiOperation): string | null {
  const sec = op.security ?? [];
  for (const s of sec) for (const scopes of Object.values(s)) if (scopes.length) return scopes[0]!;
  return null;
}

function resolve(doc: OpenApiDoc, s: JsonSchema | undefined): JsonSchema | undefined {
  let cur = s;
  for (let i = 0; cur?.$ref && i < 8; i++) cur = doc.components?.schemas?.[cur.$ref.replace('#/components/schemas/', '')];
  return cur;
}

function typeLabel(doc: OpenApiDoc, s: JsonSchema): string {
  if (s.$ref) return s.$ref.replace('#/components/schemas/', '');
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (s.const !== undefined) return JSON.stringify(s.const);
  const alt = s.anyOf ?? s.oneOf;
  if (alt) return alt.map((a) => typeLabel(doc, a)).join(' | ');
  const t = Array.isArray(s.type) ? s.type.join(' | ') : (s.type ?? 'any');
  if (t === 'array' && s.items) return `${typeLabel(doc, s.items)}[]`;
  return s.format ? `${t} (${s.format})` : t;
}

function SchemaTree({ doc, schema, name, depth = 0, required = false }: { doc: OpenApiDoc; schema: JsonSchema; name?: string; depth?: number; required?: boolean }) {
  const resolved = depth < 6 ? resolve(doc, schema) : schema;
  const props = resolved?.properties;
  const items = resolved?.type === 'array' ? resolve(doc, resolved.items) : undefined;
  const nested = props ? Object.entries(props) : items?.properties ? Object.entries(items.properties) : [];
  const limits = [resolved?.minimum != null && `min ${resolved.minimum}`, resolved?.maximum != null && `max ${resolved.maximum}`, resolved?.maxLength != null && `max length ${resolved.maxLength}`, resolved?.pattern && `pattern ${resolved.pattern}`]
    .filter(Boolean)
    .join(', ');
  const line = (
    <span className="text-xs">
      {name && <span className="font-mono font-medium">{name}</span>} <span className="text-slate-500">{typeLabel(doc, schema)}</span>
      {required && <span className="ml-1 text-rose-700">required</span>}
      {limits && <span className="ml-1 text-slate-400">({limits})</span>}
      {resolved?.description && <span className="ml-1 text-slate-600">{resolved.description}</span>}
    </span>
  );
  if (nested.length === 0) return <div className="py-0.5">{line}</div>;
  const req = new Set((props ? resolved?.required : items?.required) ?? []);
  return (
    <details className="py-0.5" open={depth === 0}>
      <summary className="cursor-pointer">{line}</summary>
      <div className="ml-4 border-l border-slate-200 pl-3">
        {nested.map(([k, v]) => (
          <SchemaTree key={k} doc={doc} schema={v} name={k} depth={depth + 1} required={req.has(k)} />
        ))}
      </div>
    </details>
  );
}

function curlFor(base: string, o: Op, scope: string | null): string {
  const lines = [`curl -s -X ${o.method.toUpperCase()} '${base}${o.path.replace(/\{(\w+)\}/g, '<$1>')}'`];
  if (scope !== null || o.op.security?.length) lines.push(`  -H "Authorization: Bearer $TOKEN"`);
  if (isIdempotent(o.op)) lines.push(`  -H "Idempotency-Key: $(uuidgen)"`);
  if (o.op.requestBody) {
    lines.push(`  -H 'Content-Type: application/json'`);
    lines.push(`  -d '{ ... }'`);
  }
  return lines.join(' \\\n');
}

export function ApiReference() {
  const doc = useResource(() => api<OpenApiDoc>('GET', '/api-docs/openapi.json'), []);
  const endpoint = usePublicEndpoint();
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const groups = useMemo(() => {
    const d = doc.data;
    if (!d) return [];
    const q = filter.trim().toLowerCase();
    const by = new Map<string, Op[]>();
    for (const [path, item] of Object.entries(d.paths ?? {})) {
      for (const method of METHODS) {
        const op = item[method];
        if (!op) continue;
        const text = `${method} ${path} ${op.summary ?? ''} ${op.operationId ?? ''}`.toLowerCase();
        if (q && !text.includes(q)) continue;
        const tag = op.tags?.[0] ?? 'other';
        by.set(tag, [...(by.get(tag) ?? []), { method, path, op }]);
      }
    }
    return [...by.entries()];
  }, [doc.data, filter]);

  const d = doc.data;
  const ws = d?.['x-websocket'];

  return (
    <>
      <PageHeader title="API reference" description="Generated from the same schemas the server validates with. This is the contract applications integrate against." />
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        There is no &ldquo;try it&rdquo; button on purpose: application credentials must stay on the application's server and never in a browser. Use the <code>curl</code> examples with your own{' '}
        <code>$TOKEN</code>.
      </div>
      {doc.loading && !d ? (
        <Loading />
      ) : doc.error && !d ? (
        <LoadFailed error={doc.error} onRetry={() => void doc.reload()} />
      ) : !d ? null : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input className="input max-w-sm" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by path or name" aria-label="Filter operations" />
            <span className="text-sm text-slate-600">
              OpenAPI {d.openapi} · version {d.info.version ?? '?'} · base <code>{endpoint.url}</code>
            </span>
            <a className="btn btn-secondary" href="/admin/v1/api-docs/openapi.json" download="betazen-openapi.json">
              Download JSON
            </a>
          </div>
          {groups.length === 0 && <EmptyState>No operation matches the filter.</EmptyState>}
          {groups.map(([tag, ops]) => (
            <section key={tag} className="card p-5" data-testid={`api-tag-${tag}`}>
              <h2 className="mb-2 font-medium capitalize">{tag}</h2>
              <div className="divide-y divide-slate-100">
                {ops.map((o) => {
                  const key = `${o.method} ${o.path}`;
                  const scope = scopeOf(o.op);
                  const isOpen = open === key;
                  const body = resolve(d, o.op.requestBody?.content?.['application/json']?.schema);
                  const ok = Object.entries(o.op.responses ?? {}).find(([c]) => c.startsWith('2'));
                  const okSchema = resolve(d, ok?.[1].content?.['application/json']?.schema);
                  const errs = errorsOf(o.op);
                  return (
                    <div key={key} className="py-2" data-testid={`op-${o.op.operationId ?? key}`}>
                      <button type="button" className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => setOpen(isOpen ? null : key)} aria-expanded={isOpen}>
                        <Badge tone={METHOD_TONE[o.method]}>{o.method.toUpperCase()}</Badge>
                        <code className="break-all text-sm">{o.path}</code>
                        {scope ? <Badge tone="gray">{scope}</Badge> : <Badge tone="gray">public</Badge>}
                        {isIdempotent(o.op) && <Badge tone="blue">idempotent</Badge>}
                        <span className="text-sm text-slate-600">{o.op.summary}</span>
                      </button>
                      {isOpen && (
                        <div className="mt-3 space-y-3 pl-1">
                          {o.op.description && <p className="text-sm text-slate-700">{o.op.description}</p>}
                          {(o.op.parameters ?? []).length > 0 && (
                            <div>
                              <h4 className="text-xs font-medium uppercase text-slate-500">Parameters</h4>
                              <div className="overflow-x-auto">
                                <table className="w-full text-xs">
                                  <tbody>
                                    {o.op.parameters!.map((p) => (
                                      <tr key={`${p.in}-${p.name}`} className="border-t border-slate-100">
                                        <td className="py-1 pr-3 font-mono">{p.name}</td>
                                        <td className="pr-3 text-slate-500">{p.in}</td>
                                        <td className="pr-3">{p.schema ? typeLabel(d, p.schema) : ''}</td>
                                        <td className="pr-3">{p.required ? 'required' : ''}</td>
                                        <td className="text-slate-600">{p.description ?? ''}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}
                          {body && (
                            <div>
                              <h4 className="text-xs font-medium uppercase text-slate-500">Request body</h4>
                              <SchemaTree doc={d} schema={body} />
                            </div>
                          )}
                          {okSchema && (
                            <div>
                              <h4 className="text-xs font-medium uppercase text-slate-500">Response {ok![0]}</h4>
                              <SchemaTree doc={d} schema={okSchema} />
                            </div>
                          )}
                          {errs.length > 0 && (
                            <div>
                              <h4 className="text-xs font-medium uppercase text-slate-500">Error codes</h4>
                              <div className="flex flex-wrap gap-1">
                                {errs.map((e) => (
                                  <code key={e} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">
                                    {e}
                                  </code>
                                ))}
                              </div>
                            </div>
                          )}
                          <CodeBlock title="curl" code={curlFor(endpoint.url.replace(/\/v1$/, ''), o, scope)} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          {ws && (
            <section className="card p-5" data-testid="api-websocket">
              <h2 className="mb-2 font-medium">WebSocket events</h2>
              <p className="mb-2 text-sm text-slate-600">
                <code>GET /v1/events</code> upgrades to a WebSocket (scope <code>events:read</code>). Resume with <code>?cursor=&lt;last sequence&gt;</code>. Authenticate with an{' '}
                <code>Authorization: Bearer</code> header, or the subprotocol <code>bz.bearer.&lt;token&gt;</code> from clients that cannot set headers.
              </p>
              <pre className="max-h-96 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{JSON.stringify(ws, null, 2)}</pre>
            </section>
          )}
        </div>
      )}
    </>
  );
}
