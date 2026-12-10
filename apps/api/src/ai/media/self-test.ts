import { randomUUID } from 'node:crypto';
import { seg, type AriClient } from '../../telephony/ari-client';
import type { MediaHost } from './media-host';

export interface MediaSelfTestResult {
  at: string;
  ok: boolean;
  byteOrder: 'be' | 'le' | null;
  latencyMs: number | null;
  toneRatio: number;
  error: string | null;
}

export interface SelfTestOptions {
  ari: AriClient;
  host: MediaHost;
  app: string;
  settings: { portMin: number; portMax: number; byteOrder: 'be' | 'le' | 'auto'; leadMs: number };
  now: () => Date;
  /** Waits for the engine's answer (ms). */
  timeoutMs?: number;
}

/**
 * Live verification of ADR-30 without a provider or a call: two External Media channels in one bridge
 * are wired to two engine sockets; a 1 kHz tone goes in on one and must come out of the other. The
 * byte order that decodes the tone is the one to store. Always cleans up.
 */
export async function runMediaSelfTest(o: SelfTestOptions): Promise<MediaSelfTestResult> {
  const id = randomUUID();
  const key = `selftest-${id}`;
  const bridgeId = `bz-selftest-${id}`;
  const ch = [`bz-st-${id}-1`, `bz-st-${id}-2`];
  const done = (ok: boolean, p: Partial<MediaSelfTestResult>): MediaSelfTestResult => ({ at: o.now().toISOString(), ok, byteOrder: null, latencyMs: null, toneRatio: 0, error: null, ...p });
  if (!o.host.ready()) return done(false, { error: 'the media engine is not running' });
  const order = o.settings.byteOrder === 'le' ? 'le' : 'be';
  let result: MediaSelfTestResult | null = null;
  let waiter: ((r: MediaSelfTestResult) => void) | null = null;
  const handler = (m: { t: string } & Record<string, unknown>) => {
    if (m.t === 'selftest') {
      result = done(m.ok === true, { byteOrder: (m.byteOrder as 'be' | 'le' | null) ?? null, toneRatio: Number(m.toneRatio ?? 0), latencyMs: (m.latencyMs as number | null) ?? null, error: (m.error as string | undefined) ?? null });
      waiter?.(result);
    }
  };
  let bridgeMade = false;
  try {
    const ports = await o.host.open(key, 2, { portMin: o.settings.portMin, portMax: o.settings.portMax, byteOrder: order, leadMs: o.settings.leadMs }, handler as never);
    await o.ari.request('POST', '/bridges', { type: 'mixing', bridgeId, name: bridgeId });
    bridgeMade = true;
    const asterisk: { addr: string; port: number }[] = [];
    for (let i = 0; i < 2; i++) {
      await o.ari.request('POST', '/channels/externalMedia', { app: o.app, external_host: `127.0.0.1:${ports[i]}`, format: 'slin16', channelId: ch[i], encapsulation: 'rtp', transport: 'udp', connection_type: 'client', direction: 'both' });
      const [a, p] = await Promise.all(['UNICASTRTP_LOCAL_ADDRESS', 'UNICASTRTP_LOCAL_PORT'].map((v) => o.ari.request<{ value?: string }>('GET', `/channels/${seg(ch[i]!)}/variable`, { variable: v }).then((r) => r?.value ?? '').catch(() => '')));
      asterisk.push({ addr: a === '' || a === '0.0.0.0' ? '127.0.0.1' : a!, port: Number(p) || 0 });
    }
    o.host.bind(key, asterisk);
    await o.ari.request('POST', `/bridges/${seg(bridgeId)}/addChannel`, { channel: ch.join(',') });
    const wait = new Promise<MediaSelfTestResult>((resolve) => {
      waiter = resolve;
    });
    o.host.selfTest(key, order);
    const r = await Promise.race([wait, new Promise<MediaSelfTestResult>((resolve) => setTimeout(() => resolve(done(false, { error: 'the engine did not answer in time' })), o.timeoutMs ?? 6000))]);
    return r;
  } catch (e) {
    return done(false, { error: e instanceof Error ? e.message.slice(0, 200) : 'self-test failed' });
  } finally {
    void result;
    for (const c of ch) await o.ari.hangup(c).catch(() => undefined);
    if (bridgeMade) await o.ari.request('DELETE', `/bridges/${seg(bridgeId)}`).catch(() => undefined);
    await o.host.close(key).catch(() => undefined);
  }
}
