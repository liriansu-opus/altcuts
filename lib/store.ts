"use client";
/** The room: one open film, what is live, and everything the interface can do to it. */
import initSqlJs, { type SqlJsStatic } from "sql.js";
import { useSyncExternalStore } from "react";
import { clock, findSame, quote, type Landing } from "./cut/align.ts";
import { applyProposal, validateProposal, type Proposal } from "./cut/assemble.ts";
import { composeLocally, filmBrief } from "./cut/composer.ts";
import { CutDoc } from "./cut/doc.ts";
import { toFcpxml } from "./cut/fcpxml.ts";
import { KEY, activeCutOf, commentsOf, cutsOf, optionLabel, optionsOf, slotsOf, verdictOf } from "./cut/meta.ts";
import { resolve } from "./cut/resolve.ts";
import type { Comment, Graph, NamedCut, Plan, Switches, Verdict } from "./cut/types.ts";
import { newFilmFromVideo } from "./cut/upload.ts";
import { save, zip } from "./download.ts";
import { Director } from "./player/director.ts";
import { MediaLibrary, makeClip } from "./player/media.ts";
import { grabThumbs } from "./player/thumbs.ts";

export type Mode = "stage" | "grid";
export type Tab = "transcript" | "proposals" | "comments";
export type Provider = "anthropic" | "openai";
export interface Hud { id: number; text: string; strong?: string }
export interface AiConfig { provider: Provider; key: string; remember: boolean }
export interface Draft { x: number; y: number; at: number; event: string | null; line: string | null; quote: string | null }
export interface State {
  status: "loading" | "ready" | "error";
  loaded: [number, number];
  error: string | null;
  notice: string | null;
  fileName: string;
  sample: boolean;
  g: Graph;
  cuts: NamedCut[];
  plans: Map<string, Plan>;
  live: Switches;
  cut: NamedCut | null;
  plan: Plan;
  thumbs: Map<string, string>;
  mode: Mode;
  tab: Tab;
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
  exporting: boolean;
  inspector: boolean;
}

const SAMPLE = "/samples/default/";
const AI_STORE = "cutroom.ai";
let sqlite: Promise<SqlJsStatic> | null = null;
const SQL = () => (sqlite ??= initSqlJs({ locateFile: () => "/sql-wasm.wasm" }));

const empty: State = {
  status: "loading", loaded: [0, 0], error: null, notice: null, fileName: "film.cut", sample: true,
  g: null as unknown as Graph, cuts: [], plans: new Map(), live: {}, cut: null, plan: null as unknown as Plan, thumbs: new Map(),
  mode: "stage", tab: "transcript", playing: false, audible: false, muted: false, hud: null, commenting: false, draft: null, focusComment: null,
  proposals: [], applied: {}, composing: false, composer: null, proposalNote: null, proposalFor: null,
  env: { anthropic: false, openai: false }, ai: null, ffmpeg: false, exporting: false, inspector: false,
};
const same = (a: Switches, b: Switches) => Object.keys(a).every((k) => a[k] === b[k]) && Object.keys(b).every((k) => k in a);

class Room {
  state = empty;
  doc!: CutDoc;
  media = new MediaLibrary();
  director: Director | null = null;
  /** The upload's own file, so exports can hand it back. */
  private abort: AbortController | null = null;
  private listeners = new Set<() => void>();
  private hudSeq = 0;
  private booted = false;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  set(patch: Partial<State>) { this.state = { ...this.state, ...patch }; for (const fn of this.listeners) fn(); }

