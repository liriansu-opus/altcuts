"use client";
/**
 * Renders a cut to MP4 inside the browser, frame for frame, with the same cut points as the ffmpeg path.
 * Nothing is uploaded. mediabunny reads and writes the containers, WebCodecs does the coding.
 * Loaded only when someone exports.
 */
import type { CanvasSink as CanvasSinkT, Input as InputT, InputVideoTrack, VideoSample } from "mediabunny";
import { sec } from "../cut/rational.ts";
import type { Graph, Plan, PlanOverlay, Segment } from "../cut/types.ts";
import type { Clip } from "../player/media.ts";

export interface Mp4Request {
  g: Graph;
  plan: Plan;
  clip: (asset: string) => Clip | null;
  /** The finished render of a live graphic, when the film carries one. */
  cached: (uri: string) => Promise<Blob | null>;
  onProgress: (done: number) => void;
  signal: AbortSignal;
}
const even = (x: number) => Math.max(2, Math.round(x / 2) * 2);
const LONGEST_SIDE = 1920, WINDOW = 10;

export async function renderMp4({ g, plan, clip, cached, onProgress, signal }: Mp4Request) {
  if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") throw new Error("This browser cannot encode video. Use a current Chrome, Edge or Safari.");
  const mb = await import("mediabunny");
  const fps = sec(g.film.fps), sr = g.film.sampleRate, k = Math.min(1, LONGEST_SIDE / Math.max(g.film.width, g.film.height)), width = even(g.film.width * k), height = even(g.film.height * k);
  const video = { codec: "avc" as const, quality: mb.QUALITY_HIGH, keyFrameInterval: 2 }, audio = { codec: "aac" as const, quality: mb.QUALITY_HIGH };
  if (!(await mb.canEncodeVideo("avc", { width, height, quality: video.quality }))) throw new Error("This browser cannot encode H.264. Use a current Chrome, Edge or Safari.");
  if (!(await mb.canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: sr, quality: audio.quality }))) throw new Error("This browser cannot encode AAC sound. Use Chrome or Edge on a Mac or Windows, or Safari.");

  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.imageSmoothingQuality = "high";
  const out = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
  const picture = new mb.CanvasSource(canvas, video), sound = new mb.AudioBufferSource(audio);
  out.addVideoTrack(picture, { frameRate: fps });
  out.addAudioTrack(sound);

  const inputs = new Map<Blob, InputT>(), stills = new Map<string, ImageBitmap>();
  const read = (blob: Blob) => { let i = inputs.get(blob); if (!i) inputs.set(blob, (i = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS }))); return i; };
  const contain = (img: ImageBitmap) => { const s = Math.min(width / img.width, height / img.height), w = img.width * s, h = img.height * s; ctx.drawImage(img, (width - w) / 2, (height - h) / 2, w, h); };
  const black = () => { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, width, height); };

  /** Draws one take at the times it is asked for, in order. */
  const reader = async (asset: string, times: number[]) => {
    const c = clip(asset), name = g.assets.get(asset)?.uri ?? asset;
    if (!c) throw new Error(`${name} is missing.`);
    if (g.assets.get(asset)?.kind === "image") {
      if (!stills.has(asset)) stills.set(asset, await createImageBitmap(c.blob));
      return { draw: async () => { black(); contain(stills.get(asset)!); }, close: async () => {} };
    }
    const track = await read(c.blob).getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error(`This browser cannot decode the picture of ${name}.`);
    const first = await track.getFirstTimestamp();
    // A quarter frame of slack, so a rounded time never picks the frame before.
    const frames = new mb.VideoSampleSink(track as InputVideoTrack).samplesAtTimestamps(times.map((t) => Math.max(first, t + 0.25 / fps)));
    let last: VideoSample | null = null;
    return {
      draw: async () => {
        const { value } = await frames.next();
        if (value) { last?.close(); last = value; }
        black();
        last?.drawWithFit(ctx, { fit: "contain" });
      },
      close: async () => { last?.close(); await frames.return(undefined); },
    };
  };
  type Reader = Awaited<ReturnType<typeof reader>>;

  // Overlays by frame. A live graphic plays from its cached render, which keeps its transparency.
  let skipped = 0;
  const layers: { from: number; to: number; open: () => Promise<Reader>; reader?: Reader }[] = [];
  const span = (o: PlanOverlay) => ({ from: Math.round(o.start * fps), to: Math.round(Math.min(o.end, plan.duration) * fps) });
  for (const o of plan.overlays) {
    const node = o.leaves[0], { from, to } = span(o);
    if (!node || to <= from) continue;
    const times = Array.from({ length: to - from }, (_, i) => (node.in ? sec(node.in) : 0) + (i / fps) * sec(node.rate));
    if (node.kind === "media" && node.asset) { const asset = node.asset; layers.push({ from, to, open: () => reader(asset, times) }); continue; }
    const uri = g.locks.find((l) => l.node === node.id)?.uri, blob = uri ? await cached(uri) : null, track = blob && (await read(blob).getPrimaryVideoTrack());
    if (!track || !(await track.canDecode())) { skipped++; continue; }
    layers.push({ from, to, open: async () => {
      const frames = (new mb.CanvasSink(track, { alpha: true, width, height, fit: "fill", poolSize: 3 }) as CanvasSinkT).canvasesAtTimestamps(times.map((t) => t + 0.25 / fps));
      return { draw: async () => { const { value } = await frames.next(); if (value) ctx.drawImage(value.canvas, 0, 0); }, close: async () => { await frames.return(undefined); } };
    } });
  }

  const count = (s: Segment) => Math.round((s.end - s.start) * fps), total = plan.segments.reduce((n, s) => n + count(s), 0), length = total / fps;
  if (!total) throw new Error("This cut is empty.");
  let heard = 0;
  /** Mix the next stretch of sound with the same joins and fades as the player. */
  const mix = async () => {
    const from = heard, to = Math.min(length, from + WINDOW), off = new OfflineAudioContext(2, Math.round(to * sr) - Math.round(from * sr), sr);
    for (const s of plan.segments) {
      if (!s.sound || s.end <= from || s.start >= to) continue;
      const a = Math.max(s.start, from), z = Math.min(s.end, to), src = s.sound.in + (a - s.start) * s.sound.rate, edge = off.createGain(), c = clip(s.sound.asset);
      edge.connect(off.destination);
      if (s.start >= from) { edge.gain.setValueAtTime(0, a - from); edge.gain.linearRampToValueAtTime(1, a - from + 0.006); }
      if (s.end <= to) { edge.gain.setValueAtTime(1, Math.max(a, z - 0.006) - from); edge.gain.linearRampToValueAtTime(0, z - from); }
      const play = (buffer: AudioBuffer, at: number, skip: number, len: number) => { const n = off.createBufferSource(); n.buffer = buffer; n.playbackRate.value = s.sound!.rate; n.connect(edge); n.start(Math.max(0, at), skip, len); };
      if (c?.sound) play(c.sound, a - from, src, (z - a) * s.sound.rate);
      else if (c) {
        // A take too long to hold in memory as sound: decode only this stretch.
        const track = await read(c.blob).getPrimaryAudioTrack(), end = src + (z - a) * s.sound.rate;
        if (!track) continue;
        if (!(await track.canDecode())) throw new Error(`This browser cannot decode the sound of ${g.assets.get(s.sound.asset)?.uri ?? s.sound.asset}.`);
        for await (const b of new mb.AudioBufferSink(track).buffers(src, end)) {
          const skip = Math.max(0, src - b.timestamp), len = Math.min(b.duration, end - b.timestamp) - skip;
          if (len > 0) play(b.buffer, a - from + Math.max(0, b.timestamp - src) / s.sound.rate, skip, len);
        }
      }
    }
    await sound.add(await off.startRendering());
    heard = to;
  };

  let now: Reader | null = null;
  try {
    await out.start();
    let n = 0;
    for (const s of plan.segments) {
      const frames = count(s);
      if (!frames) continue;
      now = s.picture ? await reader(s.picture.asset, Array.from({ length: frames }, (_, i) => s.picture!.in + (i / fps) * s.picture!.rate)) : null;
      for (let i = 0; i < frames; i++, n++) {
        if (signal.aborted) throw new Error("Stopped");
        if (n / fps >= heard - 1e-6 && heard < length) await mix();
        if (now) await now.draw(); else black();
        for (const l of layers) {
          if (n < l.from || n >= l.to) continue;
          l.reader ??= await l.open();
          await l.reader.draw();
          if (n === l.to - 1) { await l.reader.close(); l.reader = undefined; }
        }
        await picture.add(n / fps, 1 / fps);
        if (n % 6 === 0) onProgress(n / total);
      }
      await now?.close();
      now = null;
    }
    while (heard < length - 1e-6) await mix();
    await out.finalize();
    onProgress(1);
    return { blob: new Blob([out.target.buffer!], { type: "video/mp4" }), frames: total, skipped };
  } catch (e) {
    await out.cancel().catch(() => {});
    throw e;
  } finally {
    await now?.close().catch(() => {});
    for (const l of layers) await l.reader?.close().catch(() => {});
    for (const i of inputs.values()) i.dispose();
    for (const b of stills.values()) b.close();
  }
}
