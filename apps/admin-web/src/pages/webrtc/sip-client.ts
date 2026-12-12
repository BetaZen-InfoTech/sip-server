/**
 * Browser softphone for the owner's WebRTC test page. SIP.js is loaded on demand (dynamic import) so no other
 * page ships it. The password lives only in this object's closure and is never stored or logged.
 */
import type { IceServer } from '../../api';

export type RegState = 'disconnected' | 'connecting' | 'registered' | 'failed';
export type CallPhase = 'idle' | 'ringing_in' | 'calling' | 'connecting' | 'active' | 'ending';

export interface SoftphoneConfig {
  wssUrl: string;
  domain: string;
  username: string;
  password: string;
  displayName?: string;
  iceServers: IceServer[];
  forceRelay: boolean;
}

export interface MediaStats {
  localCandidate: string;
  remoteCandidate: string;
  bytesSent: number;
  bytesReceived: number;
  packetsLost: number;
  rttMs: number | null;
}

export interface SoftphoneEvents {
  onRegistration(state: RegState, detail?: string): void;
  onPhase(phase: CallPhase, peer?: string): void;
  onError(message: string): void;
}

/** Turns browser and SIP failures into one plain sentence that tells the owner what to check. */
export function explainError(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  const msg = e instanceof Error ? e.message : String(e);
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return 'The browser blocked the microphone. Allow microphone access for this site and try again.';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No microphone was found on this computer.';
  if (/bzt|ticket/i.test(msg)) return 'The WebSocket ticket was refused: it works once and for about a minute. Use Reconnect to get a new one.';
  if (/401|403|unauthor|forbidden/i.test(msg)) return 'The server refused the login (401/403). Check the endpoint password; the endpoint must be applied and enabled.';
  if (/ICE|iceConnection/i.test(msg)) return 'The media path could not be established (ICE failed). Try "Force TURN relay", and check the TURN status on the Status tab.';
  return msg || 'Unexpected error.';
}

export class Softphone {
  private ua: import('sip.js').UserAgent | null = null;
  private registerer: import('sip.js').Registerer | null = null;
  private session: import('sip.js').Session | null = null;
  private sip: typeof import('sip.js') | null = null;
  private muted = false;
  private disposed = false;
  private remoteAudio: HTMLAudioElement | null = null;
  private pendingInvitation: import('sip.js').Invitation | null = null;

  constructor(private readonly events: SoftphoneEvents) {}

  attachAudio(el: HTMLAudioElement | null) {
    this.remoteAudio = el;
  }

  async connect(cfg: SoftphoneConfig): Promise<void> {
    this.sip = await import('sip.js');
    const { UserAgent, Registerer, RegistererState, URI } = this.sip;
    const uri = UserAgent.makeURI(`sip:${cfg.username}@${cfg.domain}`);
    if (!uri) throw new Error('Invalid SIP address.');
    this.events.onRegistration('connecting');
    const ua = new UserAgent({
      uri: uri as InstanceType<typeof URI>,
      // wssUrl carries a single-use ticket (?bzt=): an automatic reconnect would replay a spent ticket, so none is attempted.
      reconnectionAttempts: 0,
      transportOptions: { server: cfg.wssUrl, connectionTimeout: 8 },
      authorizationUsername: cfg.username,
      authorizationPassword: cfg.password,
      displayName: cfg.displayName ?? cfg.username,
      logLevel: 'error',
      sessionDescriptionHandlerFactoryOptions: {
        peerConnectionConfiguration: {
          iceServers: cfg.iceServers.map((s) => ({ urls: s.urls, username: s.username, credential: s.credential })),
          iceTransportPolicy: cfg.forceRelay ? 'relay' : 'all',
        },
      },
      delegate: {
        onInvite: (inv) => this.onInvite(inv),
        onDisconnect: (err) => {
          if (this.disposed) return;
          this.events.onRegistration('failed', err ? 'The connection to the server was lost.' : 'Disconnected.');
        },
      },
    });
    this.ua = ua;
    try {
      await ua.start();
    } catch {
      this.events.onRegistration('failed', 'Could not open the secure WebSocket (WSS). Check the WSS probe on the Status tab and that the certificate of this address is trusted by the browser.');
      throw new Error('WSS connection failed.');
    }
    const registerer = new Registerer(ua, { expires: 120 });
    this.registerer = registerer;
    registerer.stateChange.addListener((s) => {
      if (this.disposed) return;
      if (s === RegistererState.Registered) this.events.onRegistration('registered');
      else if (s === RegistererState.Unregistered || s === RegistererState.Terminated) this.events.onRegistration('disconnected');
    });
    try {
      await registerer.register({
        requestDelegate: {
          onReject: (r) => this.events.onRegistration('failed', `Registration refused (${r.message.statusCode} ${r.message.reasonPhrase}).`),
        },
      });
    } catch (e) {
      this.events.onRegistration('failed', explainError(e));
    }
  }

  private onInvite(inv: import('sip.js').Invitation) {
    if (this.session || this.pendingInvitation) {
      void inv.reject({ statusCode: 486 });
      return;
    }
    this.pendingInvitation = inv;
    const from = inv.remoteIdentity.uri.user ?? 'unknown';
    this.events.onPhase('ringing_in', from);
    inv.stateChange.addListener((s) => {
      if (s === this.sip!.SessionState.Terminated && this.pendingInvitation === inv) {
        this.pendingInvitation = null;
        this.events.onPhase('idle');
      }
    });
  }