  // ---- opening films ----
  async boot() {
    if (this.booted) return;
    this.booted = true;
    this.director = new Director(this.media);
    this.director.onPlaying = (playing) => this.set({ playing });
    try {
      const saved = localStorage.getItem(AI_STORE);
      if (saved) this.set({ ai: { ...(JSON.parse(saved) as AiConfig), remember: true } });
    } catch { /* private mode */ }
    void fetch("/api/propose").then((r) => r.json()).then((env) => this.set({ env })).catch(() => {});
    void fetch("/api/export-mp4").then((r) => r.json()).then((x) => this.set({ ffmpeg: !!x.ffmpeg })).catch(() => {});
    try {
      const [sql, res] = await Promise.all([SQL(), fetch(`${SAMPLE}film.cut`)]);
      if (!res.ok) throw new Error("The bundled film could not be loaded.");
      this.doc = CutDoc.open(sql, new Uint8Array(await res.arrayBuffer()));
      const missing = await this.media.load(this.doc.graph(), SAMPLE, (a, b) => this.set({ loaded: [a, b] }));
      if (missing.length) throw new Error(`Missing media: ${missing.join(", ")}`);
      this.enter("alternate-cuts.cut", true);
      this.director.play();
    } catch (e) { this.set({ status: "error", error: (e as Error).message }); }
  }

  private enter(fileName: string, sample: boolean) {
    const g = this.doc.graph(), cuts = cutsOf(g), active = cuts.find((c) => c.id === activeCutOf(g)) ?? cuts[0];
    const live = active?.switches ?? Object.fromEntries([...g.nodes.values()].filter((n) => n.kind === "switch").map((n) => [n.id, n.active ?? optionsOf(g, n.id)[0]?.optionKey ?? ""]));
    this.set({ status: "ready", error: null, notice: null, fileName, sample, mode: "stage", tab: "transcript", draft: null, commenting: false, proposals: [], applied: {}, composer: null, proposalNote: null, proposalFor: null, hud: null, thumbs: new Map() });
    this.refresh(live);
    this.director!.setPlans([this.state.plan], 0);
    void this.addThumbs();
  }
  private async addThumbs() {
    const { g } = this.state, doc = this.doc, want = new Map<string, { asset: string; at: number }>();
    for (const s of slotsOf(g)) for (const o of optionsOf(g, s.switch)) {
      const id = `${s.switch}/${o.optionKey}`;
      if (this.state.thumbs.has(id)) continue;
      const p = resolve(g, { [s.switch]: o.optionKey! }), w = p.switches.find((x) => x.id === s.switch);
      const seg = w && p.segments.find((x) => x.start >= w.start - 1e-6 && x.picture);
      if (seg?.picture) want.set(id, { asset: seg.picture.asset, at: seg.picture.in + Math.min(1.2, (seg.end - seg.start) * 0.4) });
    }
    if (!want.size) return;
    const got = await grabThumbs(this.media, want);
    if (this.doc === doc) this.set({ thumbs: new Map([...this.state.thumbs, ...got]) });
  }

  async open(files: File[]) {
    const file = files.find((f) => /\.cut$/i.test(f.name)) ?? files[0];
    if (!file) return;
    try {
      const sql = await SQL();
      this.director!.pause();
      if (/\.cut$/i.test(file.name)) {
        const doc = CutDoc.open(sql, new Uint8Array(await file.arrayBuffer()));
        const media = new MediaLibrary(), missing = await media.load(doc.graph(), SAMPLE, () => {}, new Map(files.filter((f) => f !== file).map((f) => [f.name, f])));
        if (missing.length) { media.dispose(); throw new Error(`Drop the .cut together with its media. Missing: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? "…" : ""}`); }
        this.swapMedia(media);
        this.doc = doc;
        this.enter(file.name, files.length === 1);
      } else if (file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
        this.set({ notice: `Reading ${file.name}` });
        const info = await probe(file), clip = await makeClip("source", file, true);
        const made = newFilmFromVideo(sql, { name: file.name, ...info, duration: info.duration, hasSound: !!clip.sound || file.size >= 400e6, peaks: clip.peaks });
        const media = new MediaLibrary();
        media.clips.set("source", clip);
        this.swapMedia(media);
        this.doc = made.doc;
        this.enter(file.name.replace(/\.[^.]+$/, ".cut"), false);
        this.say(made.spoken ? `Found ${made.phrases} phrases` : "No clear speech found, split evenly", "3 cuts ready");
      } else throw new Error("Drop a video, or a .cut file.");
      this.director!.play();
    } catch (e) { this.set({ notice: (e as Error).message || "This file could not be opened." }); }
  }
  private swapMedia(next: MediaLibrary) {
    for (const p of this.director!.players) p?.reset();
    this.media.dispose();
    this.media.clips.clear();
    for (const [k, v] of next.clips) this.media.clips.set(k, v);
  }

