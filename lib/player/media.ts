"use client";
/** Loads every take once: a blob URL for picture (instant seeks) and decoded samples for sound. */
import type { Graph } from "../cut/types.ts";

export interface Clip {
  id: string;
  url: string;
  blob: Blob;
  sound: AudioBuffer | null;
  /** 50 loudness values per second, 0 to 1. */
  peaks: Float32Array | null;
}

let shared: AudioContext | null = null;
export const audioContext = () => (shared ??= new AudioContext({ latencyHint: "interactive", sampleRate: 48000 }));

export const PEAK_RATE = 50;
export function peaksOf(buf: AudioBuffer) {
  const data = buf.getChannelData(0), step = buf.sampleRate / PEAK_RATE, out = new Float32Array(Math.ceil(data.length / step));
  let top = 0.001;
  for (let i = 0; i < out.length; i++) {
    let sum = 0, n = 0;
    for (let k = Math.floor(i * step); k < Math.min(data.length, (i + 1) * step); k += 4) { sum += data[k] * data[k]; n++; }
    out[i] = Math.sqrt(sum / Math.max(1, n));
    top = Math.max(top, out[i]);
  }
  for (let i = 0; i < out.length; i++) out[i] /= top;
  return out;
}

export async function makeClip(id: string, blob: Blob, hasSound: boolean): Promise<Clip> {
  let sound: AudioBuffer | null = null;
  // Decoding a very long file in memory is not worth it; the player falls back to the video element's own sound.
  if (hasSound && blob.size < 400e6) {
    try { sound = await audioContext().decodeAudioData(await blob.arrayBuffer()); } catch { sound = null; }
  }
  return { id, url: URL.createObjectURL(blob), blob, sound, peaks: sound && peaksOf(sound) };
}

/** The page starts two downloads before the app has loaded. Whoever asks for them first takes them over. */
export function get(url: string, urgent = true): Promise<Response> {
  const early = (globalThis as { __early?: Record<string, Promise<Response>> }).__early, started = early?.[url];
  if (started) { delete early[url]; return started; }
  return fetch(url, { priority: urgent ? "high" : "low" });
}

/** Where a take comes from: the app's own folder, or a file this browser holds. */
export type Source = { url: string } | { blob: Blob };
interface Item { source: Source; sound: boolean; job: Promise<void> | null; failed: boolean }

export const PLAYABLE = new Set(["video", "audio", "av", "image"]);

/**
 * The takes of the open film. They arrive in the order they are needed: the shot on screen first,
 * then whatever the number keys could jump to, then the rest while the film already plays.
 */
export class MediaLibrary {
  readonly clips = new Map<string, Clip>();
  private items = new Map<string, Item>();
  onArrive: ((id: string) => void) | null = null;

  get(asset: string) { return this.clips.get(asset) ?? null; }
  get total() { return this.items.size; }
  /** Missing on purpose: an asset nobody can provide must not hold up the film. */
  lacks(asset: string) { const item = this.items.get(asset); return !!item && !item.failed && !this.clips.has(asset); }
  get failed() { return [...this.items].filter(([, i]) => i.failed).map(([id]) => id); }

  /** Switch to another film. Takes that both films share stay loaded. Returns true when nothing had to go. */
  reset(g: Graph, sources: Map<string, Source>, ready: Clip[] = []) {
    const items = new Map<string, Item>();
    for (const a of g.assets.values()) {
      const source = sources.get(a.id), old = this.items.get(a.id);
      if (!source) continue;
      const shared = old && ("url" in source ? "url" in old.source && old.source.url === source.url : "blob" in old.source && old.source.blob === source.blob);
      items.set(a.id, shared ? old : { source, sound: a.kind === "av" || a.kind === "audio", job: null, failed: false });
    }
    let kept = true;
    for (const [id, c] of this.clips) if (items.get(id) !== this.items.get(id)) { URL.revokeObjectURL(c.url); this.clips.delete(id); kept = false; }
    this.items = items;
    for (const c of ready) this.clips.set(c.id, c);
    return kept;
  }

  private load(id: string, item: Item, urgent: boolean): Promise<void> {
    const gone = () => this.items.get(id) !== item;
    return (item.job ??= (async () => {
      item.failed = false;
      for (let attempt = 0; ; attempt++) {
        try {
          let blob: Blob;
          if ("blob" in item.source) blob = item.source.blob;
          else {
            const res = await get(item.source.url, urgent);
            if (!res.ok) throw new Error(String(res.status));
            blob = await res.blob();
          }
          const clip = await makeClip(id, blob, item.sound);
          if (gone()) { URL.revokeObjectURL(clip.url); return; }
          this.clips.set(id, clip);
          this.onArrive?.(id);
          return;
        } catch {
          if (gone()) return;
          if (attempt === 2) { item.failed = true; item.job = null; return; }
          await new Promise((ok) => setTimeout(ok, 400 * 2 ** attempt));
        }
      }
    })());
  }
  /** Load these now. Resolves when each one is here or has failed for good. */
  async ensure(ids: Iterable<string>) {
    await Promise.all([...new Set(ids)].map((id) => { const item = this.items.get(id); return item && !this.clips.has(id) ? this.load(id, item, true) : undefined; }));
  }
  /** Load everything else quietly, a few at a time, in the given order. */
  async fill(order: string[], lanes = 3) {
    const items = this.items, queue = [...new Set([...order, ...this.items.keys()])];
    await Promise.all(Array.from({ length: lanes }, async () => {
      for (let id = queue.shift(); id !== undefined && items === this.items; id = queue.shift()) {
        const item = this.items.get(id);
        if (item && !this.clips.has(id)) await this.load(id, item, false);
      }
    }));
  }
}
