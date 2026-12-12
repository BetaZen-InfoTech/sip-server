import { Writable } from 'node:stream';
import { installJsonConsole } from '../../src/logging/json-console';
import { redactText, redactFields, MAX_LINE } from '../../src/logging/redact';

const sink = () => {
  const lines: string[] = [];
  const w = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
  return { w, lines };
};

describe('JSON console and redaction', () => {
  it('writes one JSON object per line with the standard fields', () => {
    const out = sink(); const err = sink();
    const restore = installJsonConsole({ component: 'betazen-api', nodeId: 'n1', stream: { out: out.w, err: err.w } });
    try {
      console.log('hello', 'world');
      console.error('bad thing');
    } finally { restore(); }
    const rec = JSON.parse(out.lines[0]!);
    expect(rec).toMatchObject({ level: 'info', component: 'betazen-api', nodeId: 'n1', msg: 'hello world' });
    expect(typeof rec.ts).toBe('string');
    expect(JSON.parse(err.lines[0]!).level).toBe('error');
  });

  it('honours the minimum level and restores console', () => {
    const out = sink(); const err = sink();
    const before = console.log;
    const restore = installJsonConsole({ component: 'c', nodeId: 'n', level: 'warn', stream: { out: out.w, err: err.w } });
    console.log('dropped'); console.warn('kept');
    restore();
    expect(console.log).toBe(before);
    expect(out.lines).toHaveLength(0);
    expect(err.lines).toHaveLength(1);
  });

  it('is a no-op under NODE_ENV=test without a stream', () => {
    const before = console.log;
    const restore = installJsonConsole({ component: 'c', nodeId: 'n' });
    expect(console.log).toBe(before);
    restore();
  });

  it('redacts secrets in text and structured fields', () => {
    const t = redactText('Authorization: Bearer abcdef0123456789abcdef password=hunter2');
    expect(t).not.toContain('abcdef0123456789abcdef');
    expect(t).not.toContain('hunter2');
    const f = redactFields({ password: 'x', nested: { apiKey: 'y', ok: 'fine' } }) as Record<string, any>;
    expect(f.password).not.toBe('x');
    expect(f.nested.apiKey).not.toBe('y');
    expect(f.nested.ok).toBe('fine');
  });

  it('caps very long lines', () => {
    expect(redactText('a'.repeat(MAX_LINE * 2)).length).toBeLessThanOrEqual(MAX_LINE + 64);
  });
});