  /** Re-read the database and keep `live` playing. */
  private refresh(live: Switches = this.state.live) {
    const g = this.doc.graph(), cuts = cutsOf(g), plans = new Map(cuts.map((c) => [c.id, resolve(g, c.switches)]));
    const prefer = this.state.cut?.id, cut = cuts.find((c) => c.id === prefer && same(c.switches, live)) ?? cuts.find((c) => same(c.switches, live)) ?? null;
    this.set({ g, cuts, plans, live, cut, plan: cut ? plans.get(cut.id)! : resolve(g, live) });
  }

  // ---- switching ----
  private hudTimer: ReturnType<typeof setTimeout> | undefined;
  say(text: string, strong?: string) {
    clearTimeout(this.hudTimer);
    this.set({ hud: { id: ++this.hudSeq, text, strong } });
    this.hudTimer = setTimeout(() => this.set({ hud: null }), 3200);
  }
  private go(live: Switches, cut: NamedCut | null, message?: (l: Landing, to: number) => [string, string?]) {
    const { state, director } = this, from = state.plan, t = director!.transport.now();
    if (same(live, state.live)) {
      if (cut && cut.id !== state.cut?.id) { this.set({ cut }); this.doc.setSwitches(live, cut.id); this.refresh(live); }
      return;
    }
    const next = resolve(state.g, live), land = findSame(from, t, next);
    // Picture and sound first, bookkeeping after: the switch must not wait for the database.
    if (state.mode === "stage") director!.setPlans([next], land.time, t);
    else director!.transport.pin(land.time);
    this.set({ live, cut, plan: next });
    this.doc.setSwitches(live, cut?.id ?? null);
    this.refresh(live);
    if (message) this.say(...message(land, land.time));
  }
  playCut(cut: NamedCut) {
    this.go({ ...cut.switches }, cut, (l) => l.kind === "moved" && l.lost ? [`Skipped \u201c${quote(l.lost.text, 36)}\u201d in ${cut.name}`, `jumped to ${clock(l.time)}`] : l.kind === "take" ? [`${cut.name}, another take`, "same word"] : [cut.name, "same word"]);
  }
  branch(sw: string, key: string) {
    const { g, live, cuts } = this.state, next = { ...live, [sw]: key }, name = optionLabel(g, sw, key);
    const t = this.director!.transport.now(), slot = this.state.plan.switches.find((s) => s.id === sw), inside = slot && t >= slot.start && t < slot.end;
    this.go(next, cuts.find((c) => same(c.switches, next)) ?? null, (l) => l.kind === "moved" && l.lost ? [`${name} skips \u201c${quote(l.lost.text, 36)}\u201d`, `jumped to ${clock(l.time)}`] : [name, inside ? "live now" : "waiting ahead"]);
  }
  /** A line the live cut left out: switch its slot to an option that says it. */
  bringBack(sw: string, line: string) {
    const { g, live } = this.state;
    const node = optionsOf(g, sw).filter((o) => verdictOf(o.meta)?.tag !== "KILL").find((o) => resolve(g, { ...live, [sw]: o.optionKey! }).lines.some((l) => l.id === line && l.slot === sw));
    if (!node) return;
    this.branch(sw, node.optionKey!);
    const l = this.state.plan.lines.find((x) => x.id === line);
    if (l) this.seek(l.start);
  }
  keepMix(switches: Switches = this.state.live, name?: string) {
    const { g, cuts, live } = this.state, used = new Set(cuts.map((c) => c.name));
    const hit = cuts.find((c) => same(c.switches, switches));
    if (hit) { this.playCut(hit); return hit; }
    let title = name ?? "Assembled";
    for (let i = 2; used.has(title); i++) title = `${name ?? "Assembled"} ${i}`;
    const bet = slotsOf(g).map((s) => `${s.label}: ${optionLabel(g, s.switch, switches[s.switch])}`).join(", ");
    const cut = this.doc.edit(`Save cut: ${title}`, () => this.doc.saveCut({ name: title, switches: { ...switches }, bet, origin: "assembled" }), { author: "you" });
    this.refresh(live);
    this.playCut(this.state.cuts.find((c) => c.id === cut.id)!);
    this.say(`${title} saved to the .cut file`, `press ${this.state.cuts.length}`);
    return cut;
  }
  renameCut(id: string, name: string) {
    if (name.trim()) { this.doc.renameCut(id, name.trim().slice(0, 40)); this.refresh(); }
  }
  removeCut(id: string) { this.doc.removeCut(id); this.refresh(); }

