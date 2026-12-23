/**
 * Watching a film someone shares by link. `?film=` names a film on the server and is asked for again while the page is
 * looked at. `#p=` holds a cut by itself, and stands in when the server no longer has the film.
 */
import { CutDoc } from "./cut/doc.ts";
import { cutsOf } from "./cut/meta.ts";
import { unpackCut } from "./cut/share.ts";
import { readFilm } from "./mcp/gate.ts";
import type { NamedCut } from "./cut/types.ts";
import type { SqlJsStatic } from "sql.js";

export interface Link { film: string | null; cut: string | null }
export function linkOf(at: { search: string; hash: string }): Link | null {
  const film = new URLSearchParams(at.search).get("film"), cut = /^#p=(.*)$/.exec(at.hash)?.[1] || null;
  return film || cut ? { film, cut } : null;
}
/** The same address without the link, for when the person opens something else in this tab. */
export function withoutLink(href: string) {
  const url = new URL(href);
  url.searchParams.delete("film"); url.searchParams.delete("sample"); url.hash = "";
  return url.pathname + url.search;
}

const MIN = 60_000;
/** How long to wait before asking again, by how long nothing has changed. Null means stop until the person is back. */
export const pace = (quiet: number) => (quiet < 2 * MIN ? 2000 : quiet < 30 * MIN ? 5000 : null);

/** Said instead of a time to wait: stop asking until the person comes back. */
export const REST = Infinity;

const DAY = 24 * 60 * MIN;
/** `Retry-After` in milliseconds. It holds seconds or a date. A timer cannot wait longer than a few weeks, so a day is the most. */
export function waitOf(header: string | null, now = Date.now()): number {
  if (!header) return 0;
  const ms = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) ? Math.min(DAY, Math.max(0, ms)) : 0;
}

export interface Pulled { bytes: Uint8Array; version: number; tag: string }
type Get = (url: string, init: RequestInit) => Promise<Response>;

/** Asks for one film, and only gets bytes when there is a version that has not been on screen yet. */
export class Puller {
  version = 0;
  private tag = "";
  private url: string;
  private get: Get;
  private patience: number;
  constructor(film: string, get: Get = (u, i) => fetch(u, i), patience = 10_000) { this.url = `/api/films/${encodeURIComponent(film)}`; this.get = get; this.patience = patience; }
  /** Gives up after `patience`, the whole download included, or as soon as `signal` says nobody is watching. */
  async pull(signal?: AbortSignal): Promise<{ status: number; next: Pulled | null; wait: number }> {
    const late = AbortSignal.timeout(this.patience);
    const res = await this.get(this.url, { cache: "no-store", headers: this.tag ? { "if-none-match": this.tag } : {}, signal: signal ? AbortSignal.any([signal, late]) : late });
    const { status } = res, version = Number(res.headers.get("x-cut-version") ?? 0), wait = waitOf(res.headers.get("retry-after"));
    if (status !== 200 || version <= this.version) { await res.body?.cancel().catch(() => {}); return { status, next: null, wait }; }
    return { status, next: { bytes: await readFilm(res), version, tag: res.headers.get("etag") ?? "" }, wait };
  }
  /** This version made it to the screen. Until someone says so it is asked for again, so a failed show is not the end. */
  shown({ version, tag }: Pulled) { this.version = version; this.tag = tag; }
}

/** Calls `ask` at the pace above while the page is visible. Coming back to the page starts over at once. */
export class Watch {
  private quietSince = Date.now();
  private last = -1e9;
  /** The server named a time to come back. Nothing gets past it, not even someone returning to the page. */
  private notBefore = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private stopped = false;
  private ask: () => Promise<{ changed: boolean; wait: number }>;
  private visible: () => boolean;
  constructor(ask: Watch["ask"], visible: () => boolean) { this.ask = ask; this.visible = visible; }
  /** Begin, or begin again after a rest. */
  wake = () => { this.quietSince = Date.now(); this.plan(this.last + 2000 - Date.now()); };
  sleep = () => clearTimeout(this.timer);
  hold(ms: number) { this.notBefore = Math.max(this.notBefore, Date.now() + ms); }
  stop() { this.stopped = true; this.sleep(); }
  private plan(ms: number | null) {
    this.sleep();
    if (this.stopped || this.busy || ms === null || !this.visible()) return;
    this.timer = setTimeout(() => void this.turn(), Math.max(0, ms, this.notBefore - Date.now()));
  }
  private async turn() {
    this.busy = true;
    this.last = Date.now();
    const { changed, wait } = await this.ask().catch(() => ({ changed: false, wait: 0 }));
    this.busy = false;
    if (changed) this.quietSince = Date.now();
    if (wait !== REST) this.hold(wait);
    this.plan(wait === REST ? null : pace(Date.now() - this.quietSince));
  }
}

