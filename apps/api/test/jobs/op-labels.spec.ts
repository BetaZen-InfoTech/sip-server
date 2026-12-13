import { OP_SCHEMAS } from '../../src/agent/ops';
import { OP_LABELS, opCatalog, opLabel } from '../../src/jobs/op-labels';

describe('operation labels (UI-14)', () => {
  it('every operation of the agent registry has a human label and a category', () => {
    const missing = Object.keys(OP_SCHEMAS).filter((op) => !OP_LABELS[op]);
    expect(missing).toEqual([]);
  });
  it('no label names an operation the registry does not have', () => {
    const extra = Object.keys(OP_LABELS).filter((op) => !(op in OP_SCHEMAS));
    expect(extra).toEqual([]);
  });
  it('falls back to the raw name for an unknown operation', () => {
    expect(opLabel('x.y').label).toBe('x.y');
    expect(opCatalog(['backup.start', 'backup.start']).length).toBe(1);
  });
});
