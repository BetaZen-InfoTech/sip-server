import { rmsDbfs } from './dsp';

export interface VadOptions {
  /** Silence needed to close an utterance, ms. */
  endSilenceMs: number;
  /** Extra dB added to both thresholds while true (echo guard while the far side speaks). */
  raiseDb?: () => number;
  frameMs?: number;
}

export type VadEvent = 'speech_start' | 'speech_end';

/**
 * Energy VAD on 20 ms frames. The noise floor is the mean of the quietest 10 % of the last 2 s.
 * Speech starts at floor + 12 dB and above -45 dBFS for 3 frames in a row; it ends after
 * `endSilenceMs` below floor + 6 dB.
 */
export class Vad {
  private readonly frameMs: number;
  private readonly history: number[] = [];
  private readonly histMax: number;
  private floor = -70;
  private loud = 0;
  private quietMs = 0;
  speaking = false;

  constructor(private readonly o: VadOptions) {
    this.frameMs = o.frameMs ?? 20;
    this.histMax = Math.round(2000 / this.frameMs);
  }

  noiseFloor(): number {
    return this.floor;
  }

  /** Processes one frame; returns the transition it caused, if any. */
  push(frame: Int16Array): VadEvent | null {
    const db = rmsDbfs(frame);
    const raise = this.o.raiseDb?.() ?? 0;
    const startThr = Math.max(this.floor + 12, -45) + raise;
    const endThr = this.floor + 6 + raise;
    let ev: VadEvent | null = null;
    if (!this.speaking) {
      this.loud = db > startThr ? this.loud + 1 : 0;
      if (this.loud >= 3) {
        this.speaking = true;
        this.quietMs = 0;
        ev = 'speech_start';
      }
    } else if (db < endThr) {
      this.quietMs += this.frameMs;
      if (this.quietMs >= this.o.endSilenceMs) {
        this.speaking = false;
        this.loud = 0;
        ev = 'speech_end';
      }
    } else {
      this.quietMs = 0;
    }
    if (!this.speaking && ev === null) this.updateFloor(db); // never learn the floor from speech
    return ev;
  }

  private updateFloor(db: number): void {
    this.history.push(db);
    if (this.history.length > this.histMax) this.history.shift();
    if (this.history.length >= 10) {
      const sorted = [...this.history].sort((a, b) => a - b);
      const k = Math.max(1, Math.floor(sorted.length * 0.1));
      let sum = 0;
      for (let i = 0; i < k; i++) sum += sorted[i]!;
      this.floor = Math.max(-90, sum / k);
    }
  }
}
