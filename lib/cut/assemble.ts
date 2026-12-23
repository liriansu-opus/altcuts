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
        doc.addOption(g, c.switch, { key, label: c.build.label, note: c.build.note, origin: p.origin, slices: toSlices(g, c.build.lines), recipe: c.build.lines });
        switches[c.switch] = key;
      }
    }
    return doc.saveCut({ name: p.title, switches, bet: p.bet, origin: p.origin });
  }, { author: p.origin === "ai" ? "ai" : "local-composer" });
}

/** What is usable in a proposal, and everything that is wrong with it, in words a writer can act on. */
export interface Diagnosis { proposal: Proposal | null; problems: string[] }

const some = (all: string[], n = 12) => (all.length > n ? `${all.slice(0, n).join(", ")} and ${all.length - n} more` : all.join(", ") || "none");

/**
 * Check a proposal against what was really filmed. `proposal` holds the parts that can be built, or null when there
 * are none. `problems` names every part that cannot, with the ids that would have worked.
 */
export function diagnoseProposal(g: Graph, raw: unknown, origin: Proposal["origin"], base: string): Diagnosis {
  const p = raw as { title?: unknown; bet?: unknown; changes?: unknown }, problems: string[] = [];
  if (typeof p?.title !== "string") problems.push("title: a short name is needed.");
  if (typeof p?.bet !== "string") problems.push("bet: one sentence is needed that says what this cut gambles on.");
  if (!Array.isArray(p?.changes)) problems.push("changes: a list is needed.");
  if (typeof p?.title !== "string" || typeof p.bet !== "string" || !Array.isArray(p.changes)) return { proposal: null, problems };
  if (!cutsOf(g).some((c) => c.id === base)) problems.push(`base: there is no cut "${base}". Cuts: ${some(cutsOf(g).map((c) => c.id))}.`);
  if (!p.changes.length) problems.push("changes: at least one change is needed.");
  const inv = inventory(g), slots = slotsOf(g), seen = new Set<string>(), changes: Change[] = [], end = 1 / sec(g.film.fps);
  for (const [i, c] of (p.changes as Record<string, unknown>[]).entries()) {
    const at = `changes[${i}]`, sw = String(c?.switch ?? "");
    if (!slots.some((s) => s.switch === sw)) { problems.push(`${at}.switch: there is no switch "${sw}". Switches: ${some(slots.map((s) => s.switch))}.`); continue; }
    if (seen.has(sw)) { problems.push(`${at}.switch: "${sw}" is changed twice. Use one change per switch.`); continue; }
    const wants = typeof c.use === "string", builds = !!c.build && typeof c.build === "object";
    if (wants && builds) problems.push(`${at}: give either "use" or "build", not both.`);
    if (wants && optionNode(g, sw, c.use as string)) changes.push({ switch: sw, use: c.use as string });
    else if (builds) {
      const b = c.build as { label?: unknown; note?: unknown; lines?: unknown }, asked = Array.isArray(b.lines) ? (b.lines as LineRef[]) : [];
      const lines = asked.flatMap((l, k): LineRef[] => {
        const src = inv.find((x) => x.sound === l?.sound && x.line === l?.line), where = `${at}.build.lines[${k}]`;
        if (!src) {
          const sounds = [...new Set(inv.map((x) => x.sound))], own = inv.filter((x) => x.sound === l?.sound).map((x) => x.line);
          problems.push(own.length ? `${where}.line: no line "${l.line}" was filmed in "${l.sound}". Its lines: ${some(own)}.` : `${where}.sound: there is no sound "${l?.sound ?? ""}". Sounds: ${some(sounds)}.`);
          return [];
        }
        const covered = src.setups.some((s) => s.picture === l.picture);
        if (l.picture != null && !covered) problems.push(`${where}.picture: "${l.picture}" does not cover ${src.sound}/${src.line}. Pictures: ${some(src.setups.map((s) => s.picture))}.`);
        return [{ sound: src.sound, line: src.line, picture: covered ? l.picture : undefined }];
      });
      if (!asked.length) problems.push(`${at}.build.lines: at least one filmed line is needed.`);
      if (lines.length > 12) problems.push(`${at}.build.lines: ${lines.length} lines is too many. Twelve is the most one option can hold.`);
      if (!lines.length || lines.length > 12) continue;
      const slices = toSlices(g, lines);
      if (!slices.length) problems.push(`${at}.build.lines: these lines have no length.`);
      for (const s of slices) for (const id of new Set([s.sound, s.picture])) {
        const long = g.assets.get(id)?.duration;
        if (s.in[0] < 0 || (long && sec(s.out) > sec(long) + end)) problems.push(`${at}.build: ${sec(s.in).toFixed(2)}s to ${sec(s.out).toFixed(2)}s is outside "${id}"${long ? `, which is ${sec(long).toFixed(2)}s long` : ""}.`);
      }
      changes.push({ switch: sw, build: { label: String(b.label ?? p.title).slice(0, 32), note: b.note ? String(b.note).slice(0, 160) : undefined, lines } });
    } else {
      problems.push(wants ? `${at}.use: "${sw}" has no option "${c.use}". Options: ${some((g.children.get(sw) ?? []).map((o) => o.optionKey ?? o.id))}.` : `${at}: give "use" with an option key, or "build" with filmed lines.`);
      continue;
    }
    seen.add(sw);
  }
  if (!changes.length) return { proposal: null, problems };
  return { proposal: { id: Math.random().toString(36).slice(2, 10), title: p.title.slice(0, 40), bet: p.bet.slice(0, 220), base, changes, origin }, problems };
}
/** The forgiving check: keep what can be built and drop the rest. Returns null when nothing usable is left. */
export const validateProposal = (g: Graph, raw: unknown, origin: Proposal["origin"], base: string): Proposal | null => diagnoseProposal(g, raw, origin, base).proposal;
