import { randomUUID } from 'node:crypto';
import type { Store, Tx } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import { SETTING_META_IP_RANGES, META_SIP_DOMAIN, META_SIP_PORT, type MetaBlocker, type MetaConnectionDoc, type MetaConnectionSip, type MetaIpRangesSetting } from '../integrations/meta/model';
import type { Codec } from './sip-model';
import type { RenderTrunk } from './asterisk-render';
import type { TrunkDoc } from './sip.service';
import { readEnvFile } from '../config';

/**
 * The SIP side of a WhatsApp (Meta) connection (ADR-51/54): the trunk document that belongs to it,
 * the render part SipService adds to the generated PJSIP file, and the TLS readiness published by the
 * helper in runtime.env. A Meta trunk is never edited through the generic trunk routes.
 */

export const META_TRUNK_RE = /^wa-[0-9a-f]{8}$/;

export interface MetaTrunkSubdoc {
  connection_id: string;
  phone_number_id: string;
  business_number: string;
  username_form: 'e164_noplus' | 'e164';
  srtp: 'SDES' | 'DTLS';
  identify: 'header' | 'ip';
  from_domain: string | null;
}

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

export interface MetaRenderPart {
  trunks: RenderTrunk[];
  metaTls: { host: string } | null;
  skipped: { name: string; reason: MetaBlocker }[];
  metaCidrs: string[];
}

const subdocOf = (c: { connectionId: string; phoneNumberId: string; businessNumber: string; sip: MetaConnectionSip }): MetaTrunkSubdoc => ({
  connection_id: c.connectionId,
  phone_number_id: c.phoneNumberId,
  business_number: c.businessNumber,
  username_form: c.sip.username_form,
  srtp: c.sip.srtp,
  identify: c.sip.identify,
  from_domain: c.sip.hostname,
});

export class MetaSipProfile {
  constructor(private readonly d: { store: Store; vault: SecretVault; audit: AuditLog; now: () => Date; runtimeEnvFile: string }) {}

  private trunks() {
    return this.d.store.col<TrunkDoc>('sip_trunks');
  }
  private settings() {
    return this.d.store.col<SettingDoc>('server_settings');
  }

  /** Creates the (disabled) trunk of a connection. The business number is deliberately not a DID (ADR-51). */
  async createTrunk(c: { connectionId: string; trunkName: string; phoneNumberId: string; businessNumber: string; maxChannels: number; sip: MetaConnectionSip }, tx: Tx): Promise<string> {
    const id = randomUUID();
    const now = this.d.now();
    const doc: TrunkDoc = {
      _id: id,
      name: c.trunkName,
      operator: 'meta',
      auth_mode: 'meta',
      host: META_SIP_DOMAIN,
      port: META_SIP_PORT,
      transport: 'tls',
      match_cidrs: [],
      codecs: ['alaw', 'ulaw'],
      dtmf_mode: 'rfc4733',
      number_format: 'e164',
      max_channels: c.maxChannels,
      username: null,
      secret_id: null,
      from_domain: c.sip.hostname,
      enabled: false,
      meta: subdocOf(c),
      created_at: now,
      updated_at: now,
    };
    await this.trunks().insertOne(doc, { session: tx });
    return id;
  }

  /** Writes the connection's current settings into its trunk; `enabled` is the only switch the render honours. */
  async syncTrunk(c: MetaConnectionDoc, enabled: boolean): Promise<void> {
    await this.trunks().updateOne(
      { _id: c.trunk_id },
      {
        $set: {
          enabled,
          max_channels: c.sip.max_channels,
          secret_id: c.secrets.sip_password_id,
          from_domain: c.sip.hostname,
          meta: subdocOf({ connectionId: c._id, phoneNumberId: c.phone_number_id, businessNumber: c.business_number, sip: c.sip }),
          updated_at: this.d.now(),
        },
      },
    );
  }

  async deleteTrunk(trunkId: string, tx: Tx): Promise<void> {
    await this.trunks().deleteOne({ _id: trunkId, operator: 'meta' }, { session: tx });
  }

