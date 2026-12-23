"use client";
/** The room: one open film, what is live, and everything the interface can do to it. */
import initSqlJs, { type SqlJsStatic } from "sql.js";
import { useRef, useSyncExternalStore } from "react";
import { Later, painted } from "./after-paint.ts";
import { clock, findSame, quote, type Landing } from "./cut/align.ts";
import { applyProposal, validateProposal, type Proposal } from "./cut/assemble.ts";
import { codeLayers } from "./cut/cards.ts";
import { composeLocally, filmBrief } from "./cut/composer.ts";
import { CutDoc } from "./cut/doc.ts";
import { toFcpxml } from "./cut/fcpxml.ts";
import { KEY, activeCutOf, commentsOf, cutsOf, optionLabel, optionsOf, slotsOf, verdictOf } from "./cut/meta.ts";
import { resolve } from "./cut/resolve.ts";
import type { Comment, Graph, NamedCut, Plan, Switches, Verdict } from "./cut/types.ts";
import { newFilmFromVideo } from "./cut/upload.ts";
import { save, sizeOf, zip } from "./download.ts";
import type { Mp4Request } from "./export/mp4-browser.ts";
import { linkOf, openLink, withoutLink, type Link } from "./follow.ts";
import { dropFilm, keyOf, loadFilm, loadTake, saveFilm, saveTake, type Saved } from "./persist.ts";
import { Director } from "./player/director.ts";
import { MediaLibrary, PLAYABLE, get, makeClip, type Clip, type Source } from "./player/media.ts";
import { Player } from "./player/player.ts";
import { grabThumbs } from "./player/thumbs.ts";

export type Mode = "stage" | "grid";
export type Tab = "transcript" | "proposals" | "comments";
export type Provider = "anthropic" | "openai";
export interface Hud { id: number; text: string; strong?: string }
/** One entry per provider. `base` and `model` are optional and only ever travel with the person's own key. */
export interface AiAccount { key: string; base?: string; model?: string }
export interface AiConfig { provider: Provider; accounts: Partial<Record<Provider, AiAccount>>; remember: boolean }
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
  /** The film's own live graphics, read once when it opens. Always the same list for the same film. */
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
  composing: boolean;
  composer: string | null;
  proposalNote: string | null;
  proposalFor: string | null;
  env: Record<Provider, boolean>;
  ai: AiConfig | null;
  ffmpeg: boolean;
  job: Job | null;
  /** The room is changing films. Says so at once, long before the other film is here. */
  busy: boolean;
  inspector: boolean;
  settings: boolean;
}

const SAMPLE = "/samples/default/";
const AI_STORE = "altcuts.ai";
let sqlite: Promise<SqlJsStatic> | null = null;
const SQL = () => (sqlite ??= initSqlJs({ locateFile: () => "/sql-wasm.wasm" }));

const empty: State = {
  status: "loading", started: false, arrived: 0, error: null, notice: null, saved: "clean", fileName: "film.cut", sample: true, shared: false,
  g: null as unknown as Graph, film: 0, version: 0, cards: [], cuts: [], plans: new Map(), live: {}, cut: null, plan: null as unknown as Plan, thumbs: new Map(),
  mode: "stage", tab: "transcript", drawer: false, playing: false, audible: false, muted: false, hud: null, commenting: false, draft: null, focusComment: null,
  proposals: [], applied: {}, composing: false, composer: null, proposalNote: null, proposalFor: null,
  env: { anthropic: false, openai: false }, ai: null, ffmpeg: false, job: null, busy: false, inspector: false, settings: false,
};
/** File names keep the letters of any language. */
const fileSlug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "film";
const same = (a: Switches, b: Switches) => Object.keys(a).every((k) => a[k] === b[k]) && Object.keys(b).every((k) => k in a);
const idle = (fn: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 1));
const quiet = <T,>(p: Promise<T>, ms: number, otherwise: T) => Promise.race([p.catch(() => otherwise), new Promise<T>((ok) => setTimeout(() => ok(otherwise), ms))]);
const assetsOf = (p: Plan) => [...p.segments.flatMap((s) => [s.picture?.asset, s.sound?.asset]), ...p.overlays.map((o) => o.leaves[0]?.asset)].filter((x): x is string => !!x);

