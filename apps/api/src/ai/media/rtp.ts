/** RTP framing, an inbound jitter/reorder window and an outbound packetizer. Pure, no sockets. */

export interface RtpPacket {
  payloadType: number;
  marker: boolean;
  seq: number;
  timestamp: number;
  ssrc: number;
  payload: Buffer;
}

/** Parses an RTP packet (V=2). CSRC entries, an extension header and padding are skipped. Returns null for anything malformed. */
export function parseRtp(buf: Buffer): RtpPacket | null {
  if (buf.length < 12) return null;
  const b0 = buf[0]!;
  if (b0 >> 6 !== 2) return null;
  const pad = (b0 & 0x20) !== 0;
  const ext = (b0 & 0x10) !== 0;
  const cc = b0 & 0x0f;
  let off = 12 + cc * 4;
  if (buf.length < off) return null;
  if (ext) {
    if (buf.length < off + 4) return null;
    off += 4 + buf.readUInt16BE(off + 2) * 4;
    if (buf.length < off) return null;
  }
  let end = buf.length;
  if (pad) {
    const n = buf[buf.length - 1]!;
    if (n === 0 || off + n > end) return null;
    end -= n;
  }
  return { payloadType: buf[1]! & 0x7f, marker: (buf[1]! & 0x80) !== 0, seq: buf.readUInt16BE(2), timestamp: buf.readUInt32BE(4), ssrc: buf.readUInt32BE(8), payload: buf.subarray(off, end) };
}

/** Builds a packet with no CSRC and no extension. */
export function buildRtp(p: RtpPacket): Buffer {
  const b = Buffer.alloc(12 + p.payload.length);
  b[0] = 0x80;
  b[1] = (p.marker ? 0x80 : 0) | (p.payloadType & 0x7f);
  b.writeUInt16BE(p.seq & 0xffff, 2);
  b.writeUInt32BE(p.timestamp >>> 0, 4);
  b.writeUInt32BE(p.ssrc >>> 0, 8);
  p.payload.copy(b, 12);
  return b;
}

export interface RtpRxStats {
  received: number;
  dropped: { source: number; ssrc: number; malformed: number; duplicate: number; late: number };
  lost: number; // frames synthesised as silence
}

export interface RtpReceiverOptions {
  /** Packets from any other address or port are dropped. Null accepts any address of the loopback range (Asterisk port unknown yet). */
  expectedAddress: string | null;
  expectedPort: number | null;
  /** Reorder window in packets (default 4). */
  window?: number;
  /** Samples per frame, used to size the zero fill for a lost packet (default 320). */
  frameSamples?: number;
}

/**
 * Locks to the first SSRC. Delivers payloads in sequence order within a window of `window` packets;
 * a gap that outlives the window is filled with one silent payload per missing packet.
 */
export class RtpReceiver {
  readonly stats: RtpRxStats = { received: 0, dropped: { source: 0, ssrc: 0, malformed: 0, duplicate: 0, late: 0 }, lost: 0 };
  /** Payload type of the first packet (mirrored on send). */
  payloadType: number | null = null;
  private ssrc: number | null = null;
  private next: number | null = null; // next expected extended-less seq (0..65535)
  private readonly pending = new Map<number, Buffer>();
  private readonly window: number;
  private readonly frameBytes: number;
  private expectedPort: number | null;

  constructor(private readonly o: RtpReceiverOptions) {
    this.window = o.window ?? 4;
    this.frameBytes = (o.frameSamples ?? 320) * 2;
    this.expectedPort = o.expectedPort;
  }

  get lockedSsrc(): number | null {
    return this.ssrc;
  }

  /** Updates the expected Asterisk port (known once the External Media channel reports it). */
  setExpected(port: number): void {
    if (this.expectedPort === null) this.expectedPort = port;
  }

  /** Feeds one datagram; returns the payloads now deliverable in order. */
  push(datagram: Buffer, fromAddress: string, fromPort: number): Buffer[] {
    if (fromAddress !== '127.0.0.1' && fromAddress !== '::1' && fromAddress !== '::ffff:127.0.0.1') {
      this.stats.dropped.source++;
      return [];
    }
    if ((this.o.expectedAddress && fromAddress !== this.o.expectedAddress && fromAddress.replace('::ffff:', '') !== this.o.expectedAddress) || (this.expectedPort !== null && fromPort !== this.expectedPort)) {
      this.stats.dropped.source++;
      return [];
    }
    const p = parseRtp(datagram);
    if (!p) {
      this.stats.dropped.malformed++;
      return [];
    }
    if (this.ssrc === null) {
      this.ssrc = p.ssrc;
      this.payloadType = p.payloadType;
      this.next = p.seq;
      if (this.expectedPort === null) this.expectedPort = fromPort;
    } else if (p.ssrc !== this.ssrc) {
      this.stats.dropped.ssrc++;
      return [];
    }
    this.stats.received++;
    const ahead = (p.seq - this.next! + 65536) & 0xffff;
    if (ahead >= 0x8000) {
      this.stats.dropped.late++; // behind the delivery point
      return [];
    }
    if (this.pending.has(p.seq)) {
      this.stats.dropped.duplicate++;
      return [];
    }
    this.pending.set(p.seq, p.payload);
    return this.drain();
  }

  private drain(): Buffer[] {
    const out: Buffer[] = [];
    for (;;) {
      const hit = this.pending.get(this.next!);
      if (hit) {
        this.pending.delete(this.next!);
        out.push(hit);
        this.next = (this.next! + 1) & 0xffff;
        continue;
      }
      if (this.pending.size < this.window) break;
      // The window is full and the head is missing: it is lost. Fill it with silence.
      out.push(Buffer.alloc(this.frameBytes));
      this.stats.lost++;
      this.next = (this.next! + 1) & 0xffff;
    }
    return out;
  }

  /** Delivers whatever is queued, filling gaps (called on a timer when traffic stops mid-gap). */
  flush(): Buffer[] {
    const out: Buffer[] = [];
    while (this.pending.size > 0) {
      const hit = this.pending.get(this.next!);
      if (hit) {
        this.pending.delete(this.next!);
        out.push(hit);
      } else {
        out.push(Buffer.alloc(this.frameBytes));
        this.stats.lost++;
      }
      this.next = (this.next! + 1) & 0xffff;
    }
    return out;
  }
}

/** Outbound stream: own SSRC, sequence and timestamp. Sending is allowed only after the first inbound packet. */
export class RtpSender {
  private seq: number;
  private ts: number;
  readonly ssrc: number;
  private first = true;

  constructor(
    private readonly samplesPerFrame = 320,
    rnd: () => number = Math.random,
  ) {
    this.seq = Math.floor(rnd() * 0x10000);
    this.ts = Math.floor(rnd() * 0xffffffff) >>> 0;
    this.ssrc = Math.floor(rnd() * 0xffffffff) >>> 0;
  }

  /** Wraps one 20 ms payload. `payloadType` is mirrored from the first inbound packet. */
  frame(payload: Buffer, payloadType: number): Buffer {
    const buf = buildRtp({ payloadType, marker: this.first, seq: this.seq, timestamp: this.ts, ssrc: this.ssrc, payload });
    this.first = false;
    this.seq = (this.seq + 1) & 0xffff;
    this.ts = (this.ts + this.samplesPerFrame) >>> 0;
    return buf;
  }
}