/** Put one question in front of several methods: when `refuse` says yes, the call does nothing. */
export function lookOnly<T extends object>(on: T, names: (keyof T & string)[], refuse: (name: string, args: unknown[]) => boolean) {
  for (const name of names) {
    const run = (on[name] as (...a: unknown[]) => unknown).bind(on);
    Object.assign(on, { [name]: (...args: unknown[]) => (refuse(name, args) ? undefined : run(...args)) });
  }
}

export interface Screen {
  sql: SqlJsStatic;
  sample: () => Promise<Uint8Array>;
  /**
   * Put a film on screen, and say whether it is there now. From this call on the film belongs to the screen, which
   * closes it when it is not shown. `fresh` is false when it is a newer version of the one that is playing.
   */
  show: (doc: CutDoc, fresh: boolean) => Promise<boolean>;
  tell: (text: string) => void;
}
/** Open a link and keep watching it, until `signal` is aborted. Then no request, timer or listener is left. */
export async function openLink(link: Link, { sql, sample, show, tell }: Screen, signal: AbortSignal): Promise<void> {
  const puller = link.film ? new Puller(link.film) : null;
  /** Open a film with one of its cuts live. Nothing stays open when that fails, or when nobody wants it any more. */
  const open = async (bytes: Uint8Array, pick?: (doc: CutDoc) => NamedCut | Promise<NamedCut>) => {
    const doc = CutDoc.open(sql, bytes);
    try { const cut = await pick?.(doc); if (cut) doc.setSwitches(cut.switches, cut); } catch (e) { doc.close(); throw e; }
    if (signal.aborted) { doc.close(); return null; }
    return doc;
  };
  const first = await puller?.pull(signal).catch(() => null);
  if (signal.aborted) return;

  let there = false;
  if (first?.next) try {
    const doc = await open(first.next.bytes, (d) => cutsOf(d.graph()).at(-1)!);
    if (!doc || !(await show(doc, true))) return;
    puller!.shown(first.next);
    there = true;
  } catch { /* a film that cannot be opened: go on with what the link itself holds */ }
  if (!there) {
    const bytes = await sample();
    let doc: CutDoc | null = null, told = link.film && !link.cut ? `${first?.status === 404 ? "This film is no longer on the server." : "This film cannot be reached right now."} Here is the bundled one.` : "";
    if (signal.aborted) return;
    if (link.cut) try { doc = await open(bytes, (d) => unpackCut(d, link.cut!)); } catch (e) { told = (e as Error).message; }
    if (signal.aborted) return;
    doc ??= await open(bytes);
    if (!doc || !(await show(doc, true))) return;
    if (told) tell(told);
  }
  if (signal.aborted) return;

  addEventListener("hashchange", () => location.reload(), { signal }); // another link was pasted into this tab, and only its last part differs
  if (!puller) return;
  // A film the server has forgotten rarely comes back, so after a few misses the page only asks when someone returns to it.
  let misses = first?.status === 404 ? 3 : 0;
  const looking = () => document.visibilityState === "visible";
  /** A version that arrived while nobody was looking. It is put on screen when someone is, so nothing starts to play in a hidden tab. */
  let held: Pulled | null = null;
  const put = async (next: Pulled) => {
    held = looking() ? null : next;
    if (!held && !signal.aborted && (await show(CutDoc.open(sql, next.bytes), false))) puller.shown(next);
  };
  const watch = new Watch(async () => {
    const { status, next, wait } = await puller.pull(signal);
    misses = status === 404 ? misses + 1 : 0;
    if (next) await put(next);
    return { changed: !!next, wait: misses >= 3 ? REST : wait };
  }, looking);
  const seen = () => {
    if (!looking()) return watch.sleep();
    if (held) void put(held).catch(() => {}); // one that cannot be shown is asked for again
    watch.wake();
  };
  signal.addEventListener("abort", () => { watch.stop(); held = null; }, { once: true });
  document.addEventListener("visibilitychange", seen, { signal });
  addEventListener("focus", seen, { signal });
  watch.hold(first?.wait ?? 0);
  if (!misses) watch.wake();
}