let bundle: Promise<Uint8Array> | null = null;
const bundledFilm = () => (bundle ??= get(`${SAMPLE}film.cut.gz`).then(async (res) => {
  if (!res.ok) throw new Error("The bundled film could not be loaded.");
  const file = await res.blob(), [a, b] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  // Some hosts unpack .gz on the way out, so look at the bytes instead of the name.
  return new Uint8Array(await (a === 0x1f && b === 0x8b ? new Response(file.stream().pipeThrough(new DecompressionStream("gzip"))) : file).arrayBuffer());
}).catch((e) => { bundle = null; throw e; }));

interface Opening { doc: CutDoc; sources: Map<string, Source>; takes?: Record<string, string>; sample: boolean; shared?: boolean; clips?: Clip[]; saved?: Saved }
/** Everything an export is made of, as it was at the moment of the press. */
interface Shot { g: Graph; plan: Plan; live: Switches; sample: boolean; title: string; project: string; stem: string; fileName: string; ready: string | null; bytes: Uint8Array<ArrayBuffer> | null }

/** The two heavy things the room is handed rather than makes: the database engine, and the renderer nobody loads before they export. */
interface Tools { sql: () => Promise<SqlJsStatic>; render: (job: Mp4Request) => Promise<{ blob: Blob; skipped: number }> }

