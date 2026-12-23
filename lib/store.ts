"use client";
/** The room: one open film, what is live, and everything the interface can do to it. */
import initSqlJs, { type SqlJsStatic } from "sql.js";
import { useRef, useSyncExternalStore } from "react";
import { Later, painted } from "./after-paint.ts";
import { clock, findSame, quote, type Landing } from "./cut/align.ts";
import { applyProposal, type Proposal } from "./cut/assemble.ts";
import { codeLayers } from "./cut/cards.ts";
import { composeLocally } from "./cut/composer.ts";
import { CutDoc } from "./cut/doc.ts";
import { toFcpxml } from "./cut/fcpxml.ts";
import { gunzip, zipped } from "./cut/pack.ts";
import { KEY, activeCutOf, commentsOf, cutsOf, optionLabel, optionsOf, slotsOf, verdictOf } from "./cut/meta.ts";
import { resolve } from "./cut/resolve.ts";
import type { Comment, Graph, NamedCut, Plan, Switches, Verdict } from "./cut/types.ts";
import { newFilmFromVideo } from "./cut/upload.ts";
import { save, sizeOf, zip } from "./download.ts";
import type { Mp4Request } from "./export/mp4-browser.ts";
import { linkOf, lookOnly, openLink, withoutLink, type Link } from "./follow.ts";
import { NoStorage, keyOf, loadFilm, loadTake, putAside, saveFilm, saveTake, type Saved } from "./persist.ts";
import { Director } from "./player/director.ts";
import { MediaLibrary, PLAYABLE, get, makeClip, type Clip, type Source } from "./player/media.ts";
import { Player } from "./player/player.ts";
import { grabThumbs } from "./player/thumbs.ts";

export type Mode = "stage" | "grid";
export type Tab = "transcript" | "proposals" | "comments";
export interface Hud { id: number; text: string; strong?: string }
/** One live graphic: the asset, and the page that draws it. */
export interface Card { id: string; html: string }
export interface Notice { text: string; action?: { label: string; run: () => void } }
export interface Job { label: string; progress: number | null; done?: boolean; cancel?: () => void }
export interface Draft { x: number; y: number; at: number; event: string | null; line: string | null; quote: string | null }
export interface State {
  status: "loading" | "ready" | "error";
  /** True once a decoded frame is on screen. The poster covers the picture until then. */
  started: boolean;
  /** Goes up when takes arrive, so waveforms and stills that need them are drawn again. */
  arrived: number;
  error: string | null;
  notice: Notice | null;
  saved: "clean" | "saving" | "saved" | "failed";
  fileName: string;
  sample: boolean;
  /** Came through a link. It can be watched and switched, but it is not edited, not kept here, and runs no code of its own. */
  shared: boolean;
  g: Graph;
  /** Which film is open, counted. What someone was typing for one film is thrown away when the next one comes. */
  film: number;
  /** Goes up when something was written to the file. Whoever shows the file itself draws again then. */
  version: number;
  /** The live graphics that may run, read once when the film opens, see codeLayers. Always the same list for the same film. */
  cards: Card[];
  cuts: NamedCut[];
  plans: Map<string, Plan>;
  live: Switches;
  cut: NamedCut | null;
  plan: Plan;
  thumbs: Map<string, string>;
  mode: Mode;
  tab: Tab;
  /** The side drawer. Closed until someone asks for it, or for something that lives in it. */
  drawer: boolean;
  playing: boolean;
  audible: boolean;
  muted: boolean;
  hud: Hud | null;
  commenting: boolean;
  draft: Draft | null;
  focusComment: string | null;
  proposals: Proposal[];
  applied: Record<string, string>;
  proposalNote: string | null;
  proposalFor: string | null;
  ffmpeg: boolean;
  job: Job | null;
  /** The room is changing films. Says so at once, long before the other film is here. */
  busy: boolean;
  inspector: boolean;
}

const SAMPLE = "/samples/default/";
/** The most a dropped .cut may weigh. It holds a tree and its history, never the takes. */
const CUT_MAX = 64 * 1024 * 1024;
let sqlite: Promise<SqlJsStatic> | null = null;
const SQL = () => (sqlite ??= initSqlJs({ locateFile: () => "/sql-wasm.wasm" }));

const empty: State = {
  status: "loading", started: false, arrived: 0, error: null, notice: null, saved: "clean", fileName: "film.cut", sample: true, shared: false,
  g: null as unknown as Graph, film: 0, version: 0, cards: [], cuts: [], plans: new Map(), live: {}, cut: null, plan: null as unknown as Plan, thumbs: new Map(),
  mode: "stage", tab: "transcript", drawer: false, playing: false, audible: false, muted: false, hud: null, commenting: false, draft: null, focusComment: null,
  proposals: [], applied: {}, proposalNote: null, proposalFor: null,
  ffmpeg: false, job: null, busy: false, inspector: false,
};
/** File names keep the letters of any language. */
const fileSlug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "film";
/** A title that is no text at all is turned down while the last film is still whole. */
const titleOf = (g: Graph) => { try { return String(g.film.meta.title ?? "film"); } catch { throw new Error("The title in this file cannot be read."); } };
const same = (a: Switches, b: Switches) => Object.keys(a).every((k) => a[k] === b[k]) && Object.keys(b).every((k) => k in a);
const idle = (fn: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 1));
const quiet = <T,>(p: Promise<T>, ms: number, otherwise: T) => Promise.race([p.catch(() => otherwise), new Promise<T>((ok) => setTimeout(() => ok(otherwise), ms))]);
const assetsOf = (p: Plan) => [...p.segments.flatMap((s) => [s.picture?.asset, s.sound?.asset]), ...p.overlays.map((o) => o.leaves[0]?.asset)].filter((x): x is string => !!x);

let bundle: Promise<Uint8Array> | null = null;
const bundledFilm = () => (bundle ??= get(`${SAMPLE}film.cut.gz`).then(async (res) => {
  if (!res.ok) throw new Error("The bundled film could not be loaded.");
  const file = new Uint8Array(await res.arrayBuffer());
  return zipped(file) ? gunzip(file, CUT_MAX) : file; // some hosts unpack .gz on the way out, so look at the bytes instead of the name
}).catch((e) => { bundle = null; throw e; }));

/** What the room works out from a film before it can show it, see `study`. */
interface Studied { g: Graph; active: NamedCut | null; live: Switches; cards: Card[]; fileName: string }
/** `full` says that a take of it found no room in this browser. */
interface Opening { doc: CutDoc; studied: Studied; sources: Map<string, Source>; takes?: Record<string, string>; sample: boolean; shared?: boolean; clips?: Clip[]; saved?: Saved; full?: boolean }
/** Everything an export is made of, as it was at the moment of the press. */
interface Shot { g: Graph; plan: Plan; live: Switches; sample: boolean; title: string; project: string; stem: string; fileName: string; ready: string | null; bytes: Uint8Array<ArrayBuffer> | null }

/** The two heavy things the room is handed rather than makes: the database engine, and the renderer nobody loads before they export. */
interface Tools { sql: () => Promise<SqlJsStatic>; render: (job: Mp4Request) => Promise<{ blob: Blob; skipped: number }> }

/** The film that leaves could not be put away, so it does not leave. `next` is what helps: trying again, something else, or nothing. */
class NotAside extends Error { readonly next?: "again" | Notice["action"]; constructor(message: string, next?: "again" | Notice["action"]) { super(message); this.next = next; } }
/** What changes the film. While the room changes films none of it is taken. A film that came through a link never takes it. Playing a mix that is already a cut is fine, and so is putting the pin away. */
const EDITS = ["renameCut", "removeCut", "verdict", "resolveComment", "propose", "accept", "renameLine", "startComment", "saveDraft", "keepMix", "reset"] as const;

