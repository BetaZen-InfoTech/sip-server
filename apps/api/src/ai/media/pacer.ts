export const FRAME_SAMPLES = 320; // 20 ms at 16 kHz
export const FRAME_MS = 20;

import { mixInto } from './dsp';

export interface PacerOptions {
  send: (frame: Int16Array) => void;
  /** Frames may be sent up to this many ms before their due time. */
  leadMs?: number;
  /** Queue cap in ms of audio. */
  maxQueueMs?: number;
}

/**
 * Outbound audio pacing. Audio is queued as 20 ms frames; `tick(now)` (driven by a 10 ms timer) sends
 * every frame whose due time is within `leadMs`. Due times are fixed on a grid from the start of a
 * stream, so a late tick catches up instead of drifting. Silence is emitted only while a stream is
 * open (the AI is "speaking"), which keeps the RTP flow continuous without feeding noise otherwise.
 */
export class Pacer {
  private readonly q: Int16Array[] = [];
  private partial: Int16Array = new Int16Array(0);
  private gridStart: number | null = null;
  private sent = 0; // frames sent since gridStart
  private open = false;
  private idle = false;
  private mixer: (() => Int16Array | null) | null = null;
  underruns = 0;
  dropped = 0;
  /** Total frames of real audio sent since the last flush (for playedMs on barge-in). */
  playedFrames = 0;
  private readonly lead: number;
  private readonly maxFrames: number;

  constructor(private readonly o: PacerOptions) {
    this.lead = o.leadMs ?? 60;
    this.maxFrames = Math.floor((o.maxQueueMs ?? 30_000) / FRAME_MS);
  }

  /** Opens a "speaking" stream: silence fills gaps until `closeStream`. */
  openStream(idleSilence = false): void {
    this.open = true;
    this.idle = idleSilence;
  }
  /** Source of a second signal (the other party's original voice) summed into every frame that is sent. */
  setMixer(fn: (() => Int16Array | null) | null): void {
    this.mixer = fn;
  }
  closeStream(): void {
    this.open = false;
  }

  /** Adds PCM (any length). Excess beyond the queue cap is dropped (oldest kept). */
  enqueue(pcm: Int16Array): void {
    let data = pcm;
    if (this.partial.length > 0) {
      data = new Int16Array(this.partial.length + pcm.length);
      data.set(this.partial, 0);
      data.set(pcm, this.partial.length);
      this.partial = new Int16Array(0);
    }
    let i = 0;
    for (; i + FRAME_SAMPLES <= data.length; i += FRAME_SAMPLES) {
      if (this.q.length >= this.maxFrames) {
        this.dropped++;
        continue;
      }
      this.q.push(data.slice(i, i + FRAME_SAMPLES));
    }
    // A trailing partial frame waits for more audio; `finishPartial` pads and queues it.
    if (i < data.length) this.partial = data.slice(i);
  }

  /** Pads and queues a trailing partial frame (end of one synthesized utterance). */
  finishPartial(): void {
    if (this.partial.length === 0) return;
    const f = new Int16Array(FRAME_SAMPLES);
    f.set(this.partial, 0);
    this.partial = new Int16Array(0);
    if (this.q.length < this.maxFrames) this.q.push(f);
  }

  queuedMs(): number {
    return this.q.length * FRAME_MS;
  }
  /** True while queued or just-sent audio is still pending playback. */
  busy(): boolean {
    return this.q.length > 0 || this.partial.length > 0;
  }

  /** Drops everything queued (barge-in). Returns ms of audio that had been sent since the last flush. */
  flush(): number {
    this.q.length = 0;
    this.partial = new Int16Array(0);
    const played = this.playedFrames * FRAME_MS;
    this.playedFrames = 0;
    this.gridStart = null;
    this.sent = 0;
    return played;
  }

  /** Sends what is due. `now` is a monotonic millisecond clock. */
  tick(now: number): void {
    if (this.q.length === 0 && !this.open) {
      this.gridStart = null;
      this.sent = 0;
      return;
    }
    if (this.gridStart === null) {
      this.gridStart = now;
      this.sent = 0;
    }
    for (;;) {
      const due = this.gridStart + this.sent * FRAME_MS;
      if (due > now + this.lead) break;
      const frame = this.q.shift();
      if (frame) {
        this.o.send(this.withMix(frame));
        this.playedFrames++;
      } else if (this.open) {
        if (due <= now && !this.idle) this.underruns++; // we are late and have nothing to send
        this.o.send(this.withMix(new Int16Array(FRAME_SAMPLES)));
      } else {
        this.gridStart = null;
        this.sent = 0;
        return;
      }
      this.sent++;
    }
  }

  private withMix(frame: Int16Array): Int16Array {
    const m = this.mixer?.();
    if (!m) return frame;
    const out = frame.slice();
    mixInto(out, m);
    return out;
  }
}
