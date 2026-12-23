"use client";
/** Plays one resolved plan into one viewport: picture deck, B-roll deck, live cards, and sample-accurate sound. */
import { sec } from "../cut/rational.ts";
import type { Plan, PlanOverlay } from "../cut/types.ts";
import { Deck } from "./deck.ts";
import { audioContext, type MediaLibrary } from "./media.ts";

export interface CardFrame { id: string; asset: string; t: number; duration: number; params: Record<string, unknown> }

export class Player {
  readonly main: Deck;
  readonly broll: Deck;
  plan: Plan | null = null;
  onCards: ((cards: CardFrame[]) => void) | null = null;
  private bus: GainNode | null = null;
  readonly out: GainNode;
  private brollFor: string | null = null;
  private media: MediaLibrary;

  constructor(mainHost: HTMLElement, brollHost: HTMLElement, media: MediaLibrary, drawn = false) {
    this.media = media;
    this.main = new Deck(mainHost, media, drawn);
    this.broll = new Deck(brollHost, media, drawn);
    this.broll.visible(false);
    this.out = audioContext().createGain();
    this.out.connect(audioContext().destination);
  }

  /** Draw time `t`. Called on every animation frame. */
  render(t: number, playing: boolean) {
    const plan = this.plan;
    if (!plan) return;
    const i = plan.segments.findIndex((s) => t < s.end - 1e-4), k = i < 0 ? plan.segments.length - 1 : i, seg = plan.segments[k];
    if (!seg) return;
    const u = Math.min(Math.max(0, t - seg.start), seg.end - seg.start - 0.02);
    if (seg.picture) {
      this.main.elementSound = !!seg.sound && !this.media.get(seg.sound.asset)?.sound && seg.sound.asset === seg.picture.asset && audioContext().state === "running";
      this.main.show(seg.picture.asset, seg.picture.in + u * seg.picture.rate, playing && t < plan.duration, seg.picture.rate);
      const next = plan.segments[k + 1] ?? plan.segments[0];
      if (next?.picture && seg.end - t < 2.5 && this.main.showing(seg.picture.asset, seg.picture.in + u * seg.picture.rate)) this.main.prepare(next.picture.asset, next.picture.in);
    }

    const media = plan.overlays.filter((o) => o.leaves[0]?.kind === "media" && o.leaves[0].asset);
    const now = media.findLast((o) => t >= o.start && t < o.end);
    const source = (o: PlanOverlay, at: number) => ({ asset: o.leaves[0].asset!, time: (o.leaves[0].in ? sec(o.leaves[0].in) : 0) + (at - o.start) * sec(o.leaves[0].rate) });
    if (now) {
      const s = source(now, t);
      this.broll.show(s.asset, s.time, playing);
      if (this.brollFor !== now.id) { if (this.broll.showing(s.asset, s.time)) { this.brollFor = now.id; this.broll.visible(true); } }
    } else {
      if (this.brollFor) { this.brollFor = null; this.broll.visible(false); this.broll.hold(); }
      const next = media.find((o) => o.start > t && o.start - t < 3);
      if (next) { const s = source(next, next.start); this.broll.show(s.asset, s.time, false); }
    }
    this.onCards?.(plan.overlays.filter((o) => o.leaves[0]?.kind === "code" && t >= o.start && t < o.end).map((o) => ({ id: o.id, asset: o.leaves[0].asset!, t: t - o.start, duration: o.end - o.start, params: o.leaves[0].params })));
  }

  /** Everything this player needs to show and sound `plan` from `t` for the next `ahead` seconds. */
  static needs(plan: Plan, t: number, ahead = 0.35): string[] {
    const hit = (x: { start: number; end: number }) => x.end > t + 1e-3 && x.start < t + ahead;
    return [
      ...plan.segments.filter(hit).flatMap((s) => [s.picture?.asset, s.sound?.asset]),
      ...plan.overlays.filter(hit).map((o) => (o.leaves[0]?.kind === "media" ? o.leaves[0].asset : null)),
    ].filter((x): x is string => !!x);
  }

  private at = { t: 0, when: 0 };
  private queued = new Set<string>();
  /** Schedule every remaining segment on the audio clock so joins are gapless. */
  schedule(t: number, when: number, fade = 0.012) {
    this.silence(fade, when);
    const ctx = audioContext();
    if (!this.plan || ctx.state !== "running") return;
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0, when); bus.gain.linearRampToValueAtTime(1, when + fade);
    bus.connect(this.out);
    this.bus = bus;
    this.at = { t, when };
    this.queued.clear();
    this.fill();
  }
  /** Add segments whose sound has arrived since the last call. What is already playing is not touched. */
  fill() {
    const ctx = audioContext(), { plan, bus } = this;
    if (!plan || !bus) return;
    // After a late arrival the clock has moved on, so work out where it is now.
    const late = ctx.currentTime - this.at.when, when = late > 0 ? ctx.currentTime + 0.01 : this.at.when, t = late > 0 ? this.at.t + late + 0.01 : this.at.t;
    for (const s of plan.segments) {
      const buf = s.sound && this.media.get(s.sound.asset)?.sound;
      if (!s.sound || !buf || this.queued.has(s.id) || s.end <= t + 0.005) continue;
      this.queued.add(s.id);
      const skip = Math.max(0, t - s.start), start = when + Math.max(0, s.start - t), len = s.end - s.start - skip;
      const node = ctx.createBufferSource(), edge = ctx.createGain();
      node.buffer = buf; node.playbackRate.value = s.sound.rate;
      if (!skip || late > 0) { edge.gain.setValueAtTime(0, start); edge.gain.linearRampToValueAtTime(1, start + 0.006); }
      edge.gain.setValueAtTime(1, start + Math.max(0.006, len - 0.006)); edge.gain.linearRampToValueAtTime(0, start + len);
      node.connect(edge).connect(bus);
      node.start(start, s.sound.in + skip * s.sound.rate, len * s.sound.rate);
    }
  }
  silence(fade = 0.012, when = audioContext().currentTime) {
    const bus = this.bus;
    this.bus = null;
    if (!bus) return;
    bus.gain.cancelScheduledValues(when);
    bus.gain.setValueAtTime(1, when); bus.gain.linearRampToValueAtTime(0, when + fade);
    setTimeout(() => bus.disconnect(), 400);
  }
  reset() { this.silence(); this.plan = null; this.main.reset(); this.broll.reset(); this.brollFor = null; this.broll.visible(false); }
  setGain(v: number) {
    this.main.volume = v;
    this.out.gain.setTargetAtTime(v, audioContext().currentTime, 0.015);
  }
  dispose() { this.silence(); this.main.dispose(); this.broll.dispose(); this.out.disconnect(); }
}
