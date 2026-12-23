"use client";
/** Runs one clock over one or more players: the stage has one, the audition grid has three. */
import { Beat } from "./beat.ts";
import type { Plan } from "../cut/types.ts";
import { audioContext, type MediaLibrary } from "./media.ts";
import { Player } from "./player.ts";
import { Transport } from "./transport.ts";

type Tick = (t: number, playing: boolean, beat: boolean) => void;

export class Director {
  readonly transport = new Transport();
  readonly players: (Player | null)[] = [];
  readonly media: MediaLibrary;
  private ticks = new Set<Tick>();
  private beat = new Beat();
  private raf = 0;
  private switchFrom = 0;
  /** How long the last hot switch took to reach the screen. */
  lastSwitch: { ms: number; pending: boolean } = { ms: 0, pending: false };
  onPlaying: ((playing: boolean) => void) | null = null;
  /** Called once, when the first frame of a film is on screen. */
  onFirstFrame: (() => void) | null = null;
  /** The clock stands still because a take has not arrived yet. */
  waiting = false;

  constructor(media: MediaLibrary) {
    this.media = media;
    const loop = () => { this.raf = requestAnimationFrame(loop); this.frame(); };
    this.raf = requestAnimationFrame(loop);
    audioContext().addEventListener("statechange", this.resync);
  }
  private resync = () => { if (this.transport.playing) this.start(this.transport.now()); };

  /** `drawn` puts the pictures on a canvas, for a page with more than one film on it. See `Deck`. */
  mount(i: number, main: HTMLElement, broll: HTMLElement, drawn = false) {
    const p = new Player(main, broll, this.media, drawn);
    this.players[i] = p;
    return () => { p.dispose(); if (this.players[i] === p) this.players[i] = null; };
  }
  onTick(fn: Tick) { this.ticks.add(fn); return () => { this.ticks.delete(fn); }; }

  private frame() {
    const { transport: tr } = this;
    let t = tr.now();
    if (tr.playing && !this.waiting) this.stallIfNeeded(t);
    if (tr.playing && tr.duration > 0 && t >= tr.duration) {
      if (tr.loop) { t = 0; this.start(0); }
      else { this.pause(); this.seek(tr.duration); t = tr.duration; }
    }
    for (const p of this.players) p?.render(t, tr.playing);
    if (this.onFirstFrame) {
      const p = this.players[0], seg = p?.plan?.segments.find((s) => t < s.end);
      if (p && seg?.picture && p.main.showing(seg.picture.asset, seg.picture.in + (t - seg.start))) { const tell = this.onFirstFrame; this.onFirstFrame = null; tell(); }
    }
    if (this.lastSwitch.pending) {
      const p = this.players[0], seg = p?.plan?.segments.find((s) => t < s.end);
      if (p && seg?.picture && p.main.showing(seg.picture.asset, seg.picture.in + (t - seg.start))) this.lastSwitch = { ms: performance.now() - this.switchFrom, pending: false };
    }
    const beat = this.beat.next(performance.now());
    for (const fn of this.ticks) fn(t, tr.playing, beat);
  }
  /** What is not here yet, but needed to keep playing from `t`. */
  needs(plans: (Plan | null | undefined)[], t: number, ahead?: number) {
    return plans.flatMap((p) => (p ? Player.needs(p, t, ahead) : [])).filter((id) => this.media.lacks(id));
  }
  private stallIfNeeded(t: number) {
    const need = this.needs(this.players.map((p) => p?.plan), t, 0.05);
    if (!need.length) return;
    this.waiting = true;
    this.transport.pause();
    for (const p of this.players) p?.silence();
    void this.media.ensure(need).then(() => {
      if (!this.waiting) return;
      this.waiting = false;
      this.transport.play();
      this.start(this.transport.now());
    });
  }
  /** A take arrived: give its sound to whoever is playing. */
  arrived() { if (this.transport.playing) for (const p of this.players) p?.fill(); }

  /** `t` is the film time now. Sound is scheduled a hair ahead, so it starts that much further into the film. */
  private start(t: number) {
    const ahead = this.transport.audible ? 0.008 : 0, when = this.transport.pin((t += ahead), ahead);
    for (const p of this.players) p?.schedule(t, when);
  }

  /**
   * Swap what plays. `asOf` is the clock reading `time` was worked out from: whatever passed since
   * then is added back, so a switch inside one take continues on the exact sample.
   */
  setPlans(plans: Plan[], time?: number, asOf?: number) {
    this.transport.duration = Math.max(0, ...plans.map((p) => p.duration));
    this.players.forEach((p, i) => { if (p) p.plan = plans[i] ?? null; });
    if (time !== undefined) { this.switchFrom = performance.now(); this.lastSwitch = { ms: 0, pending: true }; this.seek(time + (asOf !== undefined && this.transport.playing ? Math.max(0, this.transport.now() - asOf) : 0)); }
  }
  async unlock() {
    if (audioContext().state !== "running") await audioContext().resume().catch(() => {});
    return audioContext().state === "running";
  }
  play() {
    if (this.transport.playing || this.waiting) return;
    const t = this.transport.now() >= this.transport.duration - 0.03 ? 0 : this.transport.now();
    this.transport.play();
    this.start(t);
    this.onPlaying?.(true);
  }
  pause() {
    if (this.waiting) { this.waiting = false; this.onPlaying?.(false); return; }
    if (!this.transport.playing) return;
    this.transport.pause();
    for (const p of this.players) p?.silence();
    this.onPlaying?.(false);
  }
  toggle() { if (this.transport.playing || this.waiting) this.pause(); else this.play(); }
  seek(t: number) {
    const to = Math.min(Math.max(0, t), Math.max(0, this.transport.duration));
    if (this.transport.playing) this.start(to);
    else this.transport.pin(to);
  }
  dispose() {
    cancelAnimationFrame(this.raf);
    audioContext().removeEventListener("statechange", this.resync);
    this.players.forEach((p) => p?.dispose());
    this.ticks.clear();
  }
}