export class Room {
  private tools: Tools;
  constructor(tools: Partial<Tools> = {}) {
    this.tools = { sql: SQL, render: async (job) => (await import("./export/mp4-browser.ts")).renderMp4(job), ...tools };
    lookOnly<Room>(this, [...EDITS], (name, args) => {
      const { shared, cuts, live, commenting, busy } = this.state;
      if (busy) { this.say("Changing films", "try again in a moment"); return true; }
      if (!shared || (name === "startComment" && !(args[0] ?? !commenting)) || (name === "keepMix" && cuts.some((c) => same(c.switches, (args[0] as Switches) ?? live)))) return false;
      this.tell("This film is shared for watching. To change it, export the .cut and open that.");
      return true;
    });
  }
  state = empty;
  /** The open file as it is. Reading it changes nothing, so this is the one to draw from. The room closes it when another one takes its place. */
  file!: CutDoc;
  /** Switches are written down after the picture has changed. Anyone who opens the file finds them in it. */
  private later = new Later();
  /** The open file with everything owed to it written down. Not for drawing: asking for it may write. */
  get doc() { this.later.settle(); return this.file; }
  /**
   * Goes up the moment someone asks for a film: the page itself, a link, a drop, a reset. Whatever was started for an
   * earlier request sees that after each wait, lets go of what it opened, and touches nothing.
   */
  private docEpoch = 0;
  /** The request that the film on screen came from. What was started for an earlier film sees that, and leaves this one alone. */
  private epoch = 0;
  /** The second half of a press, after its answer is on screen. The next switch waits for it, so nothing trades places. */
  private then = new Later();
  private next(fn: () => void) { this.then.add(fn); this.keep(); }
  media = new MediaLibrary();
  director: Director | null = null;
  private listeners = new Set<() => void>();
  private hudSeq = 0;
  private booting: Promise<void> | null = null;
  /** Asset id to its key in this browser's store. Empty for the bundled film. */
  private takes: Record<string, string> = {};

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  set(patch: Partial<State>) {
    if ((Object.keys(patch) as (keyof State)[]).every((k) => Object.is(patch[k], this.state[k]))) return;
    this.state = { ...this.state, ...patch }; for (const fn of this.listeners) fn();
  }
  tell(text: string, action?: Notice["action"]) { this.set({ notice: { text, action } }); }
  /** Good news with a way back. It leaves on its own, unlike a problem. */
  private tellOnce(text: string, action?: Notice["action"]) { this.tell(text, action); const { notice } = this.state; setTimeout(() => { if (this.state.notice === notice) this.set({ notice: null }); }, 7000); }

  // ---- opening films ----
  boot(): Promise<void> {
    if (!this.booting) return (this.booting = this.start());
    // The page was taken down and put back. A shared film is watched again, also when it had not arrived yet.
    if (!this.following && !this.state.busy && linkOf(location) && (this.state.shared || this.state.status === "loading")) void this.first();
    return this.booting;
  }
  private async start() {
    this.director = new Director(this.media);
    this.director.onPlaying = (playing) => this.set({ playing });
    let redraw: ReturnType<typeof setTimeout> | undefined;
    this.media.onArrive = () => {
      this.director!.arrived();
      redraw ??= setTimeout(() => { redraw = undefined; if (this.state.status === "ready") { this.set({ arrived: this.state.arrived + 1 }); void this.addThumbs(); } }, 120);
    };
    const flush = () => { if (this.keeping) void this.flush(); };
    addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
    // An earlier version could remember a model key here. Nothing reads it any more, so it should not stay.
    try { localStorage.removeItem("altcuts.ai"); sessionStorage.removeItem("altcuts.ai"); } catch { /* private mode */ }
    await this.first();
    void fetch("/api/export-mp4").then((r) => r.json()).then((x) => this.set({ ffmpeg: !!x.ffmpeg })).catch(() => {});
  }
  /** Open what this page was opened for: the film in the link, or the one this browser kept, or the bundled one. */
  private async first(epoch = ++this.docEpoch) {
    const stale = () => epoch !== this.docEpoch;
    try {
      const link = linkOf(location);
      if (link) await this.openShared(link, epoch);
      else {
        const read = await quiet(this.writing.then(() => loadFilm("current")).then((film) => ({ film })), 2500, null), saved = read?.film;
        const next = (saved && (await this.restored(saved, stale))) ?? (stale() ? null : await this.sampleFilm());
        if (!next || stale()) { next?.doc.close(); return; }
        this.enter(next, epoch);
        this.unread = !next.saved && (!read || !!saved);
      }
      if (!stale()) this.director!.play();
    } catch (e) { if (!stale()) this.set({ status: "error", error: (e as Error).message }); }
  }

  // ---- a film that came through a link, see follow.ts ----
  private following: AbortController | null = null;
  /** Stop watching: the request on its way, the next one, and every listener. The film stays on screen. */
  unfollow() { this.following?.abort(); this.following = null; }
  private async openShared(link: Link, epoch: number) {
    this.unfollow();
    const mine = (this.following = new AbortController()), sql = await this.tools.sql();
    if (mine.signal.aborted) return;
    await openLink(link, {
      sql, sample: bundledFilm, tell: (text) => this.tell(text),
      show: async (doc, fresh) => {
        try {
          const { sources } = fresh ? await this.locate(doc.graph()) : { sources: null };
          if (mine.signal.aborted || epoch !== (fresh ? this.docEpoch : this.epoch)) { doc.close(); return false; }
          if (!sources && this.state.busy) { doc.close(); return false; } // another film is on its way, and this one is asked for again if it stays
          if (sources) this.enter({ doc, studied: this.study(doc, true), sources, sample: true, shared: true }, epoch); else this.newer(doc);
          return true;
        } catch (e) { if (this.file !== doc) doc.close(); throw e; }
      },
    }, mine.signal);
  }
  /** The film on screen has a newer version. A new cut plays by itself, unless the person is busy with what is there. */
  private newer(doc: CutDoc) {
    this.then.settle();
    this.later.settle(); // what is still owed was meant for the version that leaves
    const { cuts, playing, mode, shared } = this.state, had = new Set(cuts.map((c) => c.id)), old = this.file;
    this.file = doc;
    try { this.refresh(); } catch (e) { this.file = old; throw e; }
    old.close();
    const { g, live, cut: on } = this.state;
    this.set({ cards: codeLayers(doc, g, shared) });
    if (activeCutOf(g) !== (on?.id ?? null)) this.note(live, on); // the file names its newest cut, and this one plays
    const cut = this.state.cuts.findLast((c) => !had.has(c.id));
    if (!cut) return;
    const play = () => {
      const now = this.state.cuts.find((c) => c.id === cut.id); // the film may have moved on since
      if (now) { this.setMode("stage"); this.playCut(now); this.director!.play(); }
    };
    if (playing && mode === "stage") { play(); this.say(`${cut.name} just arrived`, `press ${this.state.cuts.length}`); }
    else this.tell(`${cut.name} just arrived.`, { label: "Play it", run: () => { this.set({ notice: null }); play(); } });
    void this.addThumbs();
  }

