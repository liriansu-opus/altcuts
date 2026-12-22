"use client";
import { audioContext } from "./media.ts";

/** One clock for picture and sound. Follows the audio hardware when it runs, wall time until then. */
export class Transport {
  playing = false;
  duration = 0;
  loop = true;
  private at = 0;
  private since = 0;
  private audio = false;

  private clock() { return this.audio ? audioContext().currentTime : performance.now() / 1000; }
  get audible() { return audioContext().state === "running"; }

  now() {
    if (!this.playing) return this.at;
    return Math.max(0, this.at + this.clock() - this.since);
  }
  /** Pin time `t` to a moment on the clock. Returns the audio time at which `t` is heard. */
  pin(t: number, delay = 0) {
    this.audio = this.audible;
    this.at = Math.max(0, t);
    this.since = this.clock() + delay;
    return this.since;
  }
  play() { if (!this.playing) { this.playing = true; this.pin(this.at); } }
  pause() { if (this.playing) { const t = this.now(); this.playing = false; this.at = t; } }
}
