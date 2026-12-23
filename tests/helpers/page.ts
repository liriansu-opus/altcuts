/** Just enough of a browser to run the real room in Node: storage, addresses, events and a network that a test can hold. There is no picture. */
import { setMaxListeners } from "node:events";
import { readFileSync } from "node:fs";
import type { Saved } from "../../lib/persist.ts";
import { Room } from "../../lib/store.ts";
import { makeServer } from "../../lib/mcp/server.ts";
import { FileDriver } from "../../lib/mcp/store.ts";
import { createFilm, proposeCut, type Desk } from "../../lib/mcp/tools.ts";
import { SQL, scratch } from "./films.ts";

const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
export const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
export async function until(what: string, fn: () => unknown, ms = 6000) {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(5)) if (fn()) return;
  throw new Error(`waited too long: ${what}`);
}
/** Open until someone holds it. */
export class Gate {
  private shut: Promise<void> | null = null;
  private free = () => {};
  hold() { this.shut = new Promise((ok) => { this.free = ok; }); }
  release() { this.shut = null; this.free(); }
  async pass(signal?: AbortSignal | null) {
    while (this.shut) await Promise.race([this.shut, new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)))]);
    signal?.throwIfAborted();
  }
}

// ---- storage ----
type Fault = "throw" | "abort" | null;
/**
 * `writes` holds every write back. `heard` lists what was asked for, the moment it is asked, and `log` what came of it.
 * `fault` breaks one request: it throws on the spot, or the transaction it belongs to is taken back at the end.
 */
export const db = { films: new Map<string, unknown>(), takes: new Map<string, unknown>(), log: [] as string[], heard: [] as string[], writes: new Gate(), fault: null as null | ((what: string) => Fault) };
export const kept = (slot: "current" | "previous") => db.films.get(slot) as Saved | undefined;
const answer = (work: (req: Record<string, unknown>) => void) => { const req: Record<string, unknown> = {}; queueMicrotask(() => work(req)); return req; };
const call = (f: unknown) => { if (typeof f === "function") f(); };
const full = () => new DOMException("There is no room left.", "QuotaExceededError");
/** All of a transaction lands, or none of it. */
function transaction(name: "films" | "takes", mode: string) {
  const tx: Record<string, unknown> = { error: null }, jobs: (() => void)[] = [], done: [string, () => void][] = [];
  let draft = new Map<string, unknown>(), over = false;
  const undo = (error: unknown) => { if (over) return; over = true; tx.error = error; queueMicrotask(() => call(tx.onabort)); };
  const ask = (what: string, fn: () => unknown) => {
    if (over) throw new DOMException("The transaction is over.", "TransactionInactiveError");
    const fault = db.fault?.(what);
    db.heard.push(what);
    if (fault === "throw") throw full();
    const r: Record<string, unknown> = {};
    jobs.push(() => { if (fault === "abort") return undo(full()); r.result = fn(); try { call(r.onsuccess); } catch { undo(new DOMException("A handler failed.", "AbortError")); } });
    return r;
  };
  const write = (what: string, fn: (to: Map<string, unknown>) => void) => ask(what, () => { fn(draft); done.push([what, () => fn(db[name])]); });
  tx.abort = () => undo(null);
  tx.objectStore = () => ({
    get: (k: string) => ask(`get ${k}`, () => draft.get(k)), getAllKeys: () => ask("keys", () => [...draft.keys()]),
    put: (v: unknown, k: string) => { const copy = structuredClone(v); return write(`put ${k}`, (to) => to.set(k, copy)); },
    delete: (k: string) => write(`delete ${k}`, (to) => to.delete(k)),
  });
  void (async () => {
    await sleep(0);
    if (mode === "readwrite") await db.writes.pass();
    draft = new Map(db[name]);
    for (const job of jobs) { if (over) break; job(); }
    if (over) return;
    over = true;
    for (const [what, land] of done) { land(); db.log.push(what); }
    call(tx.oncomplete);
  })();
  return tx;
}
put("indexedDB", { open: () => answer((req) => { req.result = { close() {}, createObjectStore() {}, transaction }; call(req.onsuccess); }) });
for (const name of ["localStorage", "sessionStorage"]) { const m = new Map<string, string>(); put(name, { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }); }