  private async sampleFilm(): Promise<Opening> {
    const [sql, bytes] = await Promise.all([this.tools.sql(), bundledFilm()]), doc = CutDoc.open(sql, bytes);
    try { return { doc, studied: this.study(doc), sources: (await this.locate(doc.graph())).sources, sample: true }; } catch (e) { doc.close(); throw e; }
  }
  /** What this browser kept, ready to open. Null when the takes are gone. */
  private async restored(saved: Saved, stale: () => boolean): Promise<Opening | null> {
    let doc: CutDoc | null = null;
    try {
      doc = CutDoc.open(await this.tools.sql(), saved.bytes);
      const { sources, missing } = await this.locate(doc.graph(), saved.media);
      if (missing.length) { if (!stale()) this.tell(`Your last film could not be reopened. This browser no longer holds ${missing[0]}.`); doc.close(); return null; }
      doc.log.push(...saved.log);
      return { doc, studied: this.study(doc), sources, takes: saved.media, sample: saved.sample, saved };
    } catch { doc?.close(); return null; }
  }
  /** Addresses of the takes that ship with the app. */
  private shipped: Promise<Set<string>> | null = null;
  private bundledTakes() {
    return (this.shipped ??= (async () => {
      const doc = CutDoc.open(await this.tools.sql(), await bundledFilm());
      try { return new Set([...doc.graph().assets.values()].flatMap((a) => a.uri ?? [])); } finally { doc.close(); }
    })().catch((e) => { this.shipped = null; throw e; }));
  }
  /**
   * Find a file for every take: the ones dropped now, then the ones this browser kept, then the bundled ones.
   * Addresses inside a .cut are never fetched, since the file may come from anyone.
   */
  private async locate(g: Graph, takes: Record<string, string> = {}, local: File[] = []) {
    const sources = new Map<string, Source>(), missing: string[] = [], list = [...g.assets.values()].filter((a) => a.uri && PLAYABLE.has(a.kind));
    const base = (u: string) => u.split(/[\\/]/).at(-1)!, own = new Set(list.map((a) => a.uri!));
    const bundled = [...own].some((u) => u.startsWith("media/")) ? await this.bundledTakes() : new Set<string>();
    for (const a of list) {
      const file = local.find((f) => f.name === base(a.uri!)), key = takes[a.id] ?? (a.meta[KEY.take] as string | undefined) ?? a.sha256;
      const kept = file ?? (bundled.has(a.uri!) || !key ? undefined : await loadTake(key));
      if (kept) sources.set(a.id, { blob: kept });
      else if (bundled.has(a.uri!)) sources.set(a.id, { url: SAMPLE + a.uri });
      else missing.push(base(a.uri!));
    }
    return { sources, missing };
  }

  /** What the room works out from a film before it can show it. A file that is bent out of shape fails here, while the last film is still whole. */
  private study(doc: CutDoc, shared = false): Studied {
    const g = doc.graph(), cuts = cutsOf(g), active = cuts.find((c) => c.id === activeCutOf(g)) ?? null;
    const live = active?.switches ?? Object.fromEntries([...g.nodes.values()].filter((n) => n.kind === "switch").map((n) => [n.id, n.active ?? optionsOf(g, n.id)[0]?.optionKey ?? ""]));
    for (const c of cuts) { this.plan(g, c.switches); same(c.switches, live); }
    this.plan(g, live);
    return { g, active, live, cards: codeLayers(doc, g, shared), fileName: `${fileSlug(titleOf(g))}.cut` };
  }
  /**
   * From here on the room belongs to another film. Only the newest request gets this far, and nothing in here waits.
   * Returns what had to stop for that, to be said out loud.
   */
  private enter({ doc, studied, sources, takes = {}, sample, shared = false, clips, saved, full = false }: Opening, epoch: number) {
    this.then.settle();
    this.later.settle(); // the last film gets what was still owed to it
    const old = this.file as CutDoc | undefined, { g, active, live, cards, fileName } = studied, director = this.director!;
    if (!shared) { this.unfollow(); if (linkOf(location)) history.replaceState(null, "", withoutLink(location.href)); }
    this.epoch = epoch;
    clearTimeout(this.keeping); // what is still to be written belongs to the film that leaves, see setAside
    this.keeping = undefined;
    this.owed = this.unread = false;
    this.turn++;
    // An export has stopped already, when the change began. What still runs was meant for the film that leaves now.
    const { job } = this.state, stopped = [this.stopped, job && !job.done && job.cancel ? `${job.label} was stopped.` : ""].filter(Boolean).join(" ");
    this.stopped = "";
    job?.cancel?.();
    director.pause();
    const kept = this.media.reset(g, sources, clips);
    if (!kept) for (const p of director.players) p?.reset();
    this.file = doc;
    if (old !== doc) old?.close();
    this.takes = takes;
    this.full = full;
    this.slotStart = null;
    const room = saved?.room;
    this.set({
      status: "ready", film: this.epoch, started: kept && this.state.started, error: null, notice: this.state.status === "ready" ? null : this.state.notice, fileName, sample, shared, cut: null, cards, saved: saved ? "saved" : "clean",
      mode: "stage", tab: (room?.tab as Tab) ?? "transcript", draft: null, commenting: false, focusComment: null, hud: null, thumbs: new Map(),
      proposals: room?.proposals ?? [], applied: room?.applied ?? {}, proposalNote: room?.proposalNote ?? null, proposalFor: room?.proposalFor ?? null,
    });
    this.refresh(live, active?.id);
    const at = saved ? Math.min(saved.time, Math.max(0, this.state.plan.duration - 0.5)) : 0;
    director.onFirstFrame = () => { this.set({ started: true }); performance.mark("altcuts:first-frame"); };
    director.setPlans([this.state.plan], at);
    void this.loadTakes(at);
    return stopped;
  }
  /** What is on screen first, then where the number keys lead, then the rest. */
  private async loadTakes(at: number) {
    const { media, epoch } = this, { plan, cuts, plans } = this.state, all = cuts.map((c) => plans.get(c.id)!);
    await media.ensure(Player.needs(plan, at));
    if (this.epoch !== epoch) return;
    await media.fill([...all.slice(0, 9).flatMap((p) => Player.needs(p, 0)), ...assetsOf(plan), ...all.flatMap(assetsOf)]);
    if (this.epoch !== epoch) return;
    performance.mark("altcuts:all-takes");
    void this.addThumbs(); // takes that were already here announce nothing
    if (media.failed.length) this.tell(`${media.failed.length} ${media.failed.length === 1 ? "take" : "takes"} could not be loaded.`, { label: "Try again", run: () => { this.set({ notice: null }); void this.loadTakes(this.director!.transport.now()); } });
  }

  private drawing = false;
  private async addThumbs() {
    if (this.drawing) return;
    this.drawing = true;
    try {
      const { epoch } = this, { g } = this.state, want = new Map<string, { asset: string; at: number }>();
      for (const s of slotsOf(g)) for (const o of optionsOf(g, s.switch)) {
        const id = `${s.switch}/${o.optionKey}`;
        if (this.state.thumbs.has(id)) continue;
        const p = resolve(g, { [s.switch]: o.optionKey! }), w = p.switches.find((x) => x.id === s.switch);
        const seg = w && p.segments.find((x) => x.start >= w.start - 1e-6 && x.picture);
        if (seg?.picture && this.media.get(seg.picture.asset)) want.set(id, { asset: seg.picture.asset, at: seg.picture.in + Math.min(1.2, (seg.end - seg.start) * 0.4) });
      }
      if (!want.size) return;
      const got = await grabThumbs(this.media, want);
      if (this.epoch === epoch && got.size) this.set({ thumbs: new Map([...this.state.thumbs, ...got]) });
      else if (this.epoch === epoch) return;
    } finally { this.drawing = false; }
    void this.addThumbs(); // more takes may have arrived meanwhile
  }

