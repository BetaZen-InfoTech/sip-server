import { ApnsClient } from '../../src/rtc/push/apns';
import { apnsVoipTopic, pushMetaId, type ApnsCredential } from '../../src/rtc/push/push-model';

const cred: ApnsCredential = { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', environment: 'sandbox', privateKeyPem: 'unused: the topic check runs before signing' };
const msg = { type: 'bz.incoming_call' } as never;

describe('APNs VoIP topic', () => {
  it('is the bundle id with .voip', () => {
    expect(apnsVoipTopic('com.example.app')).toBe('com.example.app.voip');
  });
  it('derives the settings row id of an application', () => {
    expect(pushMetaId('AB-12')).toBe('push.ab_12');
  });
  it('refuses to send to a device registered with another topic and sends nothing', async () => {
    const c = new ApnsClient(() => new Date(), { timeoutMs: 50 });
    const r = await c.send('app1', cred, { deviceId: 'd1', token: 'a'.repeat(64), environment: 'sandbox', topic: 'com.old.bundle.voip' }, msg, 30);
    expect(r).toMatchObject({ deviceId: 'd1', ok: false, status: null, error: 'topic_mismatch', tokenInvalid: false });
  });
  it('does not treat a null stored topic as a mismatch', async () => {
    const c = new ApnsClient(() => new Date(), { timeoutMs: 50, sandboxUrl: 'https://127.0.0.1:1' });
    const r = await c.send('app1', cred, { deviceId: 'd1', token: 'a'.repeat(64), environment: 'sandbox', topic: null }, msg, 30).catch(() => ({ error: 'threw' }));
    expect((r as { error?: string }).error).not.toBe('topic_mismatch');
  });
});
