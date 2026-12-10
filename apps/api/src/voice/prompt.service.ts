import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pcm16 } from '../ai/contracts';
import { DspError, encodeWav, fromLittleEndian, parseWav, resample, toLittleEndian } from '../ai/media/dsp';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { LANG_RE, type Actor, type PromptOwner, type PromptStore } from './contracts';
import { VoiceError } from './errors';
import { PROMPT_KEY_RE } from './ivr-model';

/**
 * IVR and AI-agent prompts (ADR-37): content-addressed raw signed-16-bit little-endian 16 kHz mono
 * files (`.sln16`) under one directory that Asterisk can read through the `bz-prompts` sound
 * symlink. Files are immutable (their name is their SHA-256), so a pinned flow version keeps
 * working after the prompt row is edited.
 */

export const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
export const MAX_PROMPT_SECONDS = 120;
export const MAX_TTS_CHARS = 1000;
export const MAX_PROMPTS_PER_OWNER = 300;
export const PROMPT_RATE = 16_000;
const GC_AGE_MS = 7 * 86_400_000;

export interface PromptDoc {
  _id: string;
  owner_kind: 'ivr_flow' | 'ai_agent';
  owner_id: string;
  key: string;
  lang: string;
  text: string | null;
  source: 'upload' | 'tts' | null;
  sha256: string | null;
  duration_ms: number | null;
  tts?: { provider_id: string; voice: string | null; model: string | null };
  created_at: Date;
  updated_at: Date;
}

export interface PromptView {
  id: string;
  ownerKind: 'ivr_flow' | 'ai_agent';
  ownerId: string;
  key: string;
  lang: string;
  text: string | null;
  source: 'upload' | 'tts' | null;
  hasAudio: boolean;
  durationMs: number | null;
  sha256: string | null;
  tts: { providerId: string; voice: string | null; model: string | null } | null;
  updatedAt: string;
}

export const promptView = (p: PromptDoc): PromptView => ({
  id: p._id,
  ownerKind: p.owner_kind,
  ownerId: p.owner_id,
  key: p.key,
  lang: p.lang,
  text: p.text,
  source: p.source,
  hasAudio: p.sha256 !== null,
  durationMs: p.duration_ms,
  sha256: p.sha256,
  tts: p.tts ? { providerId: p.tts.provider_id, voice: p.tts.voice, model: p.tts.model } : null,
  updatedAt: p.updated_at.toISOString(),
});

export type Synthesizer = (req: { providerId: string; text: string; lang: string; voice?: string; model?: string; appId?: string | null }, actor: Actor) => Promise<Pcm16>;

const SHA_RE = /^[0-9a-f]{64}$/;

export class PromptService implements PromptStore {
  private synth: Synthesizer | null = null;
  private gcTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    readonly root: string,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  private col() {
    return this.store.col<PromptDoc>('voice_prompts');
  }

  useSynthesizer(fn: Synthesizer): void {
    this.synth = fn;
  }

  // ------------------------------------------------------------------------ files

  private dirOf(sha: string): string {
    return join(this.root, sha.slice(0, 2));
  }
  private fileOf(sha: string): string {
    return join(this.dirOf(sha), `${sha}.sln16`);
  }
  mediaUri(sha256: string): string {
    if (!SHA_RE.test(sha256)) throw new VoiceError('validation_failed', 'invalid prompt hash');
    return `sound:bz-prompts/${sha256.slice(0, 2)}/${sha256}`;
  }

