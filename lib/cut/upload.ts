/** Starts a real .cut file from one uploaded video: finds the spoken phrases, then builds three honest first cuts. */
import type { SqlJsStatic } from "sql.js";
import { CutDoc } from "./doc.ts";
import { KEY } from "./meta.ts";
import { fromSec, toFrame, type R } from "./rational.ts";
import type { Slice } from "./assemble.ts";
import type { NamedCut, Slot } from "./types.ts";

export interface Phrase { start: number; end: number; loud: number }
const FPS: R = [30, 1];

/** Speech-like stretches between silences. `peaks` holds 50 loudness values per second. */
export function findPhrases(peaks: Float32Array, rate = 50): Phrase[] {
  const sorted = [...peaks].sort((a, b) => a - b), floor = sorted[Math.floor(sorted.length * 0.15)] ?? 0, top = sorted[Math.floor(sorted.length * 0.95)] ?? 1;
  const gate = floor + (top - floor) * 0.14, raw: Phrase[] = [];
  let from = -1, quiet = 0;
  for (let i = 0; i <= peaks.length; i++) {
    const on = i < peaks.length && peaks[i] > gate;
    if (on) { if (from < 0) from = i; quiet = 0; }
    else if (from >= 0 && (++quiet > rate * 0.32 || i === peaks.length)) {
      const to = i - quiet + 1;
      if (to - from > rate * 0.25) raw.push({ start: from / rate, end: to / rate, loud: peaks.slice(from, to).reduce((a, b) => a + b, 0) / (to - from) });
      from = -1; quiet = 0;
    }
  }
  // Join fragments, split nothing: a phrase is at least about a second and a half where possible.
  const out: Phrase[] = [];
  for (const p of raw) {
    const q = out.at(-1);
    if (q && (q.end - q.start < 1.4 || p.end - p.start < 0.6) && p.start - q.end < 0.7) { q.end = p.end; q.loud = Math.max(q.loud, p.loud); }
    else out.push({ ...p });
  }
  return out.length > 60 ? out.filter((_, i) => i % Math.ceil(out.length / 60) === 0 || i === out.length - 1) : out;
}

const evenParts = (duration: number, n: number): Phrase[] =>
  Array.from({ length: n }, (_, i) => ({ start: (duration * i) / n + 0.01, end: (duration * (i + 1)) / n - 0.01, loud: 0 }));