  async open(files: File[]) {
    const file = files.find((f) => /\.cut$/i.test(f.name)) ?? files[0];
    if (!file) return;
    if (this.state.busy) { this.say("Changing films", "try again in a moment"); return; } // two at once would push out the film that was put aside before
    if (this.state.status === "loading") this.unfollow(); // the film that was on its way is not wanted any more
    await this.changing((epoch, stale) => this.bring(file, files, epoch, stale));
  }
  private async bring(file: File, files: File[], epoch: number, stale: () => boolean) {
    let doc: CutDoc | null = null, clip: Clip | null = null, note: Job | null = null;
    let full = false;
    const noRoom = () => { full = true; }, instead = `${file.name} was not opened`;
    const heard = () => { if (note && this.state.job === note) this.set({ job: null }); };
    try {
      const sql = await this.tools.sql();
      if (stale()) return;
      let next: Opening, said: [string, string?], code = 0;
      if (/\.cut$/i.test(file.name)) {
        if (file.size > CUT_MAX) throw new Error(`${file.name} is larger than ${sizeOf(CUT_MAX)}. A .cut holds no video, so this is something else.`);
        doc = CutDoc.open(sql, new Uint8Array(await file.arrayBuffer()));
        const g = doc.graph(), local = files.filter((f) => f !== file), { sources, missing } = await this.locate(g, {}, local);
        if (stale()) return;
        if (missing.length) {
          this.tell(`${file.name} needs its video: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? "\u2026" : ""}`, { label: "Choose it", run: () => { this.set({ notice: null }); void pickFiles("video/*,audio/*,image/*").then((more) => { if (more.length) void this.open([file, ...local, ...more]); }); } });
          return;
        }
        const studied = this.study(doc), takes: Record<string, string> = {};
        await this.mayLeave(stale, instead); // a film that will be turned down may not touch the takes either
        // A file that was dropped is kept under what is in it. The .cut may name a take that only shares its file name.
        for (const [id, s] of sources) if ("blob" in s) takes[id] = await this.store(s.blob, g.assets.get(id)!.uri!, local.includes(s.blob as File) ? null : (g.assets.get(id)!.meta[KEY.take] as string | undefined) ?? null, noRoom);
        next = { doc, studied, sources, takes, sample: !Object.keys(takes).length };
        said = [`Opened ${file.name}`, `${cutsOf(g).length} cuts, ${commentsOf(g).length} comments`];
        code = [...g.assets.values()].filter((a) => a.kind === "code" && a.blob).length;
      } else if (file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
        await this.mayLeave(stale, instead);
        this.set({ job: (note = { label: `Listening to ${file.name}`, progress: null }) });
        const info = await probe(file);
        clip = await makeClip("source", file, true);
        const sha256 = await keyOf(file), take = await this.store(file, file.name, sha256, noRoom);
        if (stale()) return;
        const made = newFilmFromVideo(sql, { name: file.name, ...info, hasSound: !!clip.sound || file.size >= 400e6, peaks: clip.peaks, sha256, take });
        doc = made.doc;
        next = { doc, studied: this.study(doc), sources: new Map([["source", { blob: file }]]), takes: { source: take }, sample: false, clips: [clip] };
        said = [made.spoken ? `Found ${made.phrases} phrases` : "No clear speech found, split evenly", "3 cuts ready"];
      } else throw new Error("Drop a video, or a .cut file.");
      heard();
      const film: Saved = { bytes: next.doc.export(), sample: next.sample, media: next.takes ?? {}, log: next.doc.log.slice(0, 200), time: 0, room: { tab: "transcript", proposals: [], applied: {}, proposalNote: null, proposalFor: null }, at: Date.now() };
      const { back, kept } = await this.setAside(stale, instead, film);
      if (stale()) return;
      // It is written down already. A second write would only land on top of what another page saved since.
      const stopped = this.enter({ ...next, full, saved: kept ? film : undefined }, epoch);
      doc = clip = null; // the room holds them now
      if (!kept) this.keep();
      this.say(...said);
      const dark = code > this.state.cards.length && "Live graphics that did not come with this app are switched off.";
      if (back || dark || stopped) this.tellOnce([(back || dark) && `Opened ${file.name}.`, back && "Your last film is kept.", dark, stopped].filter(Boolean).join(" "), back);
      if (kept && this.full) this.unkept();
      this.director!.play();
    } catch (e) { if (!stale()) this.refused(e as Error, () => this.open(files)); }
    finally {
      heard();
      doc?.close();
      if (clip) URL.revokeObjectURL(clip.url);
      // Nothing came of it, and the page is still empty: open what it was going to open.
      if (!stale() && this.state.status === "loading") await this.first(epoch);
    }
  }
  /** Put one take in this browser's store. A full disk must not stop anyone from editing. */
  private async store(blob: Blob, name: string, key: string | null, noRoom: () => void) {
    const id = key ?? (await keyOf(blob)) ?? `take-${crypto.randomUUID?.() ?? Date.now().toString(36)}`;
    await saveTake(id, blob, name).catch(noRoom);
    return id;
  }
  /** A take of the film on screen is not in this browser, so that film is never called saved. */
  private full = false;
  /** Why the other film is not here, with a way to try once more when that can help. */
  private refused(e: Error, again: () => unknown) {
    const next = e instanceof NotAside ? e.next : undefined;
    this.tell(e.message || "This file could not be opened.", next === "again" ? { label: "Try again", run: () => { this.set({ notice: null }); void again(); } } : next);
  }

