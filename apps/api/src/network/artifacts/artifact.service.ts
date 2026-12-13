import { createHash, randomUUID } from 'node:crypto';
import type { Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import { NetError, type NetActor } from '../contracts';
import {
  CONTENT_TYPES,
  DEFAULT_TTL_MS,
  FILENAME_RE,
  MAX_ARTIFACT_BYTES,
  MAX_LIVE_ARTIFACTS,
  SECRET_TTL_MS,
  artifactView,
  type ArtifactDoc,
  type ArtifactFormat,
  type ArtifactKind,
  type ArtifactTarget,
  type ArtifactView,
} from './artifact-model';

export interface CreateArtifactInput {
  kind: ArtifactKind;
  format: ArtifactFormat;
  filename: string;
  title: string;
  target: ArtifactTarget;
  profile: { name: string; version: number };
  /** Non-secret content. */
  content?: string;
  /** Secret-bearing content with {{SECRET:name}} placeholders; `secrets` are stored in the vault. */
  template?: string;
  secrets?: Record<string, string>;
  ttlMs?: number;
  sourceHash?: string;
}

export interface DownloadResult {
  filename: string;
  contentType: string;
  body: Buffer;
  sha256: string;
}

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const SECRET_PLACEHOLDER = /\{\{SECRET:([A-Za-z0-9_]{1,40})\}\}/g;

/** Downloads Center storage (ADR-73): content with checksum and expiry; secret-bearing artifacts render once. */
export class ArtifactService {
  private timer: NodeJS.Timeout | null = null;
  private sweeping = false;

  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly sweepMs = 60_000,
  ) {}

  private col() {
    return this.store.col<ArtifactDoc>('generated_artifacts');
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), this.sweepMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async log(actor: NetActor | null, action: string, doc: Pick<ArtifactDoc, '_id' | 'kind' | 'filename' | 'sha256' | 'secret_bearing'>, extra: Record<string, unknown> = {}) {
    await this.audit.append({
      actorType: actor ? 'owner' : 'system',
      actorId: actor?.id ?? 'artifact-sweeper',
      action,
      result: 'success',
      ip: actor?.meta.ip,
      requestId: actor?.meta.requestId,
      targetType: 'generated_artifact',
      targetId: doc._id,
      details: { kind: doc.kind, filename: doc.filename, sha256: doc.sha256, secretBearing: doc.secret_bearing, ...extra },
    });
  }

  async create(input: CreateArtifactInput, actor: NetActor): Promise<ArtifactView> {
    if (!FILENAME_RE.test(input.filename)) throw new NetError('validation_failed', `unsafe file name ${input.filename}`);
    const secretBearing = input.template !== undefined;
    const text = secretBearing ? input.template! : input.content;
    if (typeof text !== 'string') throw new NetError('validation_failed', 'artifact has no content');
    if (Buffer.byteLength(text, 'utf8') > MAX_ARTIFACT_BYTES) throw new NetError('too_large', 'generated file is larger than 512 KB');
    if (!secretBearing && /\{\{SECRET:/.test(text)) throw new NetError('validation_failed', 'secret placeholder in a non-secret artifact');
    const id = randomUUID();
    const now = this.now();
    const ttl = input.ttlMs ?? (secretBearing ? SECRET_TTL_MS : DEFAULT_TTL_MS);
    const doc: ArtifactDoc = {
      _id: id,
      kind: input.kind,
      format: input.format,
      filename: input.filename,
      title: input.title.slice(0, 120),
      target: input.target,
      profile: input.profile,
      secret_bearing: secretBearing,
      content: secretBearing ? null : text,
      content_template: secretBearing ? text : null,
      secret_name: secretBearing ? `artifact:${id}` : null,
      sha256: secretBearing ? null : sha256(text),
      bytes: secretBearing ? null : Buffer.byteLength(text, 'utf8'),
      source_hash: input.sourceHash ?? sha256(text),
      created_by: actor.id,
      created_at: now,
      expires_at: new Date(now.getTime() + ttl),
      download_count: 0,
      last_downloaded_at: null,
      consumed_at: null,
    };
    if (secretBearing) {
      const wanted = new Set([...text.matchAll(SECRET_PLACEHOLDER)].map((m) => m[1]!));
      const have = input.secrets ?? {};
      for (const n of wanted) if (typeof have[n] !== 'string') throw new NetError('validation_failed', `secret ${n} missing`);
      await this.vault.put(doc.secret_name!, 'generated-artifact', JSON.stringify(have));
    }
    try {
      await this.col().insertOne(doc);
    } catch (err) {
      if (secretBearing) await this.vault.delete(doc.secret_name!).catch(() => undefined);
      throw err;
    }
    await this.log(actor, 'artifact.created', doc);
    await this.enforceLimit();
    return artifactView(doc);
  }

  /** Oldest non-secret artifacts go first when more than the limit is live. */
  private async enforceLimit(): Promise<void> {
    const total = await this.col().countDocuments({});
    if (total <= MAX_LIVE_ARTIFACTS) return;
    const extra = await this.col()
      .find({ secret_bearing: false }, { sort: { created_at: 1 }, limit: total - MAX_LIVE_ARTIFACTS, projection: { _id: 1 } })
      .toArray();
    if (extra.length) await this.col().deleteMany({ _id: { $in: extra.map((e) => e._id) } });
  }

  async list(filter: { kind?: string; targetId?: string; cursor?: string; limit?: number } = {}): Promise<{ items: ArtifactView[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100);
    const q: Record<string, unknown> = { expires_at: { $gt: this.now() } };
    if (filter.kind) q.kind = filter.kind;
    if (filter.targetId) q['target.id'] = filter.targetId;
    if (filter.cursor) {
      const [t, id] = filter.cursor.split('|');
      const d = new Date(t ?? '');
      if (Number.isNaN(d.getTime()) || !id) throw new NetError('validation_failed', 'invalid cursor');
      q.$or = [{ created_at: { $lt: d } }, { created_at: d, _id: { $lt: id } }];
    }
    const docs = await this.col()
      .find(q, { sort: { created_at: -1, _id: -1 }, limit: limit + 1, projection: { content: 0, content_template: 0 } })
      .toArray();
    const page = docs.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((d) => artifactView(d)), nextCursor: docs.length > limit && last ? `${last.created_at.toISOString()}|${last._id}` : null };
  }

  async get(id: string): Promise<ArtifactView> {
    const d = await this.col().findOne({ _id: id }, { projection: { content: 0, content_template: 0 } });
    if (!d) throw new NetError('not_found', 'artifact not found');
    return artifactView(d);
  }

  async preview(id: string): Promise<{ content: string }> {
    const d = await this.col().findOne({ _id: id });
    if (!d) throw new NetError('not_found', 'artifact not found');
    if (d.expires_at <= this.now()) throw new NetError('artifact_expired', 'artifact expired');
    if (d.secret_bearing || d.content === null) throw new NetError('validation_failed', 'secret-bearing files have no preview');
    return { content: d.content };
  }

  /** Latest live artifact of a profile for a target (dry-run diffs, revision numbers). */
  async latestOf(kind: ArtifactKind, targetId: string, profileName: string): Promise<{ id: string; content: string | null; version: number; sourceHash: string } | null> {
    const d = await this.col().findOne({ kind, 'target.id': targetId, 'profile.name': profileName }, { sort: { created_at: -1 } });
    return d ? { id: d._id, content: d.content, version: d.profile.version, sourceHash: d.source_hash } : null;
  }

  async download(id: string, actor: NetActor): Promise<DownloadResult> {
    const now = this.now();
    const d0 = await this.col().findOne({ _id: id }, { projection: { content: 0, content_template: 0 } });
    if (!d0) throw new NetError('not_found', 'artifact not found');
    if (d0.expires_at <= now) throw new NetError('artifact_expired', 'artifact expired');
    if (!d0.secret_bearing) {
      const d = await this.col().findOneAndUpdate({ _id: id }, { $inc: { download_count: 1 }, $set: { last_downloaded_at: now } }, { returnDocument: 'after' });
      if (!d || d.content === null) throw new NetError('not_found', 'artifact not found');
      await this.log(actor, 'artifact.downloaded', d);
      return { filename: d.filename, contentType: CONTENT_TYPES[d.format], body: Buffer.from(d.content, 'utf8'), sha256: d.sha256 ?? sha256(d.content) };
    }
    // Secret-bearing: claim it atomically so two requests cannot both receive the key.
    const claimed = await this.col().findOneAndUpdate(
      { _id: id, consumed_at: null, expires_at: { $gt: now } },
      { $set: { consumed_at: now, last_downloaded_at: now }, $inc: { download_count: 1 } },
      { returnDocument: 'after' },
    );
    if (!claimed) throw new NetError('secret_consumed', 'this file contained a key and was already downloaded once; create a new one');
    let text: string;
    let keepSecret = false;
    try {
      const raw = await this.vault.getByName(claimed.secret_name!);
      if (raw === null || claimed.content_template === null) throw new NetError('artifact_expired', 'the secret for this file is gone; create a new one');
      const secrets = JSON.parse(raw) as Record<string, string>;
      const names = [...claimed.content_template.matchAll(SECRET_PLACEHOLDER)].map((m) => m[1]!);
      if (names.some((n) => typeof secrets[n] !== 'string' || secrets[n] === '')) {
        // Nothing was delivered: release the claim and keep the vault entry.
        await this.col().updateOne({ _id: id }, { $set: { consumed_at: null }, $inc: { download_count: -1 } });
        keepSecret = true;
        throw new NetError('artifact_expired', 'a secret value of this file is missing; create a new one');
      }
      text = claimed.content_template.replace(SECRET_PLACEHOLDER, (_m, n: string) => secrets[n]!);
    } finally {
      if (!keepSecret) await this.vault.delete(claimed.secret_name!).catch(() => undefined);
    }
    // The rendered text is not stored; the template stays without values.
    await this.log(actor, 'artifact.downloaded', claimed, { once: true });
    const body = Buffer.from(text, 'utf8');
    return { filename: claimed.filename, contentType: CONTENT_TYPES[claimed.format], body, sha256: sha256(body) };
  }

  async delete(id: string, actor: NetActor): Promise<void> {
    const d = await this.col().findOneAndDelete({ _id: id }, { projection: { content: 0, content_template: 0 } });
    if (!d) throw new NetError('not_found', 'artifact not found');
    if (d.secret_name) await this.vault.delete(d.secret_name).catch(() => undefined);
    await this.log(actor, 'artifact.deleted', d);
  }

  /** Removes vault entries of consumed, expired or vanished artifacts. */
  async sweep(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    let removed = 0;
    try {
      const now = this.now();
      const dead = await this.col()
        .find({ secret_name: { $type: 'string' }, $or: [{ consumed_at: { $ne: null } }, { expires_at: { $lte: now } }] }, { projection: { _id: 1, secret_name: 1 } })
        .toArray();
      for (const d of dead) {
        await this.vault.delete(d.secret_name!).catch(() => undefined);
        removed++;
      }
      const vaultNames = await this.store.col<{ name: string }>('secrets').find({ name: { $regex: '^artifact:' } }, { projection: { name: 1 } }).toArray();
      if (vaultNames.length) {
        const ids = vaultNames.map((s) => s.name.slice('artifact:'.length));
        const live = new Set((await this.col().find({ _id: { $in: ids }, consumed_at: null, expires_at: { $gt: now } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
        for (const s of vaultNames) {
          if (!live.has(s.name.slice('artifact:'.length))) {
            await this.vault.delete(s.name).catch(() => undefined);
            removed++;
          }
        }
      }
    } finally {
      this.sweeping = false;
    }
    return removed;
  }
}