  /** Writes 16 kHz mono samples as an immutable asset. Returns the hash and duration. Same content = same file. */
  async writeAsset(samples16k: Int16Array): Promise<{ sha256: string; durationMs: number }> {
    const bytes = toLittleEndian(samples16k);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const durationMs = Math.round((samples16k.length / PROMPT_RATE) * 1000);
    const dir = this.dirOf(sha256);
    const target = this.fileOf(sha256);
    // The service umask is 0077: the modes are set explicitly so Asterisk (group) can read the files.
    await mkdir(this.root, { recursive: true, mode: 0o2750 });
    await mkdir(dir, { recursive: true, mode: 0o2750 });
    await chmod(dir, 0o2750).catch(() => undefined);
    const existing = await stat(target).catch(() => null);
    // The file name is its hash: reuse an existing file only when its content really matches.
    if (existing?.size === bytes.length && createHash('sha256').update(await readFile(target).catch(() => Buffer.alloc(0))).digest('hex') === sha256) return { sha256, durationMs };
    const tmp = join(dir, `.tmp-${randomBytes(6).toString('hex')}`);
    const fh = await open(tmp, 'wx', 0o640);
    try {
      await fh.writeFile(bytes);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, target);
    await chmod(target, 0o640).catch(() => undefined);
    return { sha256, durationMs };
  }

  async assetExists(sha256: string): Promise<boolean> {
    if (!SHA_RE.test(sha256)) return false;
    const s = await stat(this.fileOf(sha256)).catch(() => null);
    return !!s && s.isFile() && s.size > 0 && s.size % 2 === 0;
  }

  /** Publish check: the file exists and its content still hashes to its name. */
  async verifyAsset(sha256: string): Promise<boolean> {
    if (!(await this.assetExists(sha256))) return false;
    const data = await readFile(this.fileOf(sha256)).catch(() => null);
    return !!data && createHash('sha256').update(data).digest('hex') === sha256;
  }

  // ------------------------------------------------------------------------ rows

  private async scopeOf(owner: PromptOwner): Promise<string | null> {
    const row = await this.store.col<{ _id: string; app_id: string | null }>(owner.kind === 'ivr_flow' ? 'ivr_flows' : 'ai_agents').findOne({ _id: owner.id });
    if (!row) throw new VoiceError('not_found', 'the owner of this prompt does not exist');
    return row.app_id;
  }

  async list(f: { ownerKind?: string; ownerId?: string } = {}): Promise<PromptView[]> {
    const q: Record<string, unknown> = {};
    if (f.ownerKind) q.owner_kind = f.ownerKind;
    if (f.ownerId) q.owner_id = f.ownerId;
    return (await this.col().find(q, { sort: { key: 1, lang: 1 }, limit: 1000 }).toArray()).map(promptView);
  }

  async get(id: string): Promise<PromptDoc> {
    const p = await this.col().findOne({ _id: id });
    if (!p) throw new VoiceError('not_found', 'prompt not found');
    return p;
  }

  private checkKeyLang(key: string, lang: string): void {
    if (!PROMPT_KEY_RE.test(key)) throw new VoiceError('validation_failed', 'a prompt key starts with a letter and has at most 40 lowercase letters, digits or _');
    if (!LANG_RE.test(lang)) throw new VoiceError('validation_failed', 'the language must look like en, hi or en-IN');
  }

  async create(i: { ownerKind: 'ivr_flow' | 'ai_agent'; ownerId: string; key: string; lang: string; text?: string | null }, actor: Actor, meta: { ip?: string | null; requestId?: string | null } = {}): Promise<PromptView> {
    this.checkKeyLang(i.key, i.lang);
    if (i.text && i.text.length > MAX_TTS_CHARS) throw new VoiceError('validation_failed', `the text is limited to ${MAX_TTS_CHARS} characters`);
    await this.scopeOf({ kind: i.ownerKind, id: i.ownerId });
    if ((await this.col().countDocuments({ owner_kind: i.ownerKind, owner_id: i.ownerId })) >= MAX_PROMPTS_PER_OWNER) throw new VoiceError('limit_exceeded', `at most ${MAX_PROMPTS_PER_OWNER} prompts per flow or agent`);
    const t = this.now();
    const doc: PromptDoc = { _id: randomUUID(), owner_kind: i.ownerKind, owner_id: i.ownerId, key: i.key, lang: i.lang, text: i.text ?? null, source: null, sha256: null, duration_ms: null, created_at: t, updated_at: t };
    try {
      await this.col().insertOne(doc);
    } catch (e) {
      if ((e as { code?: number }).code === 11000) throw new VoiceError('conflict', 'this prompt already exists for this language');
      throw e;
    }
    await this.audit.append({ actorType: actor.type === 'application' ? 'application' : 'owner', actorId: actor.id, action: 'ivr.prompt.created', targetType: 'voice_prompt', targetId: doc._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { owner: i.ownerKind, ownerId: i.ownerId, promptKey: i.key, lang: i.lang } });
    return promptView(doc);
  }

