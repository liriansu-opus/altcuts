/** Builds the ffmpeg arguments that render a plan, frame for frame. Runs on the server and in the sample builder. */
import { sec } from "./rational.ts";
import type { Graph, Plan } from "./types.ts";

export interface Mp4Job { args: string[]; frames: number; unsupported: string[] }

/** `locate` maps an asset id or cached file name to a readable path, or null when it is missing. */
export function mp4Args(g: Graph, plan: Plan, locate: (ref: { asset?: string; uri?: string }) => string | null, output: string, crf = 20): Mp4Job {
  const { width: w, height: h } = g.film, fps = sec(g.film.fps), sr = g.film.sampleRate;
  const inputs: string[] = [], filters: string[] = [], unsupported: string[] = [], pairs: string[] = [];
  let n = 0, frames = 0;
  const f = (x: number) => x.toFixed(6);
  const input = (path: string, from: number, dur: number, pre: string[] = []) => { inputs.push(...pre, "-ss", f(from), "-t", f(dur), "-i", path); return n++; };
  const need = (asset: string) => {
    const p = locate({ asset });
    if (!p) throw new Error(`Missing media for '${g.assets.get(asset)?.uri ?? asset}'`);
    return p;
  };
  const still = (asset: string) => (g.assets.get(asset)?.kind === "image" ? ["-loop", "1"] : []);

  plan.segments.forEach((s, i) => {
    const count = Math.round((s.end - s.start) * fps), dur = count / fps;
    if (!count) return;
    frames += count;
    if (s.picture) {
      const k = input(need(s.picture.asset), s.picture.in, dur * s.picture.rate + 0.25, still(s.picture.asset));
      filters.push(`[${k}:v:0]setpts=(PTS-STARTPTS)/${s.picture.rate},fps=${fps},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop=${count},trim=end_frame=${count},setpts=PTS-STARTPTS,format=yuv420p[v${i}]`);
    } else filters.push(`color=c=black:s=${w}x${h}:r=${fps},trim=end_frame=${count},setpts=PTS-STARTPTS,format=yuv420p[v${i}]`);
    if (s.sound) {
      const k = input(need(s.sound.asset), s.sound.in, dur * s.sound.rate);
      const tempo = s.sound.rate === 1 ? "" : `atempo=${s.sound.rate},`;
      filters.push(`[${k}:a:0]${tempo}aresample=${sr},aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad,atrim=end_sample=${Math.round(dur * sr)},afade=t=in:d=0.006,afade=t=out:st=${f(dur - 0.006)}:d=0.006[a${i}]`);
    } else filters.push(`anullsrc=r=${sr}:cl=stereo,atrim=end_sample=${Math.round(dur * sr)}[a${i}]`);
    pairs.push(`[v${i}][a${i}]`);
  });
  if (!pairs.length) throw new Error("This cut is empty");
  filters.push(`${pairs.join("")}concat=n=${pairs.length}:v=1:a=1[base][aout]`);

  let top = "base";
  plan.overlays.forEach((o, i) => {
    const node = o.leaves[0], dur = Math.min(o.end, plan.duration) - o.start;
    if (!node || dur <= 0) return;
    let k: number;
    if (node.kind === "media" && node.asset) k = input(need(node.asset), node.in ? sec(node.in) : 0, dur * sec(node.rate), still(node.asset));
    else {
      const uri = g.locks.find((l) => l.node === node.id)?.uri, path = uri ? locate({ uri }) : null;
      if (!path) { unsupported.push(`${node.kind} overlay '${o.id}' at ${o.start.toFixed(2)}s has no cached render`); return; }
      k = input(path, 0, dur, path.endsWith(".webm") ? ["-c:v", "libvpx-vp9"] : []);
    }
    // Half a frame of slack keeps the overlay on exactly the frames the player shows.
    filters.push(`[${k}:v:0]setpts=PTS-STARTPTS+${f(Math.round(o.start * fps) / fps)}/TB,fps=${fps},scale=${w}:${h}[o${i}]`, `[${top}][o${i}]overlay=eof_action=pass:enable='between(t,${f(o.start - 0.5 / fps)},${f(o.end - 0.5 / fps)})'[m${i}]`);
    top = `m${i}`;
  });
  return {
    frames, unsupported,
    args: ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-filter_complex", filters.join(";"), "-map", `[${top}]`, "-map", "[aout]", "-r", String(fps), "-frames:v", String(frames),
      "-c:v", "libx264", "-preset", "medium", "-crf", String(crf), "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", output],
  };
}
