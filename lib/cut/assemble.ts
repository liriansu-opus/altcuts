/** Building new options out of lines that were already filmed. */
import { KEY, cutsOf, optionLabel, optionNode, slotsOf } from "./meta.ts";
import { cmp, sec, sub, toFrame, type R } from "./rational.ts";
import { resolve, sourceLines } from "./resolve.ts";
import type { CutOrigin, Graph, NamedCut, Switches } from "./types.ts";
import type { CutDoc } from "./doc.ts";

export interface LineRef { sound: string; line: string; picture?: string }
export interface Slice { sound: string; picture: string; in: R; out: R }
export interface Setup { picture: string; label: string }
export interface SourceLine extends LineRef { text: string; duration: number; setups: Setup[]; slot: string }

export type Change =
  | { switch: string; use: string }
  | { switch: string; build: { label: string; note?: string; lines: LineRef[] } };
export interface Proposal {
  id: string;
  title: string;
  bet: string;
  base: string;
  changes: Change[];
  origin: Extract<CutOrigin, "ai" | "local-composer">;
}

const HEAD_PAD = 4 / 24, TAIL_PAD = 7 / 24;

/** Every filmed line, with the camera set-ups that cover it. Read from options already in the film. */
export function inventory(g: Graph): SourceLine[] {
  const setups = new Map<string, Setup[]>();
  const covers: { sound: string; slot: string; rank: number; from: number; to: number }[] = [];
  const visit = (id: string, slot: string, label: string, rank: number) => {
    const node = g.nodes.get(id), kids = g.children.get(id) ?? [], media = kids.filter((n) => n.kind === "media");
    const pair = node?.kind === "media" ? [node, node] : node?.kind === "stack" && media.length ? [media.find((n) => g.assets.get(n.asset!)?.kind === "audio") ?? media[0], media.at(-1)!] : null;
    if (!pair) { for (const kid of kids) visit(kid.id, slot, label, rank); return; }
    const [sound, picture] = pair, list = setups.get(sound.asset!) ?? [];
    if (!list.some((s) => s.picture === picture.asset)) list.push({ picture: picture.asset!, label: String(g.assets.get(picture.asset!)?.meta[KEY.label] ?? label) });
    setups.set(sound.asset!, list);
    covers.push({ sound: sound.asset!, slot, rank, from: sound.in ? sec(sound.in) : 0, to: sound.out ? sec(sound.out) : Infinity });
  };
  for (const s of slotsOf(g)) (g.children.get(s.switch) ?? []).forEach((o, i) => visit(o.id, s.switch, String(o.meta[KEY.label] ?? o.optionKey), i));
  covers.sort((a, b) => a.rank - b.rank); // a line belongs to the slot whose earliest option speaks it
  return [...setups].flatMap(([sound, list]) => sourceLines(g, sound).map((l) => {
    const mid = (l.start + l.end) / 2, home = covers.find((c) => c.sound === sound && mid >= c.from && mid <= c.to) ?? covers.find((c) => c.sound === sound)!;
    return { sound, line: l.id, text: l.text, duration: l.end - l.start, setups: list, slot: home.slot };
  }));
}

/** Turn line references into frame-aligned source ranges. Neighbouring lines keep their natural pause. */
export function toSlices(g: Graph, refs: LineRef[]): Slice[] {
  const inv = inventory(g), fps = g.film.fps, out: (Slice & { last: number })[] = [];
  for (const ref of refs) {
    const lines = sourceLines(g, ref.sound), i = lines.findIndex((l) => l.id === ref.line), src = inv.find((x) => x.sound === ref.sound && x.line === ref.line);
    if (i < 0 || !src) throw new Error(`Unknown line ${ref.sound}/${ref.line}`);
    const picture = src.setups.find((s) => s.picture === ref.picture)?.picture ?? src.setups[0].picture;
    const l = lines[i], before = lines[i - 1]?.end ?? 0, end = g.assets.get(ref.sound)?.duration, after = lines[i + 1]?.start ?? (end ? sec(end) : l.end + 1);
    const from = toFrame(Math.max(l.start - HEAD_PAD, (before + l.start) / 2, 0), fps), to = toFrame(Math.min(l.end + TAIL_PAD, (l.end + after) / 2 + 0.02), fps);
    const prev = out.at(-1);
    if (prev && prev.sound === ref.sound && prev.picture === picture && prev.last === i - 1) { prev.out = to; prev.last = i; }
    else out.push({ sound: ref.sound, picture, in: from, out: to, last: i });
  }
  return out.filter((s) => cmp(s.out, s.in) > 0).map(({ last: _, ...s }) => s);
}
export const slicesDuration = (s: Slice[]) => s.reduce((t, x) => t + sec(sub(x.out, x.in)), 0);

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "option";
const freeKey = (g: Graph, sw: string, label: string) => {
  const base = slug(label);
  let key = base;
  for (let i = 2; optionNode(g, sw, key); i++) key = `${base}-${i}`;
  return key;
};

