/** Just enough of a browser to run the real room in Node: storage that can be made slow, downloads that are kept, no picture. */
import { existsSync, readFileSync } from "node:fs";
import initSqlJs from "sql.js";
import { Room } from "../../lib/store.ts";
import type { Mp4Request } from "../../lib/export/mp4-browser.ts";

export const SQL = await initSqlJs();
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
export const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
export async function until(what: string, fn: () => unknown, ms = 4000) {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(5)) if (fn()) return;
  throw new Error(`waited too long: ${what}`);
}

/** A gate that is open until someone holds it. */
export class Gate {
  private shut: Promise<void> | null = null;
  private open = () => {};
  hold() { this.shut = new Promise((ok) => { this.open = ok; }); }
  release() { this.shut = null; this.open(); }
  async pass() { while (this.shut) await this.shut; }
}

// ---- storage ----
type Store = Map<string, unknown>;
export const db = { films: new Map() as Store, takes: new Map() as Store, writes: new Gate(), log: [] as string[] };
const request = (work: (req: Record<string, unknown>) => void) => { const req: Record<string, unknown> = {}; queueMicrotask(() => work(req)); return req; };
const call = (f: unknown) => { if (typeof f === "function") f(); };
put("indexedDB", { open: () => request((req) => {
  req.result = {
    close() {}, createObjectStore() {},
    transaction(name: "films" | "takes", mode: string) {
      const tx: Record<string, unknown> = {}, map = db[name], jobs: (() => void)[] = [];
      const ask = (fn: () => unknown) => { const r: Record<string, unknown> = {}; jobs.push(() => { r.result = fn(); call(r.onsuccess); }); return r; };
      tx.objectStore = () => ({
        get: (k: string) => ask(() => map.get(k)), getAllKeys: () => ask(() => [...map.keys()]),
        put: (v: unknown, k: string) => { const copy = structuredClone(v); return ask(() => { db.log.push(`put ${k}`); map.set(k, copy); }); },
        delete: (k: string) => ask(() => { db.log.push(`delete ${k}`); map.delete(k); }),
      });
      void (async () => { await sleep(1); if (mode === "readwrite") await db.writes.pass(); for (const j of jobs) j(); call(tx.oncomplete); })();
      return tx;
    },
  };
  call(req.onsuccess);
}) });
for (const name of ["localStorage", "sessionStorage"]) { const m = new Map<string, string>(); put(name, { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }); }

// ---- a page ----
export const downloads: { name: string; blob: Promise<Blob> }[] = [];
const urls = new Map<string, Blob>(), makeUrl = URL.createObjectURL.bind(URL);
URL.createObjectURL = (b: Blob) => { const u = makeUrl(b); urls.set(u, b); return u; };
const element = (tag: string) => tag === "a" ? { href: "", download: "", remove() {}, click() { downloads.push({ name: this.download, blob: Promise.resolve(urls.get(this.href)!) }); } }
  : tag === "canvas" ? { getContext: () => ({ drawImage() {} }), toDataURL: () => "data:," }
  : { videoWidth: 16, videoHeight: 9, removeAttribute() {}, load() {}, onseeked: null as null | (() => void), set currentTime(_: number) { queueMicrotask(() => this.onseeked?.()); } };
put("document", { hidden: false, body: { append() {} }, addEventListener() {}, createElement: element });
put("addEventListener", () => {});
put("location", { href: "http://localhost:3000/", search: "", hash: "", origin: "http://localhost:3000" });
let frames: (() => void)[] = [];
put("requestAnimationFrame", (fn: () => void) => frames.push(fn));
put("cancelAnimationFrame", () => {});
/** Draw one frame, and let the work that waited for it run. */
export async function frame() { const now = frames; frames = []; for (const f of now) f(); await sleep(4); }
put("AudioContext", class {
  state = "suspended"; currentTime = 0; destination = {};
  addEventListener() {} removeEventListener() {}
  async decodeAudioData() { return { sampleRate: 48000, length: 4800, duration: 0.1, getChannelData: () => new Float32Array(4800) }; }
});
// A download keeps its address for a minute. A test has no reason to wait for that.
const later = globalThis.setTimeout;
put("setTimeout", (fn: () => void, ms?: number, ...a: unknown[]) => { const t = later(fn, ms, ...a); if ((ms ?? 0) > 2000) (t as unknown as { unref(): void }).unref(); return t; });

// ---- the server ----
export const server = { gate: new Gate(), calls: [] as { url: string; body: unknown }[], answer: null as null | ((url: string, body: unknown) => Response | null) };
put("fetch", async (url: string, init: RequestInit = {}) => {
  server.calls.push({ url, body: init.body });
  if (init.method === "POST" || /renders|api/.test(url)) await Promise.race([server.gate.pass(), new Promise((_, no) => init.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))))]);
  init.signal?.throwIfAborted();
  const own = server.answer?.(url, init.body);
  if (own) return own;
  if (url.endsWith(".cut.gz") && existsSync(`public${url}`)) return new Response(readFileSync(`public${url}`));
  if (url.startsWith("/api/")) return Response.json({ ffmpeg: true });
  return new Response(`the file ${url}`); // which file was fetched is all a test needs to know
});

let last: Room | null = null;
/** A room with the bundled film open and every take in it. The room before it finishes writing first: they share one storage. */
export async function openRoom() {
  db.writes.release(); server.gate.release();
  await until("the last room is quiet", () => !last || (last.state.saved !== "saving" && !last.state.busy));
  db.films.clear(); db.takes.clear(); db.log.length = 0; downloads.length = 0; server.calls.length = 0; server.answer = null;
  const renders: Mp4Request[] = [], sql = { fail: false };
  const room = new Room({
    sql: async () => { if (sql.fail) throw new Error("no engine"); return SQL; },
    render: async (job) => { renders.push(job); await server.gate.pass(); return { blob: new Blob(["a render"]), skipped: 0 }; },
  });
  last = room;
  await room.boot();
  await until("every take", () => room.media.clips.size === room.media.total);
  await sleep(10);
  return { room, renders, sql };
}
