import { DIFF_LIMITS, diffText, editScript, parseUnified } from '../../src/config-center/diff';

const lines = (n: number, f = (i: number) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i)).join('\n');

describe('line diff', () => {
  it('finds the changed line with 3 lines of context', () => {
    const a = lines(20);
    const b = lines(20, (i) => (i === 10 ? 'changed' : `line ${i}`));
    const d = diffText('f', a, b);
    expect(d.hunks).toHaveLength(1);
    const h = d.hunks[0]!;
    expect(h.lines.filter((l) => l.op === '-').map((l) => l.text)).toEqual(['line 10']);
    expect(h.lines.filter((l) => l.op === '+').map((l) => l.text)).toEqual(['changed']);
    expect(h.lines.filter((l) => l.op === ' ')).toHaveLength(6);
    expect(h.oldStart).toBe(8);
    expect(h.newStart).toBe(8);
    expect(d.truncated).toBe(false);
  });

  it('reproduces both texts from the edit script', () => {
    const a = 'a\nb\nc\nd\ne\nf\ng';
    const b = 'a\nc\nd\nX\ne\nf\ng\nh';
    const { script } = editScript(a, b);
    expect(script.filter((l) => l.op !== '-').map((l) => l.text).join('\n')).toBe(b);
    expect(script.filter((l) => l.op !== '+').map((l) => l.text).join('\n')).toBe(a);
  });

  it('handles identical, empty and fully different texts', () => {
    expect(diffText('f', 'same\n', 'same\n').hunks).toHaveLength(0);
    expect(diffText('f', '', 'new\n').hunks[0]!.lines).toEqual([{ op: '+', text: 'new' }]);
    const d = diffText('f', 'a\nb', 'c\nd');
    expect(d.hunks[0]!.lines.map((l) => l.op).join('')).toBe('--++');
  });

  it('splits far-apart changes into separate hunks', () => {
    const a = lines(60);
    const b = lines(60, (i) => (i === 5 || i === 50 ? 'x' : `line ${i}`));
    expect(diffText('f', a, b).hunks).toHaveLength(2);
  });

  it('caps hunk size and flags truncation', () => {
    const a = lines(3000);
    const b = lines(3000, (i) => `other ${i}`);
    const d = diffText('f', a, b);
    expect(d.truncated).toBe(true);
    expect(d.hunks.reduce((n, h) => n + h.lines.length, 0)).toBeLessThanOrEqual(DIFF_LIMITS.maxHunkLines);
  });

  it('parses a unified diff preview', () => {
    const d = parseUnified('f', ['--- a', '+++ b', '@@ -1,2 +1,2 @@', ' keep', '-old', '+new'], false);
    expect(d.hunks[0]).toMatchObject({ oldStart: 1, newStart: 1 });
    expect(d.hunks[0]!.lines).toEqual([{ op: ' ', text: 'keep' }, { op: '-', text: 'old' }, { op: '+', text: 'new' }]);
  });
});
