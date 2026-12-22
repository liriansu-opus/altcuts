/** Finding the same moment in another cut, and saying in words what changed. */
import { KEY, optionLabel, optionNode, slotsOf } from "./meta.ts";
import type { Graph, Line, Plan, Segment } from "./types.ts";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
export const quote = (s: string, max = 44) => {
  const t = s.replace(/[.,]+$/, "");
  return t.length <= max ? t : `${t.slice(0, t.lastIndexOf(" ", max)).replace(/[.,]+$/, "")}…`;
};

export interface Landing {
  time: number;
  /** same: identical source moment. take: same line, another take. moved: the line is gone, nearest kept moment. */
  kind: "same" | "take" | "moved";
  line: Line | null;
  lost: Line | null;
}

export const segmentAt = (plan: Plan, t: number): Segment | null =>
  plan.segments.find((s) => t >= s.start - 1e-6 && t < s.end - 1e-6) ?? plan.segments.at(-1) ?? null;

/** The line being spoken at `t`, or the last one that finished. */
export function lineAt(plan: Plan, t: number): Line | null {
  let hit: Line | null = null;
  for (const l of plan.lines) if (l.start <= t + 0.08) hit = l;
  return hit ?? plan.lines[0] ?? null;
}

export function findSame(from: Plan, t: number, to: Plan): Landing {
  const seg = segmentAt(from, t);
  const line = lineAt(from, t);
  if (seg?.sound) {
    const src = seg.sound.in + (t - seg.start) * seg.sound.rate;
    for (const s of to.segments) {
      if (s.sound?.asset !== seg.sound.asset) continue;
      const u = s.start + (src - s.sound.in) / s.sound.rate;
      if (u >= s.start - 1e-6 && u < s.end - 0.02) return { time: u, kind: "same", line, lost: null };
    }
  }
  if (!line) return { time: Math.min(t, Math.max(0, to.duration - 0.1)), kind: "moved", line: null, lost: null };

  const twin = to.lines.find((l) => l.id === line.id);
  if (twin) {
    const i = Math.max(0, line.words.findLastIndex((w) => w.start <= t + 0.02));
    const word = line.words[i];
    const nth = line.words.slice(0, i).filter((w) => norm(w.text) === norm(word?.text ?? "")).length;
    const match = word && twin.words.filter((w) => norm(w.text) === norm(word.text))[nth];
    if (match) {
      const k = Math.min(1, Math.max(0, (t - word.start) / Math.max(0.01, word.end - word.start)));
      return { time: match.start + k * (match.end - match.start) * 0.98, kind: "take", line: twin, lost: null };
    }
    return { time: twin.start, kind: "take", line: twin, lost: null };
  }

  // The line was cut. Stay in the same slot if the other cut says something there, else take the next kept line.
  // Never send the viewer back to a line they already heard.
  const at = from.lines.indexOf(line);
  const heard = new Set(from.lines.slice(0, at).map((l) => l.id));
  const here = to.lines.find((l) => l.slot !== null && l.slot === line.slot && !heard.has(l.id));
  const after = from.lines.slice(at + 1);
  const next = here ?? after.map((l) => to.lines.find((x) => x.id === l.id)).find(Boolean) ?? to.lines.at(-1) ?? null;
  const s = next && segmentAt(to, next.start + 1e-3);
  return { time: next ? Math.max(s?.start ?? 0, next.start - 0.08) : 0, kind: "moved", line: next, lost: line };
}

export interface CutDiff {
  delta: number;
  dropped: Line[];
  added: Line[];
  pictures: { slot: string; from: string; to: string }[];
  overlaysLost: string[];
  overlaysGained: string[];
}

const label = (meta: Record<string, unknown>, fallback: string) => String(meta[KEY.label] ?? fallback);

export function diffPlans(g: Graph, a: Plan, b: Plan): CutDiff {
  const has = (p: Plan, l: Line) => p.lines.some((x) => x.id === l.id);
  const pictures = slotsOf(g).flatMap((s) => {
    const x = a.switches.find((w) => w.id === s.switch)?.option;
    const y = b.switches.find((w) => w.id === s.switch)?.option;
    return x && y && x !== y ? [{ slot: s.label, from: optionLabel(g, s.switch, x), to: optionLabel(g, s.switch, y) }] : [];
  });
  const name = (p: Plan) => p.overlays.map((o) => label(o.meta, o.id));
  const [na, nb] = [name(a), name(b)];
  return {
    delta: b.duration - a.duration,
    dropped: a.lines.filter((l) => !has(b, l)), added: b.lines.filter((l) => !has(a, l)), pictures,
    overlaysLost: na.filter((n) => !nb.includes(n)), overlaysGained: nb.filter((n) => !na.includes(n)),
  };
}

export const clock = (t: number) => {
  const s = Math.max(0, t);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${(Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, "0")}`;
};
export const signed = (d: number) => (Math.abs(d) < 0.05 ? "same length" : `${d > 0 ? "+" : "\u2212"}${Math.abs(d).toFixed(1)}s`);

/** Source range an option plays, used by the map to draw its waveform and by exports. */
export function optionDuration(g: Graph, sw: string, key: string, measure: (switches: Record<string, string>) => Plan) {
  const node = optionNode(g, sw, key);
  if (!node) return 0;
  const s = measure({ [sw]: key }).switches.find((x) => x.id === sw);
  return s ? s.end - s.start : 0;
}