  /** META_SIP_TLS_HOST from runtime.env, read on every call (the helper changes it). */
  tlsHost(): string | null {
    const env = readEnvFile(this.d.runtimeEnvFile);
    const v = env.META_SIP_TLS_HOST;
    return v && /^[a-z0-9.-]{4,253}$/.test(v) ? v : null;
  }

  async confirmedRanges(): Promise<MetaIpRangesSetting | null> {
    const row = await this.settings().findOne({ _id: SETTING_META_IP_RANGES });
    const v = row?.value as Partial<MetaIpRangesSetting> | undefined;
    return v && Array.isArray(v.cidrs) && v.cidrs.length ? (v as MetaIpRangesSetting) : null;
  }

  /**
   * Meta trunks that can be rendered now, the TLS flag, the reason for every one that cannot and the
   * networks the firewall must open. A trunk is rendered only when it is enabled, the runtime is
   * controlled, the installed certificate host equals its from_domain, the SIP password is in the
   * vault and the owner confirmed Meta's IP ranges.
   */
  async renderPart(trunks: TrunkDoc[], opusAvailable: boolean): Promise<MetaRenderPart> {
    const meta = trunks.filter((t) => t.operator === 'meta' && t.enabled && t.meta);
    const out: MetaRenderPart = { trunks: [], metaTls: null, skipped: [], metaCidrs: [] };
    if (!meta.length) return out;
    const mode = (await this.settings().findOne({ _id: 'calls.runtime_mode' }))?.value;
    const tls = this.tlsHost();
    const ranges = await this.confirmedRanges();
    const conns = await this.d.store.col<MetaConnectionDoc>('meta_connections').find({ trunk_id: { $in: meta.map((t) => t._id) } }, { projection: { trunk_id: 1, capabilities: 1, sip: 1 } }).toArray();
    const byTrunk = new Map(conns.map((c) => [c.trunk_id, c]));
    for (const t of meta) {
      const m = t.meta!;
      let reason: MetaBlocker | null = null;
      let password: string | null = null;
      if (mode === 'direct') reason = 'runtime_direct_mode';
      else if (!tls || !t.from_domain || tls !== t.from_domain) reason = 'tls_not_ready';
      else if (!ranges) reason = 'meta_ip_ranges_missing';
      else {
        password = t.secret_id ? await this.d.vault.getById(t.secret_id) : null;
        if (password === null) reason = 'sip_password_missing';
      }
      if (reason || password === null) {
        out.skipped.push({ name: t.name, reason: reason ?? 'sip_password_missing' });
        continue;
      }
      const conn = byTrunk.get(t._id);
      const opus = opusAvailable || conn?.capabilities?.opus_transcoder === true;
      const extra = new Set(conn?.sip.additional_codecs ?? ['PCMA', 'PCMU']);
      const codecs: Codec[] = [...(opus ? (['opus'] as Codec[]) : []), ...(extra.has('PCMA') ? (['alaw'] as Codec[]) : []), ...(extra.has('PCMU') ? (['ulaw'] as Codec[]) : [])];
      out.trunks.push({
        name: t.name,
        operator: 'meta',
        authMode: 'meta',
        host: META_SIP_DOMAIN,
        port: META_SIP_PORT,
        transport: 'tls',
        matchCidrs: [],
        codecs: codecs.length ? codecs : ['alaw', 'ulaw'],
        dtmfMode: 'rfc4733',
        numberFormat: 'e164',
        maxChannels: t.max_channels,
        username: null,
        password: null,
        fromDomain: t.from_domain,
        dids: [{ e164: m.business_number, endpointUsername: null, label: 'WhatsApp', managed: true }],
        meta: {
          phoneNumberId: m.phone_number_id,
          businessE164: m.business_number,
          usernameForm: m.username_form,
          srtp: m.srtp,
          identify: m.identify,
          ipCidrs: ranges!.cidrs,
          fromDomain: t.from_domain!,
          codecs: codecs.length ? codecs : ['alaw', 'ulaw'],
          password,
        },
      });
    }
    if (out.trunks.length) {
      out.metaTls = { host: tls! };
      out.metaCidrs = ranges!.cidrs;
    }
    return out;
  }
}
