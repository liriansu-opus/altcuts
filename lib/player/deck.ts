"use client";
/**
 * Two <video> elements taking turns. The one in front plays; the one behind is
 * already loaded and parked on the next frame. A cut only changes which one is
 * on top, and only after the frame behind has been decoded, so no cut can
 * ever show black.
 */
import type { MediaLibrary } from "./media.ts";

interface Lane { el: HTMLVideoElement; asset: string | null; target: number; askedAt: number; painted: boolean; seeking: boolean }

/**
 * Videos that left the page. Letting go of a decoder can hold up a frame, and the grid has six of them, so they
 * go one at a time, once the next view is on screen.
 */
const spent: HTMLVideoElement[] = [];
let freeing: ReturnType<typeof setTimeout> | undefined;
function release(el: HTMLVideoElement) {
  spent.push(el);
  const next = () => { const v = spent.shift(); v?.removeAttribute("src"); v?.load(); freeing = spent.length ? setTimeout(next, 30) : undefined; };
  freeing ??= setTimeout(next, 120);
}

export class Deck {
  private lanes: [Lane, Lane];
  private front = 0;
  /** Typical time from asking for a frame to having it, in seconds. Used to aim slightly ahead. */
  private latency = 0.04;
  lastSwapMs = 0;
  swaps = 0;
  elementSound = false;
  volume = 1;

  private host: HTMLElement;
  private media: MediaLibrary;
  constructor(host: HTMLElement, media: MediaLibrary) {
    this.host = host;
    this.media = media;
    const make = (): Lane => {
      const el = document.createElement("video");
      el.muted = true; el.playsInline = true; el.preload = "auto"; el.disablePictureInPicture = true; el.tabIndex = -1;
      el.setAttribute("aria-hidden", "true");
      host.append(el);
      const lane: Lane = { el, asset: null, target: -1, askedAt: 0, painted: false, seeking: false };
      el.addEventListener("seeking", () => { lane.seeking = true; });
      el.addEventListener("seeked", () => { lane.seeking = false; this.confirm(lane); });
      el.addEventListener("loadeddata", () => this.confirm(lane));
      return lane;
    };
    this.lanes = [make(), make()];
    this.stack();
  }

  private confirm(lane: Lane) {
    const want = lane.target;
    const ok = () => {
      if (lane.target !== want || lane.painted) return;
      lane.painted = true;
      this.latency = this.latency * 0.7 + Math.min(0.4, (performance.now() - lane.askedAt) / 1000) * 0.3;
    };
    lane.el.requestVideoFrameCallback?.(ok);
    setTimeout(ok, 48); // a frame identical to the last one does not fire the callback
  }
  private stack() {
    this.lanes.forEach((l, i) => { l.el.style.zIndex = i === this.front ? "2" : "1"; });
  }
  private aim(lane: Lane, asset: string, time: number) {
    const clip = this.media.get(asset);
    if (!clip) return false;
    lane.target = time; lane.askedAt = performance.now(); lane.painted = false;
    if (lane.asset !== asset) { lane.asset = asset; lane.el.src = clip.url; }
    lane.el.playbackRate = 1;
    lane.el.currentTime = time;
    return true;
  }
  private ready(lane: Lane, asset: string) { return lane.asset === asset && lane.painted && !lane.seeking && lane.el.readyState >= 2; }

  /** Park the back lane on a frame that will be needed soon. */
  prepare(asset: string, time: number) {
    const back = this.lanes[1 - this.front];
    if (back.asset === asset && Math.abs(back.target - time) < 0.02) return;
    if (this.lanes[this.front].asset === asset && Math.abs(this.lanes[this.front].el.currentTime - time) < 0.06) return;
    back.el.pause();
    this.aim(back, asset, time);
  }

  /** Show `asset` at `time` now, or as soon as its frame is decoded. */
  show(asset: string, time: number, playing: boolean, rate = 1) {
    const f = this.lanes[this.front], b = this.lanes[1 - this.front];
    if (f.asset === null) { this.aim(f, asset, time); return; }
    if (f.asset === asset) {
      const err = f.el.currentTime - time;
      if (!playing) {
        if (!f.el.paused) f.el.pause();
        if (Math.abs(err) > 0.021 && !f.seeking) this.aim(f, asset, time);
        this.mute();
        return;
      }
      if (Math.abs(err) < 0.16 || f.seeking) {
        if (f.el.paused && !f.seeking) f.el.play().catch(() => {});
        f.el.playbackRate = rate * (Math.abs(err) > 0.012 ? Math.min(1.12, Math.max(0.88, 1 - err * 1.6)) : 1);
        this.mute();
        return;
      }
    }
    if (this.ready(b, asset) && Math.abs(b.target - time) < 0.2) {
      if (playing) b.el.play().catch(() => {});
      this.front = 1 - this.front;
      this.stack();
      f.el.pause();
      this.swaps++;
      this.lastSwapMs = performance.now() - b.askedAt;
      this.mute();
      return;
    }
    const waiting = b.asset === asset && !b.painted && performance.now() - b.askedAt < 700;
    if (!waiting) { b.el.pause(); this.aim(b, asset, Math.max(0, time + (playing ? this.latency : 0))); }
  }
  private mute() {
    this.lanes.forEach((l, i) => { l.el.muted = !(this.elementSound && i === this.front && this.volume > 0); l.el.volume = this.volume; });
  }
  /** Forget everything loaded. A new film may reuse the asset ids of the last one. */
  reset() {
    for (const l of this.lanes) { l.el.pause(); l.el.removeAttribute("src"); l.el.load(); l.asset = null; l.target = -1; l.painted = false; l.seeking = false; }
  }
  hold() { for (const l of this.lanes) if (!l.el.paused) l.el.pause(); }
  visible(on: boolean) { this.host.style.visibility = on ? "visible" : "hidden"; }
  /** True when `asset` is what the viewer sees, close to `time`. */
  showing(asset: string, time: number) { const f = this.lanes[this.front]; return this.ready(f, asset) && Math.abs(f.el.currentTime - time) < 0.25; }
  state() { const f = this.lanes[this.front]; return { asset: f.asset, time: f.el.currentTime, readyState: f.el.readyState, standby: this.lanes[1 - this.front].asset, standbyReady: this.lanes[1 - this.front].el.readyState }; }
  dispose() { for (const { el } of this.lanes) { el.pause(); el.remove(); release(el); } }
}
