"use client";
import type { MediaLibrary } from "./media.ts";

/** One small still per option, taken from the real footage. */
export async function grabThumbs(media: MediaLibrary, want: Map<string, { asset: string; at: number }>) {
  const out = new Map<string, string>(), canvas = document.createElement("canvas"), g = canvas.getContext("2d")!;
  canvas.width = 128; canvas.height = 72;
  const by = Map.groupBy([...want], ([, w]) => w.asset);
  for (const [asset, list] of by) {
    const clip = media.get(asset);
    if (!clip) continue;
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.src = clip.url;
    for (const [id, { at }] of list) {
      const ok = await new Promise<boolean>((done) => { const t = setTimeout(() => done(false), 2500); v.onseeked = () => { clearTimeout(t); done(true); }; v.onerror = () => done(false); v.currentTime = at; });
      if (!ok) continue;
      const k = Math.max(128 / v.videoWidth, 72 / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
      g.drawImage(v, (128 - w) / 2, (72 - h) / 2, w, h);
      out.set(id, canvas.toDataURL("image/jpeg", 0.8));
    }
    v.removeAttribute("src"); v.load();
  }
  return out;
}
