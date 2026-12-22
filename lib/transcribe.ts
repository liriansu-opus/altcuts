"use client";
/** Sends the sound of one take, in small mono pieces, and gets timed words back. The picture is never sent. */
import type { SpokenLine } from "./cut/doc.ts";
import { chunksOf, linesFromWords, type SpokenWord } from "./cut/transcript.ts";
import { PEAK_RATE } from "./player/media.ts";

const RATE = 16000;

async function wav(sound: AudioBuffer, from: number, to: number) {
  const n = Math.max(1, Math.round((to - from) * RATE)), off = new OfflineAudioContext(1, n, RATE), node = off.createBufferSource();
  node.buffer = sound; node.connect(off.destination); node.start(0, from, to - from);
  const data = (await off.startRendering()).getChannelData(0), v = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 32767, true);
  return new Blob([v.buffer as ArrayBuffer], { type: "audio/wav" });
}

export async function transcribe(sound: AudioBuffer, peaks: Float32Array, headers: Record<string, string>, onProgress: (p: number) => void, signal: AbortSignal): Promise<SpokenLine[]> {
  // Serverless functions take about 4.5 MB per request. 110 seconds of 16 kHz mono is 3.5 MB.
  const parts = chunksOf(peaks, PEAK_RATE, sound.duration), words: SpokenWord[][] = [];
  let done = 0, next = 0;
  await Promise.all(Array.from({ length: Math.min(3, parts.length) }, async () => {
    while (next < parts.length) {
      const i = next++, [from, to] = parts[i];
      const res = await fetch("/api/transcribe", { method: "POST", signal, headers: { "content-type": "audio/wav", ...headers }, body: await wav(sound, from, to) });
      const got = (await res.json().catch(() => null)) as { words?: SpokenWord[]; error?: string } | null;
      if (!res.ok || !got?.words) throw new Error(got?.error ?? `The transcription answered ${res.status}.`);
      words[i] = got.words.map((w) => ({ text: w.text, start: from + w.start, end: Math.min(to, from + w.end) }));
      onProgress(++done / parts.length);
    }
  }));
  return linesFromWords(words.flat().sort((a, b) => a.start - b.start));
}
