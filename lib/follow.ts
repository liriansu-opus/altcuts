/**
 * Watching a film someone shares by link. `?film=` names a film on the server and is asked for again while the page is
 * looked at. `#p=` holds a cut by itself, and stands in when the server no longer has the film.
 */
import { CutDoc } from "./cut/doc.ts";
import { cutsOf } from "./cut/meta.ts";
import { unpackCut } from "./cut/share.ts";
import { unpackFilm } from "./mcp/gate.ts";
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

export interface Pulled { bytes: Uint8Array; version: number }
type Get = (url: string, init: RequestInit) => Promise<Response>;

/** Asks for one film, and only gets bytes when there is a newer version. */
export class Puller {
  version = 0;
  private tag = "";
  private url: string;
  private get: Get;
  constructor(film: string, get: Get = (u, i) => fetch(u, i)) { this.url = `/api/films/${encodeURIComponent(film)}`; this.get = get; }
  async pull(): Promise<{ status: number; next: Pulled | null; wait: number }> {
    const res = await this.get(this.url, { cache: "no-store", headers: this.tag ? { "if-none-match": this.tag } : {} }), wait = Number(res.headers.get("retry-after") ?? 0) * 1000 || 0;
    if (res.status !== 200) return { status: res.status, next: null, wait };
    const version = Number(res.headers.get("x-cut-version") ?? 0), bytes = await unpackFilm(new Uint8Array(await res.arrayBuffer()));
    if (version <= this.version) return { status: 200, next: null, wait };
    this.version = version;
    this.tag = res.headers.get("etag") ?? "";
    return { status: 200, next: { bytes, version }, wait };
  }
}

/** Calls `ask` at the pace above while the page is visible. Coming back to the page starts over at once. */
export class Watch {
  private quietSince = Date.now();
  private last = -1e9;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private stopped = false;
  private ask: () => Promise<{ changed: boolean; wait: number }>;
  private visible: () => boolean;
  constructor(ask: Watch["ask"], visible: () => boolean) { this.ask = ask; this.visible = visible; }
  /** Begin, or begin again after a rest. */
  wake = () => { this.quietSince = Date.now(); this.plan(Math.max(0, this.last + 2000 - Date.now())); };
  sleep = () => clearTimeout(this.timer);
  stop() { this.stopped = true; this.sleep(); }
  private plan(ms: number | null) {
    this.sleep();
    if (this.stopped || this.busy || ms === null || !this.visible()) return;
    this.timer = setTimeout(() => void this.turn(), ms);
  }
  private async turn() {
    this.busy = true;
    this.last = Date.now();
    const { changed, wait } = await this.ask().catch(() => ({ changed: false, wait: 0 }));
    this.busy = false;
    if (changed) this.quietSince = Date.now();
    const next = pace(Date.now() - this.quietSince);
    this.plan(next === null || wait === REST ? null : Math.max(next, wait));
  }
}

/** Put one question in front of several methods: when `refuse` says yes, the call does nothing. */
export function lookOnly<T extends object>(on: T, names: (keyof T & string)[], refuse: (name: string, args: unknown[]) => boolean) {
  for (const name of names) {
    const run = (on[name] as (...a: unknown[]) => unknown).bind(on);
    Object.assign(on, { [name]: (...args: unknown[]) => (refuse(name, args) ? undefined : run(...args)) });
  }
}

interface Screen {
  sql: SqlJsStatic;
  sample: () => Promise<Uint8Array>;
  /** Put a film on screen. `fresh` is false when it is a newer version of the one that is playing. */
  show: (doc: CutDoc, fresh: boolean) => Promise<void> | void;
  tell: (text: string) => void;
}
/** Open a link and keep watching it. Returns a function that stops. */
export async function openLink(link: Link, { sql, sample, show, tell }: Screen): Promise<() => void> {
  const puller = link.film ? new Puller(link.film) : null, onNewest = (doc: CutDoc) => { const cut = cutsOf(doc.graph()).at(-1)!; doc.setSwitches(cut.switches, cut); return doc; };
  const first = await puller?.pull().catch(() => null);
  if (first?.next) await show(onNewest(CutDoc.open(sql, first.next.bytes)), true);
  else {
    const doc = CutDoc.open(sql, await sample());
    let told = link.film && !link.cut ? "This film is no longer on the server. Here is the bundled one." : "";
    if (link.cut) try { await unpackCut(doc, link.cut); } catch (e) { told = (e as Error).message; }
    await show(link.cut && !told ? onNewest(doc) : doc, true);
    if (told) tell(told);
  }
  const reload = () => location.reload(); // another link was pasted into this tab, and only its last part differs
  addEventListener("hashchange", reload);
  // A film the server has forgotten rarely comes back, so after a few misses the page only asks when someone returns to it.
  let misses = first?.status === 404 ? 3 : 0;
  const watch = puller ? new Watch(async () => {
    const { status, next, wait } = await puller.pull();
    misses = status === 404 ? misses + 1 : 0;
    if (next) await show(CutDoc.open(sql, next.bytes), false);
    return { changed: !!next, wait: misses >= 3 ? REST : wait };
  }, () => document.visibilityState === "visible") : null;
  const seen = () => (document.visibilityState === "visible" ? watch?.wake() : watch?.sleep());
  document.addEventListener("visibilitychange", seen);
  addEventListener("focus", seen);
  if (!misses) watch?.wake();
  return () => { watch?.stop(); removeEventListener("hashchange", reload); document.removeEventListener("visibilitychange", seen); removeEventListener("focus", seen); };
}
