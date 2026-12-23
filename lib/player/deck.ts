"use client";
/**
 * Two <video> elements taking turns. The one in front plays; the one behind is
 * already loaded and parked on the next frame. A cut only changes which one is
 * on top, and only after the frame behind has been decoded, so no cut can
 * ever show black.
 */
import type { MediaLibrary } from "./media.ts";
import { Spent } from "./spent.ts";

interface Lane { el: HTMLVideoElement; asset: string | null; target: number; askedAt: number; painted: boolean; seeking: boolean }

/** The longest side of the sheet, in pixels. About as large as one of several films gets, also on a fine screen. */
const SHEET = 1280;

const spent = new Spent<HTMLVideoElement>((el) => { el.removeAttribute("src"); el.load(); });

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
  /**
   * With several films on the page the pictures are drawn on a canvas, and the videos behind it stay out of the page.
   * As soon as two videos play on one page Chromium takes it for a video call and draws all of it, buttons included,
   * at about 30 frames a second. An answer to a press then takes 65 ms, however little there is to do.
   */
  private sheet: CanvasRenderingContext2D | null = null;
  constructor(host: HTMLElement, media: MediaLibrary, drawn = false) {
    this.host = host;
    this.media = media;
    const make = (): Lane => {
      const el = document.createElement("video");
      el.muted = true; el.playsInline = true; el.preload = "auto"; el.disablePictureInPicture = true; el.tabIndex = -1;
      el.setAttribute("aria-hidden", "true"); el.style.visibility = "hidden";
      host.append(el);
      const lane: Lane = { el, asset: null, target: -1, askedAt: 0, painted: false, seeking: false };
      el.addEventListener("seeking", () => { lane.seeking = true; });
      el.addEventListener("seeked", () => { lane.seeking = false; this.confirm(lane); this.draw(lane); });
      el.addEventListener("loadeddata", () => { if (!this.sheet) el.style.visibility = ""; this.confirm(lane); this.draw(lane); });
      return lane;
    };
    this.lanes = [make(), make()];
    // Without a word from the browser about each new frame there is no telling when to draw. Then the videos show themselves.
    if (drawn && "requestVideoFrameCallback" in this.lanes[0].el) {
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      this.sheet = canvas.getContext("2d", { alpha: false });
      if (this.sheet) { host.append(canvas); for (const l of this.lanes) this.follow(l); }
    }
    this.stack();
  }
  /** Draw every frame of a lane as it comes, for as long as the deck is there. */
  private follow(lane: Lane) { lane.el.requestVideoFrameCallback(() => { if (!this.sheet) return; this.draw(lane); this.follow(lane); }); }
  /** Put what the lane shows now on the sheet, when it is the one in front. */
  private draw(lane: Lane) {
    const { sheet } = this, { el } = lane;
    if (!sheet || lane !== this.lanes[this.front] || el.readyState < 2 || !el.videoWidth) return;
    const by = Math.min(1, SHEET / Math.max(el.videoWidth, el.videoHeight)), w = Math.round(el.videoWidth * by), h = Math.round(el.videoHeight * by), { canvas } = sheet;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    sheet.drawImage(el, 0, 0, w, h);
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
    this.draw(this.lanes[this.front]);
  }
  private aim(lane: Lane, asset: string, time: number) {
    const clip = this.media.get(asset);
    if (!clip) return false;
    lane.target = time; lane.askedAt = performance.now(); lane.painted = false;
    // A video without a picture yet stays out of the page. The browser would hold back everything else on the page,
    // for up to four frames, to show it all together.
    if (lane.asset !== asset) { lane.asset = asset; lane.el.style.visibility = "hidden"; lane.el.src = clip.url; }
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
    if (this.sheet) this.sheet.canvas.width = this.sheet.canvas.width; // empties it
  }
  hold() { for (const l of this.lanes) if (!l.el.paused) l.el.pause(); }
  visible(on: boolean) { this.host.style.visibility = on ? "visible" : "hidden"; }
  /** True when `asset` is what the viewer sees, close to `time`. */
  showing(asset: string, time: number) { const f = this.lanes[this.front]; return this.ready(f, asset) && Math.abs(f.el.currentTime - time) < 0.25; }
  state() { const f = this.lanes[this.front]; return { asset: f.asset, time: f.el.currentTime, readyState: f.el.readyState, standby: this.lanes[1 - this.front].asset, standbyReady: this.lanes[1 - this.front].el.readyState }; }
  dispose() {
    this.sheet?.canvas.remove();
    this.sheet = null;
    for (const { el } of this.lanes) { el.pause(); el.remove(); spent.add(el); }
  }
}
