"use client";
/** Keeps the open film in this browser: the .cut file itself, the takes a person brought, and the state of the room. */
import type { Proposal } from "./cut/assemble.ts";
import type { LogEntry } from "./cut/doc.ts";

export interface Saved {
  bytes: Uint8Array;
  sample: boolean;
  /** Asset id to the key of its file in the media store. Empty for the bundled film. */
  media: Record<string, string>;
  log: LogEntry[];
  time: number;
  room: { tab: string; proposals: Proposal[]; applied: Record<string, string>; proposalNote: string | null; proposalFor: string | null };
  at: number;
}
export type Slot = "current" | "previous";
interface Take { blob: Blob; name: string; at: number }

/**
 * This browser keeps nothing for this page, by its settings. Then there is no film to protect, and none is ever written
 * either: the answer stays the same until the page is loaded again.
 */
export class NoStorage extends Error {}

let opening: Promise<IDBDatabase> | null = null;
const open = () => (opening ??= new Promise<IDBDatabase>((ok, no) => {
  let req: IDBOpenDBRequest;
  try { req = indexedDB.open("altcuts", 1); } catch { return no(new NoStorage("This browser keeps nothing for this page.")); }
  req.onupgradeneeded = () => { req.result.createObjectStore("films"); req.result.createObjectStore("takes"); };
  req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); opening = null; }; ok(req.result); };
  req.onerror = () => { opening = null; no(req.error); };
  req.onblocked = () => { opening = null; no(new Error("blocked")); };
}));
/** One transaction. It lands as a whole, or it is taken back as a whole and says why. */
const run = async <T>(store: "films" | "takes", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
  const db = await open();
  return new Promise((ok, no) => {
    const tx = db.transaction(store, mode);
    let req: IDBRequest<T> | void;
    tx.oncomplete = () => ok(req?.result);
    tx.onabort = () => no(tx.error ?? new DOMException("Nothing was written.", "AbortError"));
    // A request that throws does not stop the ones before it, so they are taken back by hand.
    try { req = fn(tx.objectStore(store)); } catch (e) { no(e); tx.abort(); }
  });
};

/** A flag the page can read before anything loads, so the bundled poster is not flashed over someone's own film. */
const mark = (on: boolean) => { try { if (on) localStorage.setItem("altcuts.session", "1"); else localStorage.removeItem("altcuts.session"); } catch { /* private mode */ } };

/** Undefined means that there is none. A film that is there and cannot be read is an error, and the two must not be mixed up. */
export const loadFilm = (slot: Slot) => run<Saved | undefined>("films", "readonly", (s) => s.get(slot));
export const saveFilm = async (slot: Slot, film: Saved) => { await run("films", "readwrite", (s) => s.put(film, slot)); if (slot === "current") mark(true); };
/**
 * The film that leaves becomes `previous`: `film`, or without one whatever `current` holds. What becomes of `current`
 * itself is part of the same step. All of it happens or none of it, and then it throws. Says whether there was a film.
 */
export async function putAside(film: Saved | null, current: "drop" | Saved): Promise<boolean> {
  let found = !!film;
  await run("films", "readwrite", (s) => {
    const move = (leaves: Saved | undefined) => {
      if (leaves) { found = true; s.put(leaves, "previous"); }
      if (current === "drop") s.delete("current"); else s.put(current, "current");
    };
    if (film) return move(film);
    const held: IDBRequest<Saved | undefined> = s.get("current");
    held.onsuccess = () => move(held.result);
  });
  mark(current !== "drop");
  return found;
}
/**
 * Undo a `putAside` whose film never got on screen: the one it moved to `previous` is `current` again, or nothing is if
 * there was none. When `current` holds something else by now, another page put it there, and it stays.
 */
export async function takeBack(film: Saved, found: boolean) {
  let none = false;
  await run("films", "readwrite", (s) => {
    const held: IDBRequest<Saved | undefined> = s.get("current"), last: IDBRequest<Saved | undefined> = s.get("previous");
    last.onsuccess = () => {
      const now = held.result;
      if (!now || now.at !== film.at || now.bytes.length !== film.bytes.length || now.bytes.some((b, i) => b !== film.bytes[i])) return;
      if (found && last.result) s.put(last.result, "current"); else { none = true; s.delete("current"); }
    };
  });
  if (none) mark(false);
}
export const loadTake = async (key: string) => (await run<Take | undefined>("takes", "readonly", (s) => s.get(key)).catch(() => undefined))?.blob;

/** Store one take, and let go of the oldest ones beyond `keep`. */
export async function saveTake(key: string, blob: Blob, name: string, keep = 4) {
  await run("takes", "readwrite", (s) => s.put({ blob, name, at: Date.now() } satisfies Take, key));
  const keys = (await run<IDBValidKey[]>("takes", "readonly", (s) => s.getAllKeys())) ?? [];
  if (keys.length <= keep) return;
  const films = await Promise.all([loadFilm("current"), loadFilm("previous")]).catch(() => null);
  if (!films) return; // nobody can say which takes are still needed, so all of them stay
  const used = new Set(films.flatMap((f) => Object.values(f?.media ?? {})));
  const spare = (await Promise.all(keys.filter((k) => k !== key && !used.has(String(k))).map(async (k) => ({ k, at: (await run<Take | undefined>("takes", "readonly", (s) => s.get(k)))?.at ?? 0 })))).sort((a, b) => a.at - b.at);
  for (const { k } of spare.slice(0, keys.length - keep)) await run("takes", "readwrite", (s) => s.delete(k));
}

/** The file's own hash names it, so a .cut finds its video again even after a reset. */
export async function keyOf(file: Blob) {
  if (file.size < 400e6 && globalThis.crypto?.subtle) return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return null;
}