  // ---- keeping the film in this browser ----
  private keeping: ReturnType<typeof setTimeout> | undefined;
  private lastKeep = -1e9;
  /** Everything that happens to the kept film, one after the other. */
  private writing: Promise<void> = Promise.resolve();
  /** Something changed while the room was changing films. It is written once the room is open again, if the film is still here. */
  private owed = false;
  /**
   * This browser may hold a film that is not the one on screen: it could not be read when the page opened, or its takes
   * are gone. The first save puts it aside instead of writing over it.
   */
  private unread = false;
  /**
   * It was like that, with edits on top, when someone asked for another film. Then two films would leave at once, and
   * only one can be put aside. A save may still land before the other film is ready, which is too late to have been read.
   */
  private torn = false;
  private get back(): NonNullable<Notice["action"]> { return { label: "Go back", run: () => void this.changing((epoch, stale) => this.goBack(epoch, stale)) }; }
  private snapshot(): Saved {
    this.then.settle(); // half a press is never written down
    const { tab, proposals, applied, proposalNote, proposalFor, sample } = this.state;
    return { bytes: this.doc.export(), sample, media: this.takes, log: this.doc.log.slice(0, 200), time: this.director!.transport.now(), room: { tab, proposals, applied, proposalNote, proposalFor }, at: Date.now() };
  }
  /** Something changed. Write it soon, and at most about twice a second. */
  keep() {
    if (this.state.shared) return; // what is kept here is the person's own film
    if (this.state.saved !== "saving") this.set({ saved: "saving" });
    if (this.state.busy) { this.owed = true; return; }
    if (this.keeping) return;
    const mine = (this.keeping = setTimeout(() => idle(() => { if (this.keeping === mine) void this.flush(); }), Math.max(80, 600 - (performance.now() - this.lastKeep))));
  }
  /**
   * Write the open film down. Both here and when its turn comes, it has to be the person's own film and the one that
   * is on screen: a film from a link must never land on top of what this browser keeps.
   */
  private flush() {
    clearTimeout(this.keeping);
    this.keeping = undefined;
    if (this.state.shared || this.state.status !== "ready") return this.writing;
    this.lastKeep = performance.now();
    const film = this.snapshot(), { epoch } = this, stale = () => epoch !== this.epoch || this.state.shared;
    return (this.writing = this.writing.then(async () => {
      if (stale()) return;
      if (!this.unread) return saveFilm("current", film);
      const found = await putAside(null, film);
      this.unread = false;
      if (!found) this.torn = false; // there was no other film after all
      if (found && !stale()) this.tellOnce("The film that was kept here before is still kept.", this.back);
    }).then(
      () => { if (stale()) return; if (!this.keeping && !this.owed) this.set({ saved: this.full ? "failed" : "saved" }); if (this.full) throw new Error("full"); },
    ).catch(() => { if (!stale()) this.unkept(); }));
  }
  private unkept() {
    if (this.state.saved === "failed" && this.warned) return;
    this.warned = true;
    this.set({ saved: "failed" });
    this.tell("This browser has no room to keep the film. Download the .cut before you close the tab.");
  }
  private warned = false;
  /**
   * Keep the person's film as the previous one, so opening another can be taken back. When it is not the one on screen,
   * because a link is, or because nothing is yet, it is the one this browser holds. `next` takes its place in the
   * same step, or "drop" clears it, and `kept` says that this was written. The room is closed for edits from before the
   * copy is taken until the other film is here, so the copy is whole.
   *
   * Throws when it cannot be read or written. Then nothing in this browser has changed, and nothing on screen may either.
   */
  private async setAside(stale: () => boolean, instead: string, next: Saved | "drop"): Promise<{ back?: Notice["action"]; kept: boolean }> {
    await this.mayLeave(stale, instead);
    // A film that is written down already is taken from the store, where another page may have saved a later one.
    const { status, shared, saved } = this.state, own = status === "ready" && !shared && saved !== "clean", film = own && saved !== "saved" ? this.snapshot() : null;
    const put = this.writing.then(() => (stale() ? false : putAside(film, next)));
    this.writing = put.then(() => {}, () => {});
    try { return { back: (await put) ? this.back : undefined, kept: true }; } catch (e) {
      if (!(e instanceof NoStorage)) throw new NotAside(own ? `Your film could not be put aside, so ${instead}. Download the .cut to be safe, make room in this browser, then try again.` : `The film this browser keeps could not be put aside, so ${instead}. Make room in this browser, then try again.`, "again");
      if (own) throw new NotAside(`This browser keeps no films, and the one on screen would be lost, so ${instead}. Download the .cut, reload the page, then try again.`);
      return { kept: false };
    }
  }
  /** Writes down what is still owed to the film on screen, then throws when it may not leave at all. Nothing else is written before this. */
  private async mayLeave(stale: () => boolean, instead: string) {
    // What was changed last is written first, so nothing is lost if the other film never comes.
    await (this.keeping ? this.flush() : this.writing);
    if (this.torn && !stale()) throw this.unread
      ? new NotAside(`The film this browser keeps could not be opened, and your changes here are not saved, so ${instead}. Download the .cut to be safe, or save again first.`, { label: "Save again", run: () => { this.set({ notice: null }); this.keep(); } })
      : new NotAside(`The film that was kept here before is still kept, but only until another one leaves, so ${instead}. Go back to it now, or do that again to let it go.`, this.back);
  }
  private async goBack(epoch: number, stale: () => boolean) {
    const { notice } = this.state;
    let next: Opening | null | undefined;
    try { const film = await loadFilm("previous"); next = film && (await this.restored(film, stale)); } catch {
      if (!stale()) this.tell("The last film could not be read just now.", { ...this.back, label: "Try again" });
      return;
    }
    if (stale()) { next?.doc.close(); return; }
    if (!next) { if (this.state.notice === notice) this.tell("The last film is no longer here."); return; } // or it has been said why
    const stopped = this.enter(next, epoch);
    this.set({ notice: null });
    if (stopped) this.tellOnce(stopped);
    this.keep();
    this.director!.play();
  }
  /**
   * Swapping one film for another takes a while, so the room shows it first and does it after. Until then the
   * film is closed for edits: one made now would land in a film that has already been put away. Another press is
   * not heard either, and neither is another file.
   */
  private async changing(fn: (epoch: number, stale: () => boolean) => Promise<void>) {
    if (this.state.busy) return;
    this.then.settle(); // what was pressed before still belongs to this film
    const epoch = ++this.docEpoch, stale = () => epoch !== this.docEpoch;
    this.closed = new Promise((ok) => { this.unlatch = ok; });
    this.torn = this.unread && this.state.saved !== "clean";
    this.stopExport();
    this.set({ busy: true });
    try { await painted(); if (!stale()) await fn(epoch, stale); } finally { if (!stale()) this.reopen(); }
  }
  private reopen() {
    this.set({ busy: false });
    this.unlatch();
    // The other film never came, and the export is gone all the same.
    if (this.stopped) { const { notice } = this.state, said = this.stopped; this.stopped = ""; if (notice) this.tell(`${notice.text} ${said}`, notice.action); else this.tellOnce(said); }
    if (this.owed) { this.owed = false; this.keep(); }
  }
  /** Settles when the room is open for edits. */
  private closed: Promise<void> = Promise.resolve();
  private unlatch = () => {};
  reset() { return this.changing((epoch, stale) => this.restart(epoch, stale)); }
  private async restart(epoch: number, stale: () => boolean) {
    let next: Opening | null = null;
    try {
      // Fetch first: when that fails, the film on screen is still the one that is kept.
      next = await this.sampleFilm();
      const { back } = await this.setAside(stale, "nothing was reset", "drop");
      if (stale()) return;
      const stopped = this.enter(next, epoch);
      next = null;
      this.tellOnce(`Back to the bundled film.${stopped && ` ${stopped}`}`, back);
      this.director!.play();
    } catch (e) { if (!stale()) this.refused(e as Error, () => this.reset()); }
    finally { next?.doc.close(); }
  }

  /** One plan per set of switches, for as long as the film itself stays the same. */
  private planned: { g: Graph; plans: Map<string, Plan> } | null = null;
  private plan(g: Graph, live: Switches) {
    if (this.planned?.g !== g) this.planned = { g, plans: new Map() };
    const { plans } = this.planned, key = JSON.stringify(Object.entries(live).sort(([a], [b]) => (a < b ? -1 : 1)));
    let plan = plans.get(key);
    if (!plan) plans.set(key, (plan = resolve(g, live)));
    return plan;
  }
  /** Re-read the database and keep `live` playing. */
  private refresh(live: Switches = this.state.live, prefer = this.state.cut?.id) {
    const g = this.doc.graph(), cuts = cutsOf(g), plans = new Map(cuts.map((c) => [c.id, this.plan(g, c.switches)]));
    const cut = cuts.find((c) => c.id === prefer && same(c.switches, live)) ?? cuts.find((c) => same(c.switches, live)) ?? null;
    this.set({ g, version: this.state.version + 1, cuts, plans, live, cut, plan: cut ? plans.get(cut.id)! : this.plan(g, live) });
  }
  /** After an edit: read the file again and keep it. */
  private edited(live?: Switches) { this.refresh(live); this.keep(); }