  verdict(sw: string, key: string, tag: Verdict | null, reason = "") {
    const { g, live } = this.state, label = optionLabel(g, sw, key);
    this.doc.setVerdict(sw, key, tag, reason);
    this.refresh();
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
  setMode(mode: Mode) {
    if (mode === this.state.mode) return;
    if (this.slotStart !== null) { const tr = this.director!.transport; tr.pin(this.slotStart + Math.min(tr.now(), tr.duration)); this.slotStart = null; }
    this.set({ mode, commenting: false, draft: null });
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
    if (!d || !text.trim()) return;
    const id = this.doc.addComment({ text: text.trim(), at: d.at, switches: live, x: d.x, y: d.y, event: d.event, line: d.line, quote: d.quote, cut: cut?.id ?? null });
    this.set({ draft: null, commenting: false, focusComment: id, tab: "comments" });
    this.refresh();
  }
  resolveComment(id: string, done: boolean) { this.doc.setCommentResolved(id, done); this.refresh(); }
  jumpToComment(c: Comment) {
    const place = placeOf(this.state.plan, c);
    this.set({ focusComment: c.id, mode: "stage" });
    if (place !== null) { this.director!.pause(); this.seek(place + 0.02); return; }
    const home = this.state.cuts.find((x) => x.id === c.cut);
    this.say("That word is not in this cut", home ? `it is in ${home.name}` : undefined);
  }

  // ---- proposals ----
  get liveProvider(): Provider | null { const { ai, env } = this.state; return ai?.key ? ai.provider : env.anthropic ? "anthropic" : env.openai ? "openai" : null; }
  setAi(ai: AiConfig | null) {
    try { if (ai?.remember) localStorage.setItem(AI_STORE, JSON.stringify({ provider: ai.provider, key: ai.key })); else localStorage.removeItem(AI_STORE); } catch { /* private mode */ }
    this.set({ ai });
  }
  stop() { this.abort?.abort(); }
  async propose(intent: string, comment: Comment | null = null) {
    this.abort?.abort();
    const { g, cut, cuts, live, ai } = this.state, provider = this.liveProvider;
    // Proposals build on a named cut, so an unsaved mix is kept first.
    const base = cut ?? this.keepMix(live, "Mix") ?? cuts[0];
    this.set({ tab: "proposals", proposals: [], proposalNote: null, proposalFor: comment?.id ?? null, composing: true, composer: provider ? (provider === "anthropic" ? "Claude" : "OpenAI") : "Local Composer" });
    const local = (note: string | null) => {
      const list = composeLocally(this.state.g, base.id, intent, comment);
      this.set({ proposals: list, composing: false, composer: "Local Composer", proposalNote: note ?? (list.length ? null : "Every move the Local Composer knows is already on the shelf.") });
    };
    if (!provider) return local(null);
    const abort = (this.abort = new AbortController());
    const add = (line: string) => {
      const from = line.indexOf("{"), to = line.lastIndexOf("}");
      if (from < 0 || to < from || this.state.proposals.length >= 3) return;
      try { const p = validateProposal(g, JSON.parse(line.slice(from, to + 1)), "ai", base.id); if (p) this.set({ proposals: [...this.state.proposals, p] }); } catch { /* not a finished line */ }
    };
    try {
      const res = await fetch("/api/propose", {
        method: "POST", signal: abort.signal, headers: { "content-type": "application/json", ...(ai?.key ? { "x-model-key": ai.key } : {}) },
        body: JSON.stringify({ provider, intent, film: filmBrief(this.state.g, base.id, comment) }),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? `The model answered ${res.status}`);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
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
    } catch (e) {
      if (abort.signal.aborted) { if (this.abort === abort) this.set({ composing: false }); return; }
      if (this.state.proposals.length) this.set({ composing: false, proposalNote: (e as Error).message });
      else local(`${(e as Error).message} These came from the Local Composer instead.`);
    }
  }
  accept(p: Proposal) {
    const cut = applyProposal(this.doc, p);
    this.set({ applied: { ...this.state.applied, [p.id]: cut.id } });
    this.refresh();
    this.setMode("stage");
    this.go({ ...cut.switches }, this.state.cuts.find((c) => c.id === cut.id)!);
    this.seekToNews(p);
    this.say(`${cut.name} added, nothing was replaced`, `press ${this.state.cuts.length}`);
    void this.addThumbs();
  }
  /** Show what is new right away: move to the first slot the proposal built. */
  private seekToNews(p: Proposal) {
    const sw = p.changes.find((c) => "build" in c)?.switch ?? p.changes[0].switch, at = this.state.plan.switches.find((s) => s.id === sw)?.start;
    if (at !== undefined) this.seek(at);
    if (!this.state.playing) this.director!.play();
  }

  // ---- out ----
  private stem() { return `${String(this.state.g.film.meta.title ?? "film")}-${this.state.cut?.name ?? "mix"}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
  downloadCut() { save(new Blob([this.doc.export() as Uint8Array<ArrayBuffer>], { type: "application/vnd.sqlite3" }), this.state.fileName); }
  private fcpxml() { return toFcpxml(this.state.g, this.state.plan, this.state.cut?.name ?? "Mix"); }
  exportFcpxml() { save(new Blob([this.fcpxml()], { type: "application/xml" }), `${this.stem()}.fcpxml`); }
  async exportPackage() {
    const xml = this.fcpxml(), files: [string, Uint8Array][] = [[`${this.stem()}.fcpxml`, new TextEncoder().encode(xml)]];
    for (const a of this.state.g.assets.values()) {
      const clip = a.uri && this.media.get(a.id);
      if (clip && xml.includes(`./${encodeURI(a.uri!)}"`)) files.push([a.uri!, new Uint8Array(await clip.blob.arrayBuffer())]);
    }
    save(zip(files), `${this.stem()}.zip`);
  }
  get prerendered() { const { sample, cut } = this.state; return sample && cut?.render ? SAMPLE + cut.render : null; }
  async exportMp4() {
    if (this.prerendered) { save(this.prerendered, `${this.stem()}.mp4`); return; }
    if (!this.state.ffmpeg || this.state.exporting) return;
    this.set({ exporting: true });
    try {
      const body = new FormData();
      body.set("cut", new Blob([this.doc.export() as Uint8Array<ArrayBuffer>]), "film.cut");
      body.set("switches", JSON.stringify(this.state.live));
      if (this.state.sample) body.set("library", "default");
      else for (const [id, clip] of this.media.clips) body.set(`media:${id}`, clip.blob, id);
      const res = await fetch("/api/export-mp4", { method: "POST", body });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "The render failed.");
      const skipped = Number(res.headers.get("x-skipped-overlays") ?? 0);
      save(await res.blob(), `${this.stem()}.mp4`);
      this.say("MP4 rendered", skipped ? `${skipped} live graphics skipped` : undefined);
    } catch (e) { this.set({ notice: (e as Error).message }); }
    this.set({ exporting: false });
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
export const useRoom = () => useSyncExternalStore(room.subscribe, () => room.state, () => empty);