// ---- a page ----
const page = new EventTarget();
setMaxListeners(0, page);
put("addEventListener", page.addEventListener.bind(page));
put("removeEventListener", page.removeEventListener.bind(page));
/** Something happens to the window: `focus`, `pagehide`, `hashchange`. */
export const happen = (name: string) => page.dispatchEvent(new Event(name));
const element = (tag: string) => tag === "canvas" ? { getContext: () => ({ drawImage() {} }), toDataURL: () => "data:," }
  : { videoWidth: 16, videoHeight: 9, removeAttribute() {}, load() {}, onseeked: null as null | (() => void), set currentTime(_: number) { queueMicrotask(() => this.onseeked?.()); } };
const doc = Object.assign(new EventTarget(), { visibilityState: "visible", get hidden() { return this.visibilityState !== "visible"; }, createElement: element });
setMaxListeners(0, doc);
put("document", doc);
export function look(visible: boolean) { doc.visibilityState = visible ? "visible" : "hidden"; doc.dispatchEvent(new Event("visibilitychange")); }
export let at = new URL("http://localhost:3000/");
put("location", { get href() { return at.href; }, get search() { return at.search; }, get hash() { return at.hash; }, get origin() { return at.origin; }, reload() {} });
put("history", { replaceState: (_: unknown, __: string, to: string) => { at = new URL(to, at); } });
put("requestAnimationFrame", () => 0);
put("cancelAnimationFrame", () => {});
put("AudioContext", class {
  state = "suspended"; currentTime = 0; destination = {};
  addEventListener() {} removeEventListener() {} async resume() {}
  async decodeAudioData() { return { sampleRate: 48000, length: 4800, duration: 0.1, getChannelData: () => new Float32Array(4800) }; }
});

// ---- the network ----
type Answer = (url: string, init: RequestInit) => Response | Promise<Response> | null;
/** Every address that was asked for, what answers for films, and a gate in front of it. */
export const net = { asked: [] as string[], films: (() => null) as Answer, gate: new Gate(), calls: (what: string) => net.asked.filter((u) => u.includes(what)).length };
put("fetch", async (url: string, init: RequestInit = {}) => {
  net.asked.push(url);
  if (url.startsWith("/api/films/")) { await net.gate.pass(init.signal); return (await net.films(url, init)) ?? new Response(null, { status: 404 }); }
  if (url.endsWith(".cut.gz")) return new Response(readFileSync(new URL(`../../public${url}`, import.meta.url)));
  if (url.startsWith("/api/")) return Response.json({ ffmpeg: false });
  return new Response(`the file ${url}`);
});

const rooms: Room[] = [];
/** A page at `to`, with nothing loaded yet. Call `boot` on it. */
export function visit(to = "/") {
  at = new URL(to, "http://localhost:3000"); doc.visibilityState = "visible";
  net.asked.length = 0; net.films = () => null; net.gate.release(); db.writes.release(); db.fault = null; db.log.length = db.heard.length = 0;
  const room = new Room({ sql: async () => SQL });
  rooms.push(room);
  return room;
}
/** Leave every page that was visited: nothing asks, nothing is open. */
export async function leave() {
  net.gate.release(); db.writes.release(); db.fault = null;
  for (const r of rooms) { r.unfollow(); await until("the room to be quiet", () => r.state.saved !== "saving"); r.doc?.close(); }
  rooms.length = 0;
  db.films.clear(); db.takes.clear(); db.log.length = db.heard.length = 0;
}

const place = scratch();
/** A server with one film in it, answering for this page. */
export async function shared() {
  const store = new FileDriver(place()), desk: Desk = { store, site: "http://localhost:3000" }, server = makeServer(() => store), made = await createFilm(desk);
  const films = (url: string, init: RequestInit) => server.film(new Request(`http://localhost:3000${url}`, { headers: init.headers }), decodeURIComponent(url.split("/").at(-1)!));
  const cut = (title: string) => proposeCut(desk, made.filmId, { title, bet: "One more.", changes: [{ switch: "sw_hook", build: { label: title, lines: [{ sound: "end_slam", line: "deleted" }, { sound: "hook_cold", line: "survived" }] } }] });
  return { id: made.shareId, films, cut };
}