  // ---- switching ----
  private hudTimer: ReturnType<typeof setTimeout> | undefined;
  say(text: string, strong?: string) {
    clearTimeout(this.hudTimer);
    this.set({ hud: { id: ++this.hudSeq, text, strong } });
    this.hudTimer = setTimeout(() => this.set({ hud: null }), 3200);
  }
  private turn = 0;
  /** Which option plays changes nothing else about the film, so the file is told later and need not be read again. */
  private note(live: Switches, cut: NamedCut | null) {
    const file = this.file;
    this.later.add(() => { file.setSwitches(live, cut); if (file === this.file) this.set({ version: this.state.version + 1 }); });
    this.keep();
  }
  private go(live: Switches, cut: NamedCut | null, message?: (l: Landing, to: number) => [string, string?]) {
    if (this.state.busy) return;
    this.then.settle();
    const { state, director, epoch } = this, from = state.plan, t = director!.transport.now(), turn = ++this.turn;
    if (same(live, state.live)) {
      if (cut && cut.id !== state.cut?.id) { this.set({ cut }); this.note(live, cut); }
      return;
    }
    const next = this.plan(state.g, live), land = findSame(from, t, next);
    if (state.mode === "stage") {
      // The take may still be on its way. Keep playing this cut until the other one can be shown.
      const need = director!.needs([next], land.time);
      if (need.length) {
        this.say(`Loading ${cut?.name ?? "that take"}`);
        void this.media.ensure(need).then(() => this.closed).then(() => { if (turn === this.turn && this.epoch === epoch) this.go(live, cut, message); });
        return;
      }
      // Picture and sound first, bookkeeping after: the switch must not wait for the database.
      director!.setPlans([next], land.time, t);
    } else director!.transport.pin(land.time);
    this.set({ live, cut, plan: next });
    this.note(live, cut);
    if (message) this.say(...message(land, land.time));
  }
  playCut(cut: NamedCut) {
    this.go({ ...cut.switches }, cut, (l) => l.kind === "moved" && l.lost ? [`Skipped \u201c${quote(l.lost.text, 36)}\u201d in ${cut.name}`, `jumped to ${clock(l.time)}`] : l.kind === "take" ? [`${cut.name}, another take`, "same word"] : [cut.name, "same word"]);
  }
  branch(sw: string, key: string) {
    if (this.state.busy) return;
    this.then.settle();
    const { g, live, cuts } = this.state, next = { ...live, [sw]: key }, name = optionLabel(g, sw, key);
    const t = this.director!.transport.now(), slot = this.state.plan.switches.find((s) => s.id === sw), inside = slot && t >= slot.start && t < slot.end;
    this.go(next, cuts.find((c) => same(c.switches, next)) ?? null, (l) => l.kind === "moved" && l.lost ? [`${name} skips \u201c${quote(l.lost.text, 36)}\u201d`, `jumped to ${clock(l.time)}`] : [name, inside ? "live now" : "waiting ahead"]);
  }
  /** A line the live cut left out: switch its slot to an option that says it. */
  bringBack(sw: string, line: string) {
    if (this.state.busy) return;
    const { g, live } = this.state;
    const node = optionsOf(g, sw).filter((o) => verdictOf(o.meta)?.tag !== "KILL").find((o) => resolve(g, { ...live, [sw]: o.optionKey! }).lines.some((l) => l.id === line && l.slot === sw));
    if (!node) return;
    this.branch(sw, node.optionKey!);
    const l = this.state.plan.lines.find((x) => x.id === line);
    if (l) this.seek(l.start);
  }
  /**
   * Leave the grid with a mix. The stage opens with the mix already on it, so it is drawn and cued once.
   * Writing it down as a cut comes one frame later.
   */
  assemble(switches: Switches) {
    if (this.state.busy) return;
    this.then.settle();
    this.leaveSlot();
    const hit = this.state.cuts.find((c) => same(c.switches, switches));
    if (hit) this.playCut(hit); else this.go({ ...switches }, null);
    this.setMode("stage");
    if (!hit && !this.state.shared) this.next(() => this.keepMix(switches)); // a shared film takes no new cut, but any mix of it can be watched
  }
  keepMix(switches: Switches = this.state.live, name?: string) {
    if (this.state.busy) return null;
    const { g, cuts, live } = this.state, used = new Set(cuts.map((c) => c.name));
    const hit = cuts.find((c) => same(c.switches, switches));
    if (hit) { this.playCut(hit); return hit; }
    let title = name ?? "Assembled";
    for (let i = 2; used.has(title); i++) title = `${name ?? "Assembled"} ${i}`;
    const bet = slotsOf(g).map((s) => `${s.label}: ${optionLabel(g, s.switch, switches[s.switch])}`).join(", ");
    const cut = this.doc.edit(`Save cut: ${title}`, () => this.doc.saveCut({ name: title, switches: { ...switches }, bet, origin: "assembled" }), { author: "you" });
    this.edited(live);
    const kept = this.state.cuts.find((c) => c.id === cut.id)!;
    // It may be playing already. Then nothing has to move, and only its name is new.
    if (same(switches, live)) { this.set({ cut: kept }); this.note(live, kept); } else this.playCut(kept);
    this.say(`${title} saved to the .cut file`, `press ${this.state.cuts.length}`);
    return cut;
  }
  /** `film` is the one that was open when the typing began. Two films may well have a cut by the same id. */
  renameCut(id: string, name: string, film = this.epoch) {
    if (name.trim() && !this.state.busy && film === this.epoch) { this.doc.renameCut(id, name.trim().slice(0, 40)); this.edited(); }
  }
  removeCut(id: string) { if (this.state.busy) return; this.doc.removeCut(id); this.edited(); }

  verdict(sw: string, key: string, tag: Verdict | null, reason = "") {
    if (this.state.busy) return;
    const { g, live } = this.state, label = optionLabel(g, sw, key);
    this.doc.setVerdict(sw, key, tag, reason);
    this.edited();
    if (tag === "KILL" && live[sw] === key) {
      const next = optionsOf(this.state.g, sw).find((o) => o.optionKey !== key && verdictOf(o.meta)?.tag !== "KILL");
      if (next) { this.branch(sw, next.optionKey!); this.say(`Killed ${label}`, `now on ${optionLabel(this.state.g, sw, next.optionKey!)}`); return; }
    }
    this.say(tag ? `${tag} ${label}` : `${label} is open again`, "written to .cut");
  }

  // ---- transport ----
  seek(t: number) { this.director!.seek(t); }
  toggle() { void this.unlock(); this.director!.toggle(); }
  async unlock() { if (!this.state.audible && (await this.director?.unlock())) this.set({ audible: true }); }
  mute(muted: boolean) { this.set({ muted }); this.director?.players[0]?.setGain(muted ? 0 : 1); }
  /** Where the grid's clock starts inside the film, when it is auditioning a single slot. */
  slotStart: number | null = null;
  /** From the time inside one slot back to the time inside the film. */
  private leaveSlot() {
    if (this.slotStart === null) return;
    const tr = this.director!.transport;
    tr.pin(this.slotStart + Math.min(tr.now(), tr.duration));
    this.slotStart = null;
  }
  setMode(mode: Mode) {
    this.then.settle();
    if (mode === this.state.mode) return;
    this.leaveSlot();
    this.set({ mode, commenting: false, draft: null });
  }

  /** Slide the drawer out on one of its tabs. Asking for the open one again puts it away. */
  openTab(tab: Tab, toggle = false) {
    if (this.state.mode !== "stage") this.setMode("stage");
    this.set(toggle && this.state.drawer && this.state.tab === tab ? { drawer: false } : { tab, drawer: true });
  }

