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
  room: { tab: string; proposals: Proposal[]; applied: Record<string, string>; composer: string | null; proposalNote: string | null; proposalFor: string | null };
  at: number;
}
export type Slot = "current" | "previous";
interface Take { blob: Blob; name: string; at: number }

let opening: Promise<IDBDatabase> | null = null;
const open = () => (opening ??= new Promise<IDBDatabase>((ok, no) => {
  const req = indexedDB.open("altcuts", 1);
  req.onupgradeneeded = () => { req.result.createObjectStore("films"); req.result.createObjectStore("takes"); };
  req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); opening = null; }; ok(req.result); };
  req.onerror = () => { opening = null; no(req.error); };
  req.onblocked = () => { opening = null; no(new Error("blocked")); };
}));
const run = async <T>(store: "films" | "takes", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
  const db = await open();
  return new Promise((ok, no) => {
    const tx = db.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(req?.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
};

/** A flag the page can read before anything loads, so the bundled poster is not flashed over someone's own film. */
const mark = (on: boolean) => { try { if (on) localStorage.setItem("altcuts.session", "1"); else localStorage.removeItem("altcuts.session"); } catch { /* private mode */ } };

export const loadFilm = (slot: Slot) => run<Saved | undefined>("films", "readonly", (s) => s.get(slot)).catch(() => undefined);
export const saveFilm = async (slot: Slot, film: Saved) => { await run("films", "readwrite", (s) => s.put(film, slot)); if (slot === "current") mark(true); };
export const dropFilm = async (slot: Slot) => { await run("films", "readwrite", (s) => s.delete(slot)).catch(() => {}); if (slot === "current") mark(false); };
export const loadTake = async (key: string) => (await run<Take | undefined>("takes", "readonly", (s) => s.get(key)).catch(() => undefined))?.blob;

/** Store one take, and let go of the oldest ones beyond `keep`. */
export async function saveTake(key: string, blob: Blob, name: string, keep = 4) {
  await run("takes", "readwrite", (s) => s.put({ blob, name, at: Date.now() } satisfies Take, key));
  const keys = (await run<IDBValidKey[]>("takes", "readonly", (s) => s.getAllKeys())) ?? [];
  if (keys.length <= keep) return;
  const used = new Set((await Promise.all([loadFilm("current"), loadFilm("previous")])).flatMap((f) => Object.values(f?.media ?? {})));
  const spare = (await Promise.all(keys.filter((k) => k !== key && !used.has(String(k))).map(async (k) => ({ k, at: (await run<Take | undefined>("takes", "readonly", (s) => s.get(k)))?.at ?? 0 })))).sort((a, b) => a.at - b.at);
  for (const { k } of spare.slice(0, keys.length - keep)) await run("takes", "readwrite", (s) => s.delete(k));
}

/** The file's own hash names it, so a .cut finds its video again even after a reset. */
export async function keyOf(file: Blob) {
  if (file.size < 400e6 && globalThis.crypto?.subtle) return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return null;
}
