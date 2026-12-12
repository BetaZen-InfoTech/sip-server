import { liveTranscriptPolicy } from '../../src/ai/transcript-policy';
import { NullSegmentSink } from '../../src/ai/modes/mode-common';

describe('liveTranscriptPolicy', () => {
  const base = { mode: 'auto' as const, recordingConsent: null, appTranscriptsAllowed: null };
  it('stores only when the mode is auto and nothing forbids it', () => {
    expect(liveTranscriptPolicy(base)).toEqual({ store: true });
    expect(liveTranscriptPolicy({ ...base, recordingConsent: { required: true, announced: true } })).toEqual({ store: true });
    expect(liveTranscriptPolicy({ ...base, appTranscriptsAllowed: true })).toEqual({ store: true });
  });
  it('off and on-demand never store live text', () => {
    expect(liveTranscriptPolicy({ ...base, mode: 'off' })).toEqual({ store: false, reason: 'transcription_off' });
    expect(liveTranscriptPolicy({ ...base, mode: 'on_demand' })).toEqual({ store: false, reason: 'on_demand_only' });
  });
  it('requires an announced consent and the application permission', () => {
    expect(liveTranscriptPolicy({ ...base, recordingConsent: { required: true, announced: false } })).toEqual({ store: false, reason: 'consent_not_given' });
    expect(liveTranscriptPolicy({ ...base, appTranscriptsAllowed: false })).toEqual({ store: false, reason: 'app_policy' });
  });
  it('off wins over everything else', () => {
    expect(liveTranscriptPolicy({ mode: 'off', recordingConsent: { required: true, announced: false }, appTranscriptsAllowed: false })).toEqual({ store: false, reason: 'transcription_off' });
  });
});

describe('NullSegmentSink', () => {
  it('accepts segments and keeps nothing', async () => {
    const s = new NullSegmentSink();
    s.push({ text: 'secret words' } as never);
    expect(s.count).toBe(0);
    await expect(s.drain()).resolves.toBeUndefined();
  });
});
