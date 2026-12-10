import { redactResponse } from '../../src/public-api/idempotency';

describe('redactResponse', () => {
  it('nulls the SIP password and flags the replay', () => {
    const r = redactResponse({ id: 'v1', sip: { username: 'u', password: 'hunter2-secret' } });
    expect(r.redacted).toBe(true);
    expect(r.body).toEqual({ id: 'v1', sip: { username: 'u', password: null } });
    expect(JSON.stringify(r.body)).not.toContain('hunter2');
  });

  it('leaves other bodies untouched', () => {
    expect(redactResponse({ id: 'x' })).toEqual({ body: { id: 'x' }, redacted: false });
    expect(redactResponse(null)).toEqual({ body: null, redacted: false });
    expect(redactResponse({ sip: { password: null } }).redacted).toBe(false);
  });

  it('does not mutate its input', () => {
    const input = { sip: { password: 'p' } };
    redactResponse(input);
    expect(input.sip.password).toBe('p');
  });
});