export function newFilmFromVideo(SQL: SqlJsStatic, v: { name: string; duration: number; width: number; height: number; hasSound: boolean; peaks: Float32Array | null; sha256?: string | null; take?: string }) {
  // H.264 only takes even sizes.
  const even = (x: number) => Math.max(2, Math.round(x / 2) * 2), width = even(v.width), height = even(v.height);
  let phrases = v.peaks ? findPhrases(v.peaks) : [];
  const spoken = phrases.length >= 3;
  if (!spoken) phrases = evenParts(v.duration, Math.max(3, Math.min(8, Math.round(v.duration / 4))));
  const n = phrases.length, a = Math.max(1, Math.round(n * 0.25)), b = Math.min(n - 1, Math.max(a + 1, Math.round(n * 0.8)));
  const groups = [phrases.slice(0, a), phrases.slice(a, b), phrases.slice(b)];
  const mid = (i: number) => (i <= 0 ? 0 : i >= n ? v.duration : (phrases[i - 1].end + phrases[i].start) / 2);
  const slice = (from: number, to: number): Slice => ({ sound: "source", picture: "source", in: toFrame(Math.max(0, from), FPS), out: toFrame(Math.min(v.duration, to), FPS) });
  const tight = (list: Phrase[]) => list.map((p) => slice(p.start - 0.07, p.end + 0.09));
  const best = phrases.slice(a).reduce((m, p) => (p.loud * Math.min(2, p.end - p.start) > m.loud * Math.min(2, m.end - m.start) ? p : m), phrases[Math.min(a, n - 1)]);
  const title = v.name.replace(/\.[^.]+$/, "").slice(0, 60) || "Untitled";

  const slots: (Slot & { options: { key: string; label: string; note: string; slices: Slice[] }[] })[] = [
    { switch: "sw_opening", label: "Opening", options: [
      { key: "as-shot", label: "As shot", note: "Untouched.", slices: [slice(0, mid(a))] },
      { key: "tight", label: "Tight", note: "Silences removed.", slices: tight(groups[0]) },
      { key: "strongest", label: "Strongest first", note: "Opens on the loudest phrase from later on.", slices: tight([best]) } ] },
    { switch: "sw_middle", label: "Middle", options: [
      { key: "as-shot", label: "As shot", note: "Untouched.", slices: [slice(mid(a), mid(b))] },
      { key: "tight", label: "Tight", note: "Silences removed.", slices: tight(groups[1]) },
      ...(groups[1].length > 2 ? [{ key: "half", label: "Every other", note: "Keeps every other phrase.", slices: tight(groups[1].filter((_, i) => i % 2 === 0)) }] : []) ] },
    { switch: "sw_close", label: "Close", options: [
      { key: "as-shot", label: "As shot", note: "Untouched.", slices: [slice(mid(b), v.duration)] },
      { key: "early", label: "Early out", note: "Leaves on the first closing phrase.", slices: tight(groups[2].slice(0, 1)) } ] },
  ];
  const cuts: NamedCut[] = [
    { id: "full", name: "As Shot", origin: "upload", bet: "The whole take, so there is something to compare with.", switches: { sw_opening: "as-shot", sw_middle: "as-shot", sw_close: "as-shot" } },
    { id: "tight", name: "Tight", origin: "upload", bet: "Same words, no waiting.", switches: { sw_opening: "tight", sw_middle: "tight", sw_close: "early" } },
    { id: "cold", name: "Cold Open", origin: "upload", bet: "The strongest moment earns the rest.", switches: { sw_opening: "strongest", sw_middle: "tight", sw_close: "early" } },
  ];

  const doc = CutDoc.create(SQL);
  try { doc.edit(`New film from ${v.name}`, () => {
    doc.insert("film", { id: "film", root_node_id: "seq_film", width, height, fps_num: FPS[0], fps_den: FPS[1], meta: JSON.stringify({ title, [KEY.slots]: slots.map(({ switch: s, label }) => ({ switch: s, label })), [KEY.cuts]: cuts, [KEY.active]: "full" }) });
    const d = fromSec(v.duration);
    doc.insert("assets", { id: "source", kind: v.hasSound ? "av" : "video", uri: v.name, sha256: v.sha256 ?? null, width: v.width, height: v.height, fps_num: FPS[0], fps_den: FPS[1], duration_num: d[0], duration_den: d[1], meta: JSON.stringify({ title: v.name, [KEY.label]: "Source", [KEY.take]: v.take }) });
    phrases.forEach((p, i) => {
      const s = fromSec(p.start), e = fromSec(p.end), id = `phrase_${String(i + 1).padStart(3, "0")}`;
      doc.insert("events", { id, asset_id: "source", kind: "caption", label: `${spoken ? "Phrase" : "Part"} ${i + 1}`, in_num: s[0], in_den: s[1], out_num: e[0], out_den: e[1], meta: JSON.stringify({ [KEY.line]: `p${i + 1}`, [KEY.detected]: spoken ? "silence" : "even-split" }) });
    });
    doc.insert("nodes", { id: "seq_film", kind: "sequence", meta: JSON.stringify({ title }) });
    slots.forEach((s, i) => doc.insert("nodes", { id: s.switch, parent_id: "seq_film", ord: i, kind: "switch", active_option: "as-shot", meta: JSON.stringify({ title: s.label, [KEY.label]: s.label }) }));
    for (const s of slots) for (const o of s.options) doc.addOption(doc.graph(), s.switch, { key: o.key, label: o.label, note: o.note, origin: "upload", slices: o.slices.filter((x) => x.out[0] / x.out[1] > x.in[0] / x.in[1]) });
  }, { author: "altcuts" }); } catch (e) { doc.close(); throw e; }
  return { doc, spoken, phrases: n };
}