  async setText(id: string, text: string, actor: Actor): Promise<PromptView> {
    if (text.length > MAX_TTS_CHARS) throw new VoiceError('validation_failed', `the text is limited to ${MAX_TTS_CHARS} characters`);
    const p = await this.get(id);
    await this.col().updateOne({ _id: id }, { $set: { text, updated_at: this.now() } });
    await this.audit.append({ actorType: actor.type === 'application' ? 'application' : 'owner', actorId: actor.id, action: 'ivr.prompt.text_set', targetType: 'voice_prompt', targetId: id, result: 'success', details: { promptKey: p.key, lang: p.lang } });
    return promptView(await this.get(id));
  }

  async remove(id: string, actor: Actor): Promise<void> {
    const p = await this.get(id);
    await this.col().deleteOne({ _id: id });
    await this.audit.append({ actorType: actor.type === 'application' ? 'application' : 'owner', actorId: actor.id, action: 'ivr.prompt.deleted', targetType: 'voice_prompt', targetId: id, result: 'success', details: { promptKey: p.key, lang: p.lang } });
  }

  // ------------------------------------------------------------------------ upload, TTS, preview

  /** WAV bytes (already size-limited by the HTTP layer) become an immutable 16 kHz asset. The original bytes never reach Asterisk. */
  async uploadAudio(id: string, wav: Buffer, actor: Actor, meta: { ip?: string | null; requestId?: string | null } = {}): Promise<PromptView> {
    if (wav.length > MAX_UPLOAD_BYTES) throw new VoiceError('payload_too_large', `the audio file is limited to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
    const p = await this.get(id);
    let samples: Int16Array;
    try {
      const w = parseWav(wav);
      if (w.durationMs > MAX_PROMPT_SECONDS * 1000) throw new VoiceError('audio_invalid', `the audio is longer than ${MAX_PROMPT_SECONDS} seconds`);
      if (w.durationMs < 50) throw new VoiceError('audio_invalid', 'the audio is empty');
      samples = w.sampleRate === PROMPT_RATE ? w.samples : resample(w.samples, w.sampleRate, PROMPT_RATE);
    } catch (e) {
      if (e instanceof DspError) throw new VoiceError('audio_invalid', e.message);
      throw e;
    }
    const a = await this.writeAsset(samples);
    await this.col().updateOne({ _id: id }, { $set: { source: 'upload', sha256: a.sha256, duration_ms: a.durationMs, updated_at: this.now() }, $unset: { tts: '' } });
    await this.audit.append({ actorType: actor.type === 'application' ? 'application' : 'owner', actorId: actor.id, action: 'ivr.prompt.uploaded', targetType: 'voice_prompt', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { promptKey: p.key, lang: p.lang, durationMs: a.durationMs, sha256: a.sha256 } });
    return promptView(await this.get(id));
  }

  private async allowedProvider(ownerScope: string | null, providerId: string): Promise<void> {
    if (ownerScope === null) return;
    const pol = await this.store.col<{ _id: string; enabled: boolean; allowed_provider_ids: string[] }>('app_ai_policies').findOne({ _id: ownerScope });
    if (!pol?.enabled || !pol.allowed_provider_ids.includes(providerId)) throw new VoiceError('target_not_allowed', 'this application may not use this AI provider');
  }

  private async runSynth(req: { providerId: string; text: string; lang: string; voice?: string; model?: string; appId: string | null }, actor: Actor): Promise<Pcm16> {
    if (!this.synth) throw new VoiceError('provider_key_missing', 'text-to-speech is not available: add an AI provider key in AI providers');
    try {
      return await this.synth(req, actor);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (e instanceof VoiceError) throw e;
      if (code === 'provider_key_missing' || code === 'provider_disabled') throw new VoiceError('provider_key_missing', e instanceof Error ? e.message : 'provider key missing');
      if (code === 'provider_not_allowed' || code === 'capability_not_supported') throw new VoiceError('target_not_allowed', e instanceof Error ? e.message : 'provider not allowed');
      if (code === 'not_found' || code === 'validation_failed') throw new VoiceError('validation_failed', e instanceof Error ? e.message : 'invalid request');
      throw new VoiceError('provider_error', e instanceof Error ? e.message.slice(0, 300) : 'provider error', { code: code ?? 'unknown' });
    }
  }

  private async pcmToAsset(pcm: Pcm16): Promise<{ sha256: string; durationMs: number }> {
    const s = pcm.sampleRate === PROMPT_RATE ? pcm.samples : resample(pcm.samples, pcm.sampleRate, PROMPT_RATE);
    if (s.length / PROMPT_RATE > MAX_PROMPT_SECONDS) throw new VoiceError('audio_invalid', `the speech is longer than ${MAX_PROMPT_SECONDS} seconds`);
    if (s.length < 800) throw new VoiceError('provider_error', 'the provider returned no audio', { code: 'bad_response' });
    return this.writeAsset(s);
  }

  /** Generates the stored text of a prompt with a TTS provider. 409 provider_key_missing = BLOCKED. */
  async synthesize(id: string, tts: { providerId: string; voice?: string; model?: string }, actor: Actor, meta: { ip?: string | null; requestId?: string | null } = {}): Promise<PromptView> {
    const p = await this.get(id);
    if (!p.text?.trim()) throw new VoiceError('validation_failed', 'write the text of this prompt first');
    const scope = await this.scopeOf({ kind: p.owner_kind, id: p.owner_id });
    await this.allowedProvider(scope, tts.providerId);
    const pcm = await this.runSynth({ providerId: tts.providerId, text: p.text, lang: p.lang, voice: tts.voice, model: tts.model, appId: scope }, actor);
    const a = await this.pcmToAsset(pcm);
    await this.col().updateOne(
      { _id: id },
      { $set: { source: 'tts', sha256: a.sha256, duration_ms: a.durationMs, tts: { provider_id: tts.providerId, voice: tts.voice ?? null, model: tts.model ?? null }, updated_at: this.now() } },
    );
    await this.audit.append({ actorType: actor.type === 'application' ? 'application' : 'owner', actorId: actor.id, action: 'ivr.prompt.synthesized', targetType: 'voice_prompt', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { promptKey: p.key, lang: p.lang, providerId: tts.providerId, durationMs: a.durationMs } });
    return promptView(await this.get(id));
  }

  /** PromptStore: create or update the prompt row, synthesize it and store the asset (used when an agent or app flow is published). */
  async synthesizeText(owner: PromptOwner, key: string, lang: string, text: string, tts: { providerId: string; voice?: string; model?: string }, actor: Actor): Promise<{ sha256: string; durationMs: number }> {
    this.checkKeyLang(key, lang);
    if (!text.trim() || text.length > MAX_TTS_CHARS) throw new VoiceError('validation_failed', `the text must have 1 to ${MAX_TTS_CHARS} characters`);
    const scope = await this.scopeOf(owner);
    await this.allowedProvider(scope, tts.providerId);
    const existing = await this.col().findOne({ owner_kind: owner.kind, owner_id: owner.id, key, lang });
    // Same text and same voice as the stored audio: nothing to generate.
    if (existing?.sha256 && existing.source === 'tts' && existing.text === text && existing.tts?.provider_id === tts.providerId && (existing.tts.voice ?? null) === (tts.voice ?? null) && (await this.assetExists(existing.sha256))) {
      return { sha256: existing.sha256, durationMs: existing.duration_ms ?? 0 };
    }
    const pcm = await this.runSynth({ providerId: tts.providerId, text, lang, voice: tts.voice, model: tts.model, appId: scope }, actor);
    const a = await this.pcmToAsset(pcm);
    const t = this.now();
    await this.col().updateOne(
      { owner_kind: owner.kind, owner_id: owner.id, key, lang },
      {
        $set: { text, source: 'tts', sha256: a.sha256, duration_ms: a.durationMs, tts: { provider_id: tts.providerId, voice: tts.voice ?? null, model: tts.model ?? null }, updated_at: t },
        $setOnInsert: { _id: randomUUID(), owner_kind: owner.kind, owner_id: owner.id, key, lang, created_at: t },
      },
      { upsert: true },
    );
    return a;
  }

  /** The preview of a prompt as a 16 kHz mono WAV (served with no-store and nosniff by the controller). */
  async previewWav(id: string): Promise<Buffer> {
    const p = await this.get(id);
    if (!p.sha256) throw new VoiceError('not_found', 'this prompt has no audio yet');
    const data = await readFile(this.fileOf(p.sha256)).catch(() => null);
    if (!data) throw new VoiceError('not_found', 'the audio file is missing on the server');
    return encodeWav(fromLittleEndian(data), PROMPT_RATE);
  }

  /** key -> language -> sha for the prompts that have audio; `missing` lists the (key, lang) pairs that have none. */
  async manifest(owner: PromptOwner, keys: readonly string[], langs: readonly string[]) {
    const rows = await this.col()
      .find({ owner_kind: owner.kind, owner_id: owner.id, key: { $in: [...keys] }, lang: { $in: [...langs] } })
      .toArray();
    const manifest: Record<string, Record<string, string>> = {};
    for (const r of rows) if (r.sha256) (manifest[r.key] ??= {})[r.lang] = r.sha256;
    const missing: { key: string; lang: string }[] = [];
    for (const key of keys) for (const lang of langs) if (!manifest[key]?.[lang]) missing.push({ key, lang });
    return { manifest, missing };
  }

  // ------------------------------------------------------------------------ garbage collection

  /** Deletes files older than 7 days that no prompt row, flow version or agent version references. */
  async gc(): Promise<{ deleted: number; kept: number }> {
    const referenced = new Set<string>();
    for (const r of await this.col().find({ sha256: { $ne: null } }, { projection: { sha256: 1 } }).toArray()) if (r.sha256) referenced.add(r.sha256);
    for (const colName of ['ivr_versions', 'ai_agent_versions'] as const) {
      const cur = this.store.col<{ prompts?: Record<string, Record<string, string>> }>(colName).find({}, { projection: { prompts: 1 } });
      for await (const v of cur) for (const byLang of Object.values(v.prompts ?? {})) for (const sha of Object.values(byLang)) referenced.add(sha);
    }
    let deleted = 0;
    let kept = 0;
    const dirs = await readdir(this.root).catch(() => [] as string[]);
    const cutoff = this.now().getTime() - GC_AGE_MS;
    for (const d of dirs) {
      if (!/^[0-9a-f]{2}$/.test(d)) continue;
      for (const f of await readdir(join(this.root, d)).catch(() => [] as string[])) {
        const m = /^([0-9a-f]{64})\.sln16$/.exec(f);
        const full = join(this.root, d, f);
        const st = await stat(full).catch(() => null);
        if (!st) continue;
        if (!m) {
          // Leftover temporary file of a crashed write.
          if (f.startsWith('.tmp-') && st.mtimeMs < cutoff) await rm(full, { force: true }).catch(() => undefined);
          continue;
        }
        if (referenced.has(m[1]!) || st.mtimeMs >= cutoff) kept++;
        else {
          await rm(full, { force: true }).then(() => deleted++, (e) => this.log('warn', `prompt gc: ${String(e)}`));
        }
      }
    }
    return { deleted, kept };
  }

  start(): void {
    if (this.gcTimer) return;
    void this.gc().catch((e) => this.log('warn', `prompt gc: ${String(e)}`));
    this.gcTimer = setInterval(() => void this.gc().catch((e) => this.log('warn', `prompt gc: ${String(e)}`)), 86_400_000);
    this.gcTimer.unref();
  }
  stop(): void {
    if (this.gcTimer) clearInterval(this.gcTimer);
    this.gcTimer = null;
  }
}