  // ---- comments ----
  startComment(on = !this.state.commenting) {
    if (on && this.state.mode !== "stage") this.setMode("stage");
    this.set({ commenting: on, draft: null });
  }
  placeDraft(x: number, y: number) {
    this.director!.pause();
    const { plan } = this.state, t = this.director!.transport.now();
    const line = plan.lines.findLast((l) => l.start <= t + 0.05) ?? plan.lines[0] ?? null, word = line?.words.findLast((w) => w.start <= t + 0.05) ?? line?.words[0];
    this.set({ draft: { x, y, at: t, event: word?.event ?? null, line: line?.id ?? null, quote: word?.text.replace(/[.,]+$/, "") ?? line?.text ?? null } });
  }
  saveDraft(text: string) {
    const { draft: d, live, cut } = this.state;
    if (!d || !text.trim() || this.state.busy) return;
    // The drawer slides in first, and the comment is in it one frame later.
    this.set({ draft: null, commenting: false, tab: "comments", drawer: true });
    this.next(() => {
      const id = this.doc.addComment({ text: text.trim(), at: d.at, switches: live, x: d.x, y: d.y, event: d.event, line: d.line, quote: d.quote, cut: cut?.id ?? null });
      this.set({ focusComment: id });
      this.edited();
    });
  }
  resolveComment(id: string, done: boolean) { if (this.state.busy) return; this.doc.setCommentResolved(id, done); this.edited(); }
  jumpToComment(c: Comment) {
    const place = placeOf(this.state.plan, c);
    this.set({ focusComment: c.id, mode: "stage" });
    if (place !== null) { this.director!.pause(); this.seek(place + 0.02); return; }
    const home = this.state.cuts.find((x) => x.id === c.cut);
    this.say("That word is not in this cut", home ? `it is in ${home.name}` : undefined);
  }

  // ---- proposals ----
  /** Three bets from the Local Composer. It is a set of editing moves, and it says so. Models work over MCP, see lib/mcp. */
  propose(intent: string, comment: Comment | null = null) {
    if (this.state.busy) return;
    const { cut, cuts, live } = this.state;
    // Proposals build on a named cut, so an unsaved mix is kept first.
    const base = cut ?? this.keepMix(live, "Mix") ?? cuts[0], proposals = composeLocally(this.state.g, base.id, intent, comment);
    this.set({ tab: "proposals", drawer: true, proposals, proposalFor: comment?.id ?? null, proposalNote: proposals.length ? null : "Every move the Local Composer knows is already on the shelf." });
    this.keep();
  }
  accept(p: Proposal) {
    if (this.state.busy || this.state.applied[p.id] === "") return; // on its way
    this.setMode("stage");
    // The card says so first. The cut is built one frame later.
    this.set({ applied: { ...this.state.applied, [p.id]: "" } });
    this.next(() => {
      let cut: NamedCut;
      try { cut = applyProposal(this.doc, p); } catch (e) {
        const { [p.id]: _, ...others } = this.state.applied;
        this.set({ applied: others });
        this.tell(`${p.title} was not created. ${(e as Error).message}`);
        return;
      }
      this.edited(); // first the shelf, then the card that says it is there
      this.set({ applied: { ...this.state.applied, [p.id]: cut.id } });
      this.go({ ...cut.switches }, this.state.cuts.find((c) => c.id === cut.id)!);
      this.seekToNews(p);
      this.say(`${cut.name} added, nothing was replaced`, `press ${this.state.cuts.length}`);
      void this.addThumbs();
    });
  }
  /** Show what is new right away: move to the first slot the proposal built. */
  private seekToNews(p: Proposal) {
    const sw = p.changes.find((c) => "build" in c)?.switch ?? p.changes[0].switch, at = this.state.plan.switches.find((s) => s.id === sw)?.start;
    if (at !== undefined) this.seek(at);
    if (!this.state.playing) this.director!.play();
  }

  // ---- words for an upload ----
  /** `film` is the one that was open when the typing began. Two uploads give their phrases the same names, so the name alone does not tell them apart. */
  renameLine(asset: string, line: string, text: string, film = this.epoch) { if (text.trim() && !this.state.busy && film === this.epoch) { this.doc.renameLine(asset, line, text.trim().slice(0, 200)); this.edited(); } }

