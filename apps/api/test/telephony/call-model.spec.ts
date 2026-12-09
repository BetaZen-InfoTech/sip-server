import { CallSettingsInput, DtmfInput, OriginateInput, isFinal, reasonFromCause, transition, type CallEventName, type CallState } from '../../src/telephony/call-model';

describe('call state machine', () => {
  const happy: [CallState, CallEventName, CallState][] = [
    ['created', 'routed', 'routing'],
    ['routing', 'ringing', 'ringing'],
    ['ringing', 'answered', 'answered'],
    ['answered', 'bridged', 'active'],
    ['active', 'hold', 'held'],
    ['held', 'unhold', 'active'],
    ['active', 'transfer_start', 'transferring'],
    ['transferring', 'transfer_done', 'active'],
    ['transferring', 'transfer_failed', 'active'],
    ['active', 'conference', 'conference'],
    ['conference', 'conference_end', 'active'],
    ['active', 'end', 'completed'],
    ['ringing', 'cancel', 'canceled'],
    ['routing', 'fail', 'failed'],
  ];
  it.each(happy)('%s + %s -> %s', (from, ev, to) => expect(transition(from, ev)).toBe(to));

  it('final states accept nothing', () => {
    const events: CallEventName[] = ['routed', 'ringing', 'answered', 'bridged', 'hold', 'unhold', 'transfer_start', 'transfer_done', 'transfer_failed', 'conference', 'conference_end', 'end', 'fail', 'cancel'];
    for (const s of ['completed', 'failed', 'canceled'] as const) {
      expect(isFinal(s)).toBe(true);
      for (const e of events) expect(transition(s, e)).toBeNull();
    }
  });
  it('rejects impossible moves', () => {
    expect(transition('created', 'hold')).toBeNull();
    expect(transition('ringing', 'hold')).toBeNull();
    expect(transition('active', 'cancel')).toBeNull();
    expect(transition('answered', 'unhold')).toBeNull();
  });
  it('maps causes', () => {
    expect(reasonFromCause(17)).toBe('busy');
    expect(reasonFromCause(19)).toBe('no_answer');
    expect(reasonFromCause(34)).toBe('congestion');
    expect(reasonFromCause(21)).toBe('rejected');
    expect(reasonFromCause(16)).toBe('normal');
    expect(reasonFromCause(99)).toBe('failed');
  });
  it('validates request bodies', () => {
    expect(DtmfInput.safeParse({ digits: '12#*A' }).success).toBe(true);
    expect(DtmfInput.safeParse({ digits: '12x' }).success).toBe(false);
    expect(DtmfInput.safeParse({ digits: '1'.repeat(33) }).success).toBe(false);
    const id = '11111111-1111-4111-8111-111111111111';
    expect(OriginateInput.safeParse({ endpointId: id, destination: '1002' }).success).toBe(true);
    expect(OriginateInput.safeParse({ endpointId: id, destination: '+919876543210' }).success).toBe(true);
    expect(OriginateInput.safeParse({ endpointId: id, destination: '12' }).success).toBe(false);
    expect(OriginateInput.safeParse({ endpointId: id, destination: '1002;x' }).success).toBe(false);
    expect(CallSettingsInput.safeParse({ cpsPerTrunk: 0 }).success).toBe(false);
    expect(CallSettingsInput.safeParse({ extra: 1 }).success).toBe(false);
  });
});