  async answer(): Promise<void> {
    const inv = this.pendingInvitation;
    if (!inv || !this.sip) return;
    this.pendingInvitation = null;
    this.watch(inv, inv.remoteIdentity.uri.user ?? '');
    try {
      await inv.accept({ sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } } });
    } catch (e) {
      this.events.onError(explainError(e));
      this.events.onPhase('idle');
    }
  }

  async decline(): Promise<void> {
    const inv = this.pendingInvitation;
    this.pendingInvitation = null;
    if (inv) await inv.reject({ statusCode: 603 }).catch(() => undefined);
    this.events.onPhase('idle');
  }

  async call(digits: string): Promise<void> {
    if (!this.ua || !this.sip) throw new Error('Connect first.');
    if (this.session) return;
    const { Inviter, UserAgent } = this.sip;
    const target = UserAgent.makeURI(`sip:${digits}@${this.ua.configuration.uri.host}`);
    if (!target) throw new Error('Invalid number.');
    const inviter = new Inviter(this.ua, target, { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: false } } });
    this.watch(inviter, digits);
    this.events.onPhase('calling', digits);
    try {
      await inviter.invite();
    } catch (e) {
      this.events.onError(explainError(e));
      this.session = null;
      this.events.onPhase('idle');
    }
  }

  private watch(session: import('sip.js').Session, peer: string) {
    const { SessionState } = this.sip!;
    this.session = session;
    session.stateChange.addListener((s) => {
      if (this.disposed) return;
      if (s === SessionState.Establishing) this.events.onPhase('connecting', peer);
      else if (s === SessionState.Established) {
        this.bindRemoteAudio(session);
        this.events.onPhase('active', peer);
      } else if (s === SessionState.Terminated) {
        if (this.session === session) this.session = null;
        this.muted = false;
        if (this.remoteAudio) this.remoteAudio.srcObject = null;
        this.events.onPhase('idle');
      }
    });
  }

  private pc(): RTCPeerConnection | null {
    const sdh = this.session?.sessionDescriptionHandler as unknown as { peerConnection?: RTCPeerConnection } | undefined;
    return sdh?.peerConnection ?? null;
  }

  private bindRemoteAudio(session: import('sip.js').Session) {
    const pc = this.pc();
    if (!pc || !this.remoteAudio) return;
    const stream = new MediaStream();
    pc.getReceivers().forEach((r) => r.track && stream.addTrack(r.track));
    this.remoteAudio.srcObject = stream;
    void this.remoteAudio.play().catch(() => undefined);
    void session;
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.pc()
      ?.getSenders()
      .forEach((s) => {
        if (s.track) s.track.enabled = !m;
      });
  }
  get isMuted() {
    return this.muted;
  }

  async hangup(): Promise<void> {
    const s = this.session;
    if (!s || !this.sip) return;
    this.events.onPhase('ending');
    const { SessionState } = this.sip;
    try {
      if (s.state === SessionState.Established) await s.bye();
      else if ('cancel' in s) await (s as import('sip.js').Inviter).cancel();
      else if ('reject' in s) await (s as import('sip.js').Invitation).reject();
    } catch {
      /* already ended */
    }
  }

  /** Selected candidate pair and media counters from getStats(). */
  async stats(): Promise<MediaStats | null> {
    const pc = this.pc();
    if (!pc) return null;
    const report = await pc.getStats();
    const byId = new Map<string, Record<string, unknown>>();
    report.forEach((v) => byId.set(String((v as { id: string }).id), v as Record<string, unknown>));
    let pair: Record<string, unknown> | undefined;
    byId.forEach((v) => {
      if (v.type === 'transport' && typeof v.selectedCandidatePairId === 'string') pair = byId.get(v.selectedCandidatePairId);
    });
    if (!pair) byId.forEach((v) => v.type === 'candidate-pair' && (v.selected || v.state === 'succeeded') && v.nominated && (pair = pair ?? v));
    let sent = 0;
    let recv = 0;
    let lost = 0;
    byId.forEach((v) => {
      if (v.type === 'outbound-rtp' && v.kind === 'audio') sent += Number(v.bytesSent ?? 0);
      if (v.type === 'inbound-rtp' && v.kind === 'audio') {
        recv += Number(v.bytesReceived ?? 0);
        lost += Number(v.packetsLost ?? 0);
      }
    });
    const cand = (id: unknown) => {
      const c = typeof id === 'string' ? byId.get(id) : undefined;
      return c ? String(c.candidateType ?? 'unknown') : 'unknown';
    };
    const p = pair as Record<string, unknown> | undefined;
    return {
      localCandidate: cand(p?.localCandidateId),
      remoteCandidate: cand(p?.remoteCandidateId),
      bytesSent: sent,
      bytesReceived: recv,
      packetsLost: lost,
      rttMs: typeof p?.currentRoundTripTime === 'number' ? Math.round((p.currentRoundTripTime as number) * 1000) : null,
    };
  }

  async disconnect(): Promise<void> {
    this.disposed = true;
    try {
      if (this.session) await this.hangup();
      await this.registerer?.unregister().catch(() => undefined);
      await this.ua?.stop();
    } catch {
      /* closing */
    }
    this.ua = null;
    this.registerer = null;
    this.session = null;
    this.pendingInvitation = null;
  }
}