export interface Preview { duration: number; parts: { slot: string; text: string; isNew: boolean }[] }

/** What a proposal would produce, measured from real footage before anything is written. */
export function previewProposal(g: Graph, p: Proposal): Preview {
  const base = cutsOf(g).find((c) => c.id === p.base) ?? cutsOf(g)[0];
  const use: Switches = { ...base.switches };
  for (const c of p.changes) if ("use" in c) use[c.switch] = c.use;
  const plan = resolve(g, use);
  let duration = plan.duration;
  for (const c of p.changes) if ("build" in c) {
    const now = plan.switches.find((s) => s.id === c.switch);
    duration += slicesDuration(toSlices(g, c.build.lines)) - (now ? now.end - now.start : 0);
  }
  return {
    duration,
    parts: p.changes.map((c) => ({
      slot: slotsOf(g).find((s) => s.switch === c.switch)?.label ?? c.switch, isNew: "build" in c,
      text: "use" in c ? optionLabel(g, c.switch, c.use) : c.build.label,
    })),
  };
}

/** Write a proposal: new switch options plus a named cut. Nothing that exists is changed. */
export function applyProposal(doc: CutDoc, p: Proposal): NamedCut {
  const g = doc.graph();
  const base = cutsOf(g).find((c) => c.id === p.base) ?? cutsOf(g)[0];
  return doc.edit(`Add cut: ${p.title}`, () => {
    const switches: Switches = { ...base.switches };
    for (const c of p.changes) {
      if ("use" in c) switches[c.switch] = c.use;
      else {
        const key = freeKey(g, c.switch, c.build.label);
        doc.addOption(g, c.switch, { key, label: c.build.label, note: c.build.note, origin: p.origin, slices: toSlices(g, c.build.lines) });
        switches[c.switch] = key;
      }
    }
    return doc.saveCut({ name: p.title, switches, bet: p.bet, origin: p.origin });
  }, { author: p.origin === "ai" ? "ai" : "local-composer" });
}

/** Check a proposal against what was really filmed. Returns null when nothing usable is left. */
export function validateProposal(g: Graph, raw: unknown, origin: Proposal["origin"], base: string): Proposal | null {
  const p = raw as { title?: unknown; bet?: unknown; changes?: unknown };
  if (typeof p?.title !== "string" || typeof p.bet !== "string" || !Array.isArray(p.changes)) return null;
  const inv = inventory(g), seen = new Set<string>(), changes: Change[] = [];
  for (const c of p.changes as Record<string, unknown>[]) {
    const sw = String(c?.switch ?? "");
    if (!slotsOf(g).some((s) => s.switch === sw) || seen.has(sw)) continue;
    if (typeof c.use === "string" && optionNode(g, sw, c.use)) changes.push({ switch: sw, use: c.use });
    else if (c.build && typeof c.build === "object") {
      const b = c.build as { label?: unknown; note?: unknown; lines?: unknown };
      const lines = (Array.isArray(b.lines) ? b.lines : []).flatMap((l: LineRef): LineRef[] => {
        const src = inv.find((x) => x.sound === l?.sound && x.line === l?.line);
        return src ? [{ sound: src.sound, line: src.line, picture: src.setups.some((s) => s.picture === l.picture) ? l.picture : undefined }] : [];
      });
      if (!lines.length || lines.length > 12) continue;
      changes.push({ switch: sw, build: { label: String(b.label ?? p.title).slice(0, 32), note: b.note ? String(b.note).slice(0, 160) : undefined, lines } });
    } else continue;
    seen.add(sw);
  }
  if (!changes.length) return null;
  return { id: Math.random().toString(36).slice(2, 10), title: p.title.slice(0, 40), bet: p.bet.slice(0, 220), base, changes, origin };
}
