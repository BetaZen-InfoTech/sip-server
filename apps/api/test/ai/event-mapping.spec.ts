import { CallEventRouter } from '../../src/events/call-event-router';
import type { CallEventDoc, CallSessionDoc } from '../../src/telephony/call-model';

describe('Phase 10 call events map to application events', () => {
  const router = new CallEventRouter(null as never, null as never, null as never);
  const session = { _id: 's1', direction: 'inbound', legs: [], end_reason: null, answered_at: null } as unknown as CallSessionDoc;
  const ev = (type: string, data: Record<string, unknown>, seq = 7) => ({ seq, type, leg_id: null, data }) as unknown as CallEventDoc;

  it('maps the AI and translation lifecycle with a per-event dedupe key', () => {
    const [a] = router.map(session, ev('ai_started', { aiSessionId: 'x', agentId: 'ag', agentVersion: 3 }));
    expect(a).toMatchObject({ type: 'ai.started', dedupeKey: 's1:7', extra: { aiSessionId: 'x', agentId: 'ag', agentVersion: 3 } });
    expect(router.map(session, ev('translation_ended', { translationSessionId: 't', endReason: 'hangup' }))[0]).toMatchObject({ type: 'translation.completed' });
    expect(router.map(session, ev('translation_started', { translationSessionId: 't' }))[0]?.type).toBe('translation.started');
    expect(router.map(session, ev('ai_ended', { aiSessionId: 'x' }))[0]?.type).toBe('ai.completed');
  });

  it('transcript and summary events carry ids and flags but never text', () => {
    const t = router.map(session, ev('transcript_ready', { transcriptId: 'tr', source: 'live', segmentCount: 4, text: 'secret words' }))[0]!;
    expect(t.type).toBe('transcript.ready');
    expect(JSON.stringify(t)).not.toContain('secret words');
    expect(t.extra).toMatchObject({ transcriptId: 'tr', aiGenerated: true, segmentCount: 4 });
    const s = router.map(session, ev('summary_ready', { summaryId: 'su', transcriptId: 'tr', text: 'summary text' }))[0]!;
    expect(s.type).toBe('summary.ready');
    expect(JSON.stringify(s)).not.toContain('summary text');
  });

  it('unknown event types stay unmapped', () => {
    expect(router.map(session, ev('something_else', {}))).toEqual([]);
  });
});
