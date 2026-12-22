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

export class MediaLibrary {
  readonly clips = new Map<string, Clip>();
  get(asset: string) { return this.clips.get(asset) ?? null; }

  /** `local` holds files the person dropped together with the .cut, by file name. */
  async load(g: Graph, base: string, onProgress: (done: number, total: number) => void, local: Map<string, Blob> = new Map()) {
    const list = [...g.assets.values()].filter((a) => a.uri && ["video", "audio", "av", "image"].includes(a.kind) && !this.clips.has(a.id));
    let done = 0;
    onProgress(0, list.length);
    const missing: string[] = [];
    await Promise.all(list.map(async (a) => {
      try {
        const mine = local.get(a.uri!.split("/").at(-1)!), res = mine ? null : await fetch(base + a.uri);
        if (res && !res.ok) throw new Error(String(res.status));
        this.clips.set(a.id, await makeClip(a.id, mine ?? (await res!.blob()), a.kind === "av" || a.kind === "audio"));
      } catch { missing.push(a.uri!); }
      onProgress(++done, list.length);
    }));
    return missing;
  }
  dispose() {
    for (const c of this.clips.values()) URL.revokeObjectURL(c.url);
    this.clips.clear();
  }
}