export class Room {
  private tools: Tools;
  constructor(tools: Partial<Tools> = {}) { this.tools = { sql: SQL, render: async (job) => (await import("./export/mp4-browser.ts")).renderMp4(job), ...tools }; }
  state = empty;
  /** The open file as it is. Reading it changes nothing, so this is the one to draw from. */
  file!: CutDoc;
  /** Switches are written down after the picture has changed. Anyone who opens the file finds them in it. */
  private later = new Later();
  /** The open file with everything owed to it written down. Not for drawing: asking for it may write. */
  get doc() { this.later.settle(); return this.file; }
  /** Goes up by one with every film that opens. What was started for an earlier film sees that, and leaves this one alone. */
  private epoch = 0;
  /** The second half of a press, after its answer is on screen. The next switch waits for it, so nothing trades places. */
  private then = new Later();
  private next(fn: () => void) { this.then.add(fn); this.keep(); }
  media = new MediaLibrary();
  director: Director | null = null;
  private abort: AbortController | null = null;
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
  boot() { return (this.booting ??= this.start()); }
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
    try {
      const kept = localStorage.getItem(AI_STORE) ?? sessionStorage.getItem(AI_STORE);
      if (kept) { const ai = JSON.parse(kept) as AiConfig; if (ai.accounts) this.set({ ai }); }
    } catch { /* private mode */ }
    try {
      const link = linkOf(location), saved = link ? undefined : await quiet(loadFilm("current"), 2500, undefined);
      if (link) await this.openShared(link);
      else this.enter((saved && (await this.restored(saved))) ?? (await this.sampleFilm()));
      this.director.play();
    } catch (e) { this.set({ status: "error", error: (e as Error).message }); }
    void fetch("/api/propose").then((r) => r.json()).then((env) => this.set({ env })).catch(() => {});
    void fetch("/api/export-mp4").then((r) => r.json()).then((x) => this.set({ ffmpeg: !!x.ffmpeg })).catch(() => {});
  }
  // ---- a film that came through a link, see follow.ts ----
  private unfollow: (() => void) | null = null;
  private async openShared(link: Link) {
    this.unfollow = await openLink(link, {
      sql: await this.tools.sql(), sample: bundledFilm, tell: (text) => this.tell(text),
      show: async (doc, fresh) => {
        if (fresh) { const { sources } = await this.locate(doc.graph()); this.enter({ doc, sources, sample: true, shared: true }); return; }
        if (!this.state.shared) return;
        const had = new Set(this.state.cuts.map((c) => c.id));
        this.then.settle();
        this.later.settle(); // what is still owed was meant for the version that leaves
        this.file = doc;
        this.refresh();
        const cut = this.state.cuts.findLast((c) => !had.has(c.id));
        if (!cut) return;
        this.setMode("stage");
        this.playCut(cut);
        this.director!.play();
        this.say(`${cut.name} just arrived`, `press ${this.state.cuts.length}`);
        void this.addThumbs();
      },
    });
    if (!this.state.shared) this.unfollow(); // something else was opened meanwhile
  }
  /** True, with a word to the person, when the open film is only here to be watched. */
  private watching() {
    if (this.state.shared) this.tell("This film is shared for watching. To change it, export the .cut and open that.");
    return this.state.shared;
  }
  private async sampleFilm(): Promise<Opening> {
    const [sql, bytes] = await Promise.all([this.tools.sql(), bundledFilm()]), doc = CutDoc.open(sql, bytes), { sources } = await this.locate(doc.graph());
    return { doc, sources, sample: true };
  }
  /** What this browser kept, ready to open. Null when the takes are gone. */
  private async restored(saved: Saved): Promise<Opening | null> {
    try {
      const doc = CutDoc.open(await this.tools.sql(), saved.bytes), { sources, missing } = await this.locate(doc.graph(), saved.media);
      if (missing.length) { this.tell(`Your last film could not be reopened. This browser no longer holds ${missing[0]}.`); return null; }
      doc.log.push(...saved.log);
      return { doc, sources, takes: saved.media, sample: saved.sample, saved };
    } catch { return null; }
  }
  /**
   * Find a file for every take: the ones dropped now, then the ones this browser kept, then the bundled ones.
   * Addresses inside a .cut are never fetched, since the file may come from anyone.
   */
  private async locate(g: Graph, takes: Record<string, string> = {}, local: File[] = []) {
    const sources = new Map<string, Source>(), missing: string[] = [], list = [...g.assets.values()].filter((a) => a.uri && PLAYABLE.has(a.kind));
    const base = (u: string) => u.split(/[\\/]/).at(-1)!, own = new Set(list.map((a) => a.uri!));
    const bundled = [...own].some((u) => u.startsWith("media/")) ? new Set([...CutDoc.open(await this.tools.sql(), await bundledFilm()).graph().assets.values()].flatMap((a) => a.uri ?? [])) : new Set<string>();
    for (const a of list) {
      const file = local.find((f) => f.name === base(a.uri!)), key = takes[a.id] ?? (a.meta[KEY.take] as string | undefined) ?? a.sha256;
      const kept = file ?? (bundled.has(a.uri!) || !key ? undefined : await loadTake(key));
      if (kept) sources.set(a.id, { blob: kept });
      else if (bundled.has(a.uri!)) sources.set(a.id, { url: SAMPLE + a.uri });
      else missing.push(base(a.uri!));
    }
    return { sources, missing };
  }

  /** From here on the room belongs to another film. Returns what had to stop for that, to be said out loud. */
  private enter({ doc, sources, takes = {}, sample, shared = false, clips, saved }: Opening) {
    if (!shared && this.state.shared) { this.unfollow?.(); history.replaceState(null, "", withoutLink(location.href)); }
    this.then.settle();
    this.later.settle(); // the last film gets what was still owed to it
    this.epoch++;
    clearTimeout(this.keeping);
    this.keeping = undefined;
    this.owed = false;
    this.turn++;
    this.abort?.abort();
    // An export has stopped already, when the change began. What still runs was meant for the film that leaves now.
    const { job } = this.state, stopped = [this.stopped, job && !job.done && job.cancel ? `${job.label} was stopped.` : ""].filter(Boolean).join(" ");
    this.stopped = "";
    job?.cancel?.();
    const g = doc.graph(), cuts = cutsOf(g), active = cuts.find((c) => c.id === activeCutOf(g)) ?? null, director = this.director!;
    const live = active?.switches ?? Object.fromEntries([...g.nodes.values()].filter((n) => n.kind === "switch").map((n) => [n.id, n.active ?? optionsOf(g, n.id)[0]?.optionKey ?? ""]));
    director.pause();
    const kept = this.media.reset(g, sources, clips);
    if (!kept) for (const p of director.players) p?.reset();
    this.file = doc;
    this.takes = takes;
    this.slotStart = null;
    const room = saved?.room;
    this.set({
      status: "ready", film: this.epoch, started: kept && this.state.started, error: null, notice: this.state.status === "ready" ? null : this.state.notice, fileName: `${fileSlug(String(g.film.meta.title ?? "film"))}.cut`, sample, shared, cut: null, cards: codeLayers(doc, g, shared), saved: saved ? "saved" : "clean",
      mode: "stage", tab: (room?.tab as Tab) ?? "transcript", draft: null, commenting: false, focusComment: null, hud: null, composing: false, thumbs: new Map(),
      proposals: room?.proposals ?? [], applied: room?.applied ?? {}, composer: room?.composer ?? null, proposalNote: room?.proposalNote ?? null, proposalFor: room?.proposalFor ?? null,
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
    if (this.state.status === "loading") await this.booting; // one film at a time, the first one included
    await this.changing(() => this.bring(file, files));
  }
  private async bring(file: File, files: File[]) {
    let note: Job | null = null;
    const heard = () => { if (note && this.state.job === note) this.set({ job: null }); };
    try {
      const sql = await this.tools.sql();
      let next: Opening, said: [string, string?];
      if (/\.cut$/i.test(file.name)) {
        const doc = CutDoc.open(sql, new Uint8Array(await file.arrayBuffer())), g = doc.graph(), local = files.filter((f) => f !== file), { sources, missing } = await this.locate(g, {}, local);
        if (missing.length) {
          this.tell(`${file.name} needs its video: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? "\u2026" : ""}`, { label: "Choose it", run: () => { this.set({ notice: null }); void pickFiles("video/*,audio/*,image/*").then((more) => { if (more.length) void this.open([file, ...local, ...more]); }); } });
          return;
        }
        const takes: Record<string, string> = {};
        for (const [id, s] of sources) if ("blob" in s) takes[id] = await this.store(s.blob, g.assets.get(id)!.uri!, (g.assets.get(id)!.meta[KEY.take] as string | undefined) ?? null);
        next = { doc, sources, takes, sample: !Object.keys(takes).length };
        said = [`Opened ${file.name}`, `${cutsOf(g).length} cuts, ${commentsOf(g).length} comments`];
      } else if (file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
        if (!this.working) this.set({ job: (note = { label: `Listening to ${file.name}`, progress: null }) });
        const info = await probe(file), clip = await makeClip("source", file, true), sha256 = await keyOf(file), take = await this.store(file, file.name, sha256);
        const made = newFilmFromVideo(sql, { name: file.name, ...info, hasSound: !!clip.sound || file.size >= 400e6, peaks: clip.peaks, sha256, take });
        next = { doc: made.doc, sources: new Map([["source", { blob: file }]]), takes: { source: take }, sample: false, clips: [clip] };
        said = [made.spoken ? `Found ${made.phrases} phrases` : "No clear speech found, split evenly", "3 cuts ready"];
      } else throw new Error("Drop a video, or a .cut file.");
      heard();
      const back = await this.setAside(), stopped = this.enter(next);
      this.keep();
      this.say(...said);
      if (back || stopped) this.tellOnce([back && `Opened ${file.name}. Your last film is kept.`, stopped].filter(Boolean).join(" "), back);
      this.director!.play();
    } catch (e) { heard(); this.tell((e as Error).message || "This file could not be opened."); }
  }
  /** Put one take in this browser's store. A full disk must not stop anyone from editing. */
  private async store(blob: Blob, name: string, key: string | null) {
    const id = key ?? (await keyOf(blob)) ?? `take-${crypto.randomUUID?.() ?? Date.now().toString(36)}`;
    await saveTake(id, blob, name).catch(() => { this.full = true; });
    return id;
  }
  private full = false;

  // ---- keeping the film in this browser ----
  private keeping: ReturnType<typeof setTimeout> | undefined;
  private lastKeep = -1e9;
  /** Everything that happens to the kept film, one after the other. */
  private writing: Promise<void> = Promise.resolve();
  /** Something changed while the room was changing films. It is written once the room is open again, if the film is still here. */
  private owed = false;
  private snapshot(): Saved {
    this.then.settle(); // half a press is never written down
    const { tab, proposals, applied, composer, proposalNote, proposalFor, sample } = this.state;
    return { bytes: this.doc.export(), sample, media: this.takes, log: this.doc.log.slice(0, 200), time: this.director!.transport.now(), room: { tab, proposals, applied, composer, proposalNote, proposalFor }, at: Date.now() };
  }
  /** Something changed. Write it soon, and at most about twice a second. */
  keep() {
    if (this.state.shared) return; // what is kept here is the person's own film
    if (this.state.saved !== "saving") this.set({ saved: "saving" });
    if (this.state.busy) { this.owed = true; return; }
    if (this.keeping) return;
    const mine = (this.keeping = setTimeout(() => idle(() => { if (this.keeping === mine) void this.flush(); }), Math.max(80, 600 - (performance.now() - this.lastKeep))));
  }
  private flush() {
    clearTimeout(this.keeping);
    this.keeping = undefined;
    this.lastKeep = performance.now();
    const film = this.snapshot(), { epoch } = this, stale = () => epoch !== this.epoch;
    return (this.writing = this.writing.then(() => (stale() ? undefined : saveFilm("current", film))).then(
      () => { if (stale()) return; if (!this.keeping && !this.owed) this.set({ saved: this.full ? "failed" : "saved" }); if (this.full) throw new Error("full"); },
    ).catch(() => {
      if (stale()) return;
      if (this.state.saved === "failed" && this.warned) return;
      this.warned = true;
      this.set({ saved: "failed" });
      this.tell("This browser has no room to keep the film. Download the .cut before you close the tab.");
    }));
  }
  private warned = false;
  /** Keep the open film as the previous one, so opening another can be taken back. */
  private async setAside(): Promise<Notice["action"] | undefined> {
    // What was changed last is written first, so nothing is lost if the other film never comes.
    await (this.keeping ? this.flush() : this.writing);
    if (this.state.shared) { const own = await loadFilm("current"); if (!own) return undefined; await saveFilm("previous", own); return { label: "Go back", run: () => void this.changing(() => this.goBack()) }; }
    if (this.state.status !== "ready" || this.state.saved === "clean") return undefined;
    try { await saveFilm("previous", this.snapshot()); } catch { return undefined; }
    return { label: "Go back", run: () => void this.changing(() => this.goBack()) };
  }
  private async goBack() {
    const film = await loadFilm("previous"), next = film && (await this.restored(film));
    if (!next) return this.tell("The last film is no longer here.");
    const stopped = this.enter(next);
    this.set({ notice: null });
    if (stopped) this.tellOnce(stopped);
    this.keep();
    this.director!.play();
  }
  /**
   * Swapping one film for another takes a while, so the room shows it first and does it after. Until then the
   * film is closed for edits: one made now would land in a film that has already been put away.
   */
  private async changing(fn: () => Promise<void>) {
    if (this.state.busy) return;
    this.then.settle(); // what was pressed before still belongs to this film
    let open!: () => void;
    this.closed = new Promise((ok) => { open = ok; });
    this.stopExport();
    this.set({ busy: true });
    try { await painted(); await fn(); } finally {
      this.set({ busy: false });
      open();
      // The other film never came, and the export is gone all the same.
      if (this.stopped) { const { notice } = this.state, said = this.stopped; this.stopped = ""; if (notice) this.tell(`${notice.text} ${said}`, notice.action); else this.tellOnce(said); }
      if (this.owed) { this.owed = false; this.keep(); }
    }
  }
  /** Settles when the room is open for edits. */
  private closed: Promise<void> = Promise.resolve();
  reset() { return this.changing(() => this.restart()); }
  private async restart() {
    try {
      // Fetch first: when that fails, the film on screen is still the one that is kept.
      const next = await this.sampleFilm(), back = await this.setAside();
      await (this.writing = this.writing.then(() => dropFilm("current")));
      const stopped = this.enter(next);
      this.tellOnce(`Back to the bundled film.${stopped && ` ${stopped}`}`, back);
      this.director!.play();
    } catch (e) { this.tell((e as Error).message); }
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
    if (!hit) this.next(() => this.keepMix(switches));
  }
  keepMix(switches: Switches = this.state.live, name?: string) {
    if (this.state.busy) return null;
    const { g, cuts, live } = this.state, used = new Set(cuts.map((c) => c.name));
    const hit = cuts.find((c) => same(c.switches, switches));
    if (hit) { this.playCut(hit); return hit; }
    if (this.watching()) return;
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
    if (name.trim() && !this.state.busy && film === this.epoch && !this.watching()) { this.doc.renameCut(id, name.trim().slice(0, 40)); this.edited(); }
  }
  removeCut(id: string) { if (this.state.busy || this.watching()) return; this.doc.removeCut(id); this.edited(); }

  verdict(sw: string, key: string, tag: Verdict | null, reason = "") {
    if (this.state.busy || this.watching()) return;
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
    if (on && this.watching()) return;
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
  resolveComment(id: string, done: boolean) { if (this.state.busy || this.watching()) return; this.doc.setCommentResolved(id, done); this.edited(); }
  jumpToComment(c: Comment) {
    const place = placeOf(this.state.plan, c);
    this.set({ focusComment: c.id, mode: "stage" });
    if (place !== null) { this.director!.pause(); this.seek(place + 0.02); return; }
    const home = this.state.cuts.find((x) => x.id === c.cut);
    this.say("That word is not in this cut", home ? `it is in ${home.name}` : undefined);
  }

  // ---- proposals ----
  private account(p: Provider) { const a = this.state.ai?.accounts[p]; return a?.key ? a : null; }
  get liveProvider(): Provider | null { const { ai, env } = this.state; return ai && this.account(ai.provider) ? ai.provider : env.anthropic ? "anthropic" : env.openai ? "openai" : null; }
  get ownKey() { const p = this.liveProvider; return !!p && !!this.account(p); }
  /** Word timing is an OpenAI-style endpoint, whatever model writes the proposals. */
  get canTranscribe() { return !!this.account("openai") || this.state.env.openai; }
  private keyHeaders(p: Provider, model = true): Record<string, string> {
    const a = this.account(p);
    return a ? { "x-model-key": a.key, ...(a.base ? { "x-model-base": a.base } : {}), ...(model && a.model ? { "x-model-name": a.model } : {}) } : {};
  }
  /** Keys live in this tab, or in this browser when asked. They never enter the .cut or the saved film. */
  setAi(ai: AiConfig | null) {
    try {
      localStorage.removeItem(AI_STORE); sessionStorage.removeItem(AI_STORE);
      if (ai) (ai.remember ? localStorage : sessionStorage).setItem(AI_STORE, JSON.stringify(ai));
    } catch { /* private mode */ }
    this.set({ ai });
  }
  /** The note goes at once. The answer may need a moment to notice, or never does, and adds nothing more either way. */
  stop() { if (!this.abort || this.abort.signal.aborted) return; this.abort.abort(); this.set({ composing: false }); }
  async propose(intent: string, comment: Comment | null = null) {
    if (this.state.busy || this.watching()) return;
    this.abort?.abort();
    const { g, cut, cuts, live } = this.state, provider = this.liveProvider;
    // Proposals build on a named cut, so an unsaved mix is kept first.
    const base = cut ?? this.keepMix(live, "Mix") ?? cuts[0];
    this.set({ tab: "proposals", drawer: true, proposals: [], proposalNote: null, proposalFor: comment?.id ?? null, composing: true, composer: provider ? (provider === "anthropic" ? "Claude" : "OpenAI") : "Local Composer" });
    const local = (note: string | null) => {
      const list = composeLocally(this.state.g, base.id, intent, comment);
      this.set({ proposals: list, composing: false, composer: "Local Composer", proposalNote: note ?? (list.length ? null : "Every move the Local Composer knows is already on the shelf.") });
      this.keep();
    };
    if (!provider) return local(null);
    const abort = (this.abort = new AbortController()), { epoch } = this;
    /** Still the film it was asked for, still the last thing asked, and nobody pressed Stop. Looked at after every wait, before anything is written. */
    const wanted = () => epoch === this.epoch && this.abort === abort && !abort.signal.aborted;
    const add = (line: string) => {
      if (!wanted()) return;
      const from = line.indexOf("{"), to = line.lastIndexOf("}");
      if (from < 0 || to < from || this.state.proposals.length >= 3) return;
      try { const p = validateProposal(g, JSON.parse(line.slice(from, to + 1)), "ai", base.id); if (p) this.set({ proposals: [...this.state.proposals, p] }); } catch { /* not a finished line */ }
    };
    try {
      const res = await fetch("/api/propose", {
        method: "POST", signal: abort.signal, headers: { "content-type": "application/json", ...this.keyHeaders(provider) },
        body: JSON.stringify({ provider, intent, film: filmBrief(this.state.g, base.id, comment) }),
      });
      if (!wanted()) { void res.body?.cancel().catch(() => {}); return; }
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? `The model answered ${res.status}`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (!wanted()) { void reader.cancel().catch(() => {}); return; }
        buf += value ?? "";
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) { if (l.startsWith("!error ")) throw new Error(l.slice(7)); add(l); }
        if (done) break;
      }
      if (buf.startsWith("!error ")) throw new Error(buf.slice(7));
      add(buf);
      if (!this.state.proposals.length) throw new Error("The model proposed nothing that matches the filmed lines.");
      this.set({ composing: false });
      this.keep();
    } catch (e) {
      if (!wanted()) return; // whoever took over has said so
      const n = this.state.proposals.length;
      if (n) { this.set({ composing: false, proposalNote: `The answer broke off, so there ${n === 1 ? "is one bet" : `are ${n} bets`} instead of three. ${(e as Error).message}` }); this.keep(); }
      else local(`${(e as Error).message} These came from the Local Composer instead.`);
    }
  }
  accept(p: Proposal) {
    if (this.state.busy || this.watching() || this.state.applied[p.id] === "") return; // on its way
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
  renameLine(asset: string, line: string, text: string, film = this.epoch) { if (text.trim() && !this.state.busy && film === this.epoch && !this.watching()) { this.doc.renameLine(asset, line, text.trim().slice(0, 200)); this.edited(); } }
  /** The take that could get a transcript: it has sound, phrases, and no words yet. */
  get wordless(): string | null {
    const { g, plan } = this.state;
    if (!g || plan.lines.some((l) => l.words.length)) return null;
    return plan.lines[0]?.asset ?? null;
  }
  async transcribe() {
    const asset = this.wordless, sound = asset && this.media.get(asset);
    if (!asset || this.state.busy || this.working || this.watching()) return;
    if (!sound || !sound.sound || !sound.peaks) return this.tell("The sound of this take is not in memory, so it cannot be transcribed.");
    const abort = new AbortController(), { cancel, show, over } = this.task("Writing down the words", abort);
    show(0);
    try {
      const { transcribe } = await import("./transcribe.ts");
      const lines = await transcribe(sound.sound, sound.peaks, this.keyHeaders("openai", false), show, abort.signal);
      await this.closed;
      if (over()) return; // another film has opened, or someone pressed Stop
      if (!lines.length) throw new Error("The transcript came back empty. Is anyone speaking?");
      this.doc.applyTranscript(asset, lines);
      this.edited();
      this.finish("Transcript ready", `${lines.reduce((n, l) => n + l.words.length, 0)} words`);
    } catch (e) { if (over()) return; cancel(); this.tell((e as Error).message); }
  }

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
    const { g, plan, cut, live, sample, fileName } = this.state, project = fileSlug(String(g.film.meta.title ?? "film"));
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