  // ---- out ----
  private jobTimer: ReturnType<typeof setTimeout> | undefined;
  private finish(label: string, detail?: string) {
    clearTimeout(this.jobTimer);
    const job: Job = { label: detail ? `${label}, ${detail}` : label, progress: 1, done: true };
    this.set({ job });
    this.jobTimer = setTimeout(() => { if (this.state.job === job) this.set({ job: null }); }, 4200);
  }
  /**
   * The note of one long piece of work. Stopping takes the note away at once. What was running may need
   * a moment to notice, and must not touch the note of whatever was started since.
   */
  private task(label: string, abort: AbortController) {
    const over = () => abort.signal.aborted, cancel = () => { if (!over()) { abort.abort(); this.set({ job: null }); } };
    return { over, cancel, show: (progress: number | null) => { if (!over()) this.set({ job: { label, progress, cancel } }); } };
  }
  /** The export that is running, by its own way to stop it. */
  private exporting: { label: string; cancel: () => void } | null = null;
  /** What had to stop when the room began to change films. Said together with what came of the change. */
  private stopped = "";
  /** The film is leaving. Its export stops now, before anything is waited for, and the note of one that is done leaves too. */
  private stopExport() {
    if (this.exporting) { this.stopped = `${this.exporting.label} was stopped.`; this.exporting.cancel(); this.exporting = null; }
    if (this.state.job?.done) { clearTimeout(this.jobTimer); this.set({ job: null }); }
  }
  /** Something long is running and says so. A note that only tells the good news does not count. */
  private get working() { const { job } = this.state; return !!job && !job.done; }
  /**
   * What an export is made of, taken at the moment of the press. From here on the room may switch cuts, be
   * edited or open another film: the export neither sees it nor is changed by it. The film and its plans are
   * never edited in place, so holding on to them is enough. The bytes of the file are copied when they are needed.
   */
  private freeze(file = false): Shot | null {
    if (this.state.busy || this.working) return null;
    this.then.settle(); // a cut that is still being written down is the one that was asked for
    const { g, plan, cut, live, sample, fileName } = this.state, project = fileSlug(titleOf(g));
    let bytes: Shot["bytes"] = null;
    try { if (file) bytes = this.doc.export() as Uint8Array<ArrayBuffer>; } catch (e) { this.tell(`The film could not be read. ${(e as Error).message}`); return null; }
    return { g, plan, live: { ...live }, sample, fileName, project, title: cut?.name ?? "Mix", stem: `${project}-${fileSlug(cut?.name ?? "mix")}`, ready: this.prerendered, bytes };
  }
  /** Every export goes through here: it says what it is doing, and it never fails in silence. */
  private async out(name: string, label: string, make: (progress: (p: number | null) => void, signal: AbortSignal) => Promise<Blob | { blob: Blob; note?: string }>) {
    const abort = new AbortController(), { cancel, show, over } = this.task(label, abort), { epoch } = this, mine = (this.exporting = { label, cancel });
    /** Stopped, or the film it was made of is not the open one any more. */
    const gone = () => over() || this.state.busy || epoch !== this.epoch;
    clearTimeout(this.jobTimer);
    show(null);
    try {
      await painted(); await painted(); // the note is on screen before the work starts, and so is the menu's leaving
      if (gone()) return cancel();
      const made = await make(show, abort.signal), { blob, note } = made instanceof Blob ? { blob: made, note: undefined } : made;
      if (gone()) return cancel();
      if (!blob.size) throw new Error("The export came out empty.");
      save(blob, name);
      if (gone()) return cancel();
      this.finish(name, note ? `${sizeOf(blob.size)}. ${note}` : sizeOf(blob.size));
    } catch (e) {
      if (gone()) return cancel();
      cancel();
      this.tell(`${name} was not made. ${(e as Error).message}`);
    } finally { if (this.exporting === mine) this.exporting = null; }
  }
  /** The takes an export needs, held by the export itself: the library lets go of them when another film opens. */
  private async takesFor(ids: string[], signal: AbortSignal) {
    await this.media.ensure(ids);
    signal.throwIfAborted();
    return new Map(ids.map((id) => [id, this.media.get(id)] as const));
  }
  downloadCut() {
    const shot = this.freeze(true);
    return shot && this.out(shot.fileName, "Writing the .cut", async () => new Blob([shot.bytes!], { type: "application/vnd.sqlite3" }));
  }
  exportFcpxml() {
    const shot = this.freeze();
    return shot && this.out(`${shot.stem}.fcpxml`, "Writing the FCPXML", async () => new Blob([toFcpxml(shot.g, shot.plan, shot.title)], { type: "application/xml" }));
  }
  exportBundle() {
    const shot = this.freeze(true);
    return shot && this.out(`${shot.project}-bundle.zip`, "Packing the bundle", async (progress, signal) => {
      const { g } = shot, takes = [...g.assets.values()].filter((a) => a.uri && PLAYABLE.has(a.kind)), files: [string, Uint8Array][] = [[`${shot.stem}.fcpxml`, new TextEncoder().encode(toFcpxml(g, shot.plan, shot.title))], [shot.fileName, shot.bytes!]];
      const clips = await this.takesFor(takes.map((a) => a.id), signal);
      // The .cut names every take and the finished graphics, so all of them travel with it.
      for (const [i, a] of takes.entries()) {
        const clip = clips.get(a.id);
        if (!clip) throw new Error(`${a.uri} is missing.`);
        files.push([a.uri!, new Uint8Array(await clip.blob.arrayBuffer())]);
        progress((i + 1) / (takes.length + 1));
      }
      for (const uri of new Set(g.locks.flatMap((l) => l.uri ?? []))) {
        const blob = await this.graphic(uri, shot.sample, signal);
        if (blob) files.push([uri, new Uint8Array(await blob.arrayBuffer())]);
      }
      return zip(files);
    });
  }
  /** A live graphic of the bundled film, already rendered. Addresses in any other .cut are not fetched. */
  private async graphic(uri: string, sample: boolean, signal: AbortSignal) {
    if (!sample || !/^media\/[\w-]+\.\w+$/.test(uri)) return null;
    const res = await fetch(SAMPLE + uri, { signal });
    return res.ok ? res.blob() : null;
  }
  /** The bundled cuts ship as finished files. */
  get prerendered() { const { sample, cut } = this.state; return sample && cut?.origin === "original" && cut.render && /^renders\/[\w-]+\.mp4$/.test(cut.render) ? SAMPLE + cut.render : null; }
  exportMp4(how: "ready" | "browser" | "ffmpeg") {
    const shot = this.freeze(how === "ffmpeg");
    if (!shot) return null;
    const { g, plan, sample } = shot, skipped = (n: number) => (n ? `${n} live ${n === 1 ? "graphic" : "graphics"} left out` : undefined);
    if (how === "ready" && !shot.ready) how = "browser"; // the menu was drawn for the cut before this one
    return this.out(`${shot.stem}.mp4`, how === "ready" ? "Fetching the finished MP4" : how === "ffmpeg" ? "Rendering with ffmpeg on this machine" : "Rendering in this browser", async (progress, signal) => {
      if (how === "ready") {
        const res = await fetch(shot.ready!, { signal });
        if (!res.ok) throw new Error("The finished file could not be loaded.");
        return res.blob();
      }
      const clips = await this.takesFor(assetsOf(plan), signal);
      if (how === "browser") {
        const made = await this.tools.render({ g, plan, clip: (id) => clips.get(id) ?? null, cached: (uri) => this.graphic(uri, sample, signal), onProgress: progress, signal });
        return { blob: made.blob, note: skipped(made.skipped) };
      }
      const body = new FormData();
      body.set("cut", new Blob([shot.bytes!]), "film.cut");
      body.set("switches", JSON.stringify(shot.live));
      if (sample) body.set("library", "default");
      else for (const [id, clip] of clips) if (clip) body.set(`media:${id}`, clip.blob, id);
      const res = await fetch("/api/export-mp4", { method: "POST", body, signal });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "The render failed.");
      return { blob: await res.blob(), note: skipped(Number(res.headers.get("x-skipped-overlays") ?? 0)) };
    });
  }
}

/** Where a comment's word lives in a cut, or null when the cut left it out. */
export function placeOf(plan: Plan, c: Comment): number | null {
  for (const l of plan.lines) { const w = l.words.find((x) => x.event === c.event); if (w) return w.start; }
  const line = plan.lines.find((l) => l.id === c.line);
  if (!line) return null;
  const twin = c.quote && line.words.find((w) => w.text.replace(/[.,]+$/, "").toLowerCase() === c.quote!.toLowerCase());
  return twin ? twin.start : line.start;
}
export const possible = (g: Graph) => slotsOf(g).reduce((n, s) => n * Math.max(1, optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag !== "KILL").length), 1);
export const openComments = (g: Graph) => commentsOf(g).filter((c) => !c.resolved);
export const labelOf = (meta: Record<string, unknown>, fallback: string) => String(meta[KEY.label] ?? fallback);

/** Ask for files. Must be called from a click. */
function pickFiles(accept: string) {
  return new Promise<File[]>((ok) => {
    const input = document.createElement("input");
    input.type = "file"; input.multiple = true; input.accept = accept;
    input.onchange = () => ok([...(input.files ?? [])]);
    input.oncancel = () => ok([]);
    input.click();
  });
}

async function probe(file: File) {
  const url = URL.createObjectURL(file), v = document.createElement("video");
  try {
    v.preload = "metadata"; v.muted = true; v.src = url;
    await new Promise<void>((ok, no) => { v.onloadedmetadata = () => ok(); v.onerror = () => no(new Error("This browser cannot play that video.")); });
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e7; await new Promise((ok) => { v.ondurationchange = ok; setTimeout(ok, 1500); }); }
    if (!Number.isFinite(v.duration) || v.duration < 1) throw new Error("That video is too short to cut.");
    return { duration: v.duration, width: v.videoWidth || 1280, height: v.videoHeight || 720 };
  } finally { URL.revokeObjectURL(url); }
}

export const room = new Room();
/**
 * The named parts of the room. A component is drawn again only when one of them changes, so the button
 * that was pressed does not wait for everything else on the page.
 */
export function useRoom<K extends keyof State>(...keys: K[]): Pick<State, K> {
  const last = useRef<Pick<State, K> | null>(null);
  const pick = (from: State) => {
    const had = last.current;
    if (had && keys.every((k) => Object.is(had[k], from[k]))) return had;
    return (last.current = Object.fromEntries(keys.map((k) => [k, from[k]])) as Pick<State, K>);
  };
  return useSyncExternalStore(room.subscribe, () => pick(room.state), () => pick(empty));
}
