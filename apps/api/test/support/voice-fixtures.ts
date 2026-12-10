/** Test helpers for the voice layer: WAV builders and a small IVR service rig. */
export function wav(o: { rate?: number; seconds?: number; channels?: number; bits?: 8 | 16 | 24 | 32; float?: boolean; freq?: number } = {}): Buffer {
  const rate = o.rate ?? 16000;
  const seconds = o.seconds ?? 0.5;
  const channels = o.channels ?? 1;
  const bits = o.bits ?? 16;
  const float = o.float ?? false;
  const frames = Math.round(rate * seconds);
  const bytes = bits / 8;
  const data = Buffer.alloc(frames * channels * bytes);
  for (let i = 0; i < frames; i++) {
    const v = Math.sin((2 * Math.PI * (o.freq ?? 440) * i) / rate) * 0.5;
    for (let c = 0; c < channels; c++) {
      const at = (i * channels + c) * bytes;
      if (float) data.writeFloatLE(v, at);
      else if (bits === 8) data.writeUInt8(Math.round(v * 127 + 128), at);
      else if (bits === 16) data.writeInt16LE(Math.round(v * 32767), at);
      else if (bits === 24) data.writeIntLE(Math.round(v * 8388607), at, 3);
      else data.writeInt32LE(Math.round(v * 2147483647), at);
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(float ? 3 : 1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * bytes, 28);
  h.writeUInt16LE(channels * bytes, 32);
  h.writeUInt16LE(bits, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

import type { AppContext } from '../../src/app-context';
import { OWNER_SCOPE } from '../../src/voice/ivr.service';

export const VOICE_ACTOR = { type: 'owner' as const, id: 'owner-1', appId: null };

/** Creates a flow with a one-prompt greeting that has audio, and publishes it. */
export async function publishedFlow(ctx: AppContext, o: { name?: string; graph?: (g: Record<string, unknown>) => Record<string, unknown>; extraPrompts?: string[] } = {}): Promise<{ id: string; version: number }> {
  const { ivr, prompts } = ctx.voice;
  const f = await ivr.create(OWNER_SCOPE, { name: o.name ?? `Flow ${Math.random().toString(36).slice(2, 8)}`, languages: ['en'], defaultLanguage: 'en' }, VOICE_ACTOR);
  let rev = f.draftRev;
  if (o.graph) rev = (await ivr.saveDraft(f.id, OWNER_SCOPE, o.graph(structuredClone(f.graph) as Record<string, unknown>), rev, VOICE_ACTOR)).draftRev;
  let i = 0;
  for (const key of ['welcome', ...(o.extraPrompts ?? [])]) {
    const p = await prompts.create({ ownerKind: 'ivr_flow', ownerId: f.id, key, lang: 'en' }, VOICE_ACTOR);
    await prompts.uploadAudio(p.id, wav({ freq: 300 + 40 * i++ + Math.floor(Math.random() * 20) }), VOICE_ACTOR);
  }
  const v = await ivr.publish(f.id, OWNER_SCOPE, { draftRev: rev, stepUpFresh: true }, VOICE_ACTOR);
  return { id: f.id, version: v.version };
}
