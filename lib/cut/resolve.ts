/**
 * Resolves the sequence / stack / switch tree into a flat plan.
 * Follows the cutfile/v1 resolution rules (SPEC.md section 6) from
 * https://github.com/internetvin/cutfile, MIT License, Copyright (c) 2026 internetVin.
 * On top of that it derives the picture and sound source of every segment and
 * the spoken lines, which the player and the transcript use.
 */
import { KEY } from "./meta.ts";
import { ZERO, add, cmp, div, max, mul, r, sec, sub, type R } from "./rational.ts";
import type { CutNode, Graph, Line, Plan, PlanOverlay, PlanSwitch, Segment, Source, Switches, Word } from "./types.ts";

interface Leaf { node: CutNode; in: R; out: R; start: R; end: R }
interface Ctx { start: R; end: R; leaves: Leaf[] }
interface RawSegment { id: string; start: R; duration: R; nodes: CutNode[] }
interface Walk { duration: R; segments: RawSegment[]; nodes: CutNode[]; multi: boolean; leaves: Leaf[] }

const HAS_PICTURE = new Set(["video", "av", "image"]);
const HAS_SOUND = new Set(["audio", "av"]);

export function resolve(g: Graph, overrides: Switches = {}): Plan {
  const warnings: string[] = [];
  const seen = new Map<string, Ctx>();
  const path = new Set<string>();
  const switches: (PlanSwitch & { depth: number })[] = [];
  let depth = 0;

  const empty = (): Walk => ({ duration: ZERO, segments: [], nodes: [], multi: false, leaves: [] });

  const walk = (node: CutNode, start: R): Walk => {
    if (path.has(node.id)) {
      warnings.push(`Cycle at '${node.id}'`);
      return empty();
    }
    path.add(node.id);
    const kids = g.children.get(node.id) ?? [];
    let out: Walk;

    if (node.kind === "sequence") {
      let cursor = start;
      out = { ...empty(), multi: true };
      for (const kid of kids) {
        const w = walk(kid, cursor);
        cursor = add(cursor, w.duration);
        out.segments.push(...w.segments);
        out.nodes.push(...w.nodes);
        out.leaves.push(...w.leaves);
      }
      out.duration = sub(cursor, start);
    } else if (node.kind === "stack") {
      const walks = kids.map((k) => walk(k, start));
      const duration = node.duration ?? walks.reduce<R>((m, w) => max(m, w.duration), ZERO);
      const nodes = walks.flatMap((w) => w.nodes);
      const primary = walks.find((w) => w.multi);
      out = {
        duration, nodes, multi: !!primary, leaves: walks.flatMap((w) => w.leaves),
        segments: primary ? primary.segments : [{ id: node.id, start, duration, nodes }],
      };
    } else if (node.kind === "switch") {
      const byKey = (k: string | null | undefined) => kids.find((c) => c.optionKey === k);
      const wanted = overrides[node.id];
      let pick = byKey(wanted);
      if (wanted !== undefined && !pick) warnings.push(`Switch '${node.id}' has no option '${wanted}'`);
      pick ??= byKey(node.active) ?? kids[0];
      if (!pick) {
        path.delete(node.id);
        return empty();
      }
      const entry = { id: node.id, option: pick.optionKey ?? pick.id, options: kids.map((k) => k.optionKey ?? k.id), start: sec(start), end: 0, depth };
      switches.push(entry);
      depth++;
      out = walk(pick, start);
      depth--;
      entry.end = sec(add(start, out.duration));
    } else {
      const walks = kids.map((k) => walk(k, start));
      const duration = node.duration ?? (node.in && node.out ? max(ZERO, div(sub(node.out, node.in), node.rate)) : node.kind === "op" && walks[0] ? walks[0].duration : ZERO);
      const leaves = walks.flatMap((w) => w.leaves);
      if (node.kind === "media" && node.asset && node.in) {
        leaves.push({ node, in: node.in, out: node.out ?? add(node.in, mul(duration, node.rate)), start, end: add(start, duration) });
      }
      const nodes = [node, ...walks.flatMap((w) => w.nodes)];
      out = { duration, nodes, multi: false, leaves, segments: [{ id: node.id, start, duration, nodes }] };
    }
    seen.set(node.id, { start, end: add(start, out.duration), leaves: out.leaves });
    path.delete(node.id);
    return out;
  };

  const root = g.nodes.get(g.film.rootId);
  const film = root ? walk(root, ZERO) : empty();
  const slots = switches.filter((s) => s.depth === 0);

  const anchor = (ref: string, eventId: string | null, edge: "start" | "end", offset: R, fallback: R | null) => {
    const ctx = seen.get(ref);
    if (!ctx) return null;
    const ev = eventId ? g.events.get(eventId) : null;
    if (ev) {
      const leaf = ctx.leaves.find((l) => l.node.asset === ev.asset && cmp(ev.in, l.in) >= 0 && cmp(ev.out, l.out) <= 0);
      if (leaf) return { at: add(add(leaf.start, div(sub(edge === "end" ? ev.out : ev.in, leaf.in), leaf.node.rate)), offset), by: "event" as const };
    }
    if (eventId && fallback) return { at: add(ctx.start, fallback), by: "fallback" as const };
    return { at: add(edge === "end" ? ctx.end : ctx.start, offset), by: "edge" as const };
  };

  const overlays: PlanOverlay[] = [];
  for (const o of g.overlays) {
    const a = anchor(o.startRef, o.startEvent, o.startEdge, o.startOffset, o.startFallback);
    if (!a) continue;
    if (o.startEvent && a.by !== "event" && o.meta[KEY.hideWhenCut]) continue;
    const z = o.endRef ? anchor(o.endRef, o.endEvent, o.endEdge ?? "end", o.endOffset, null) : null;
    const end = z?.at ?? (o.duration ? add(a.at, o.duration) : null);
    if (!end) continue;
    const start = max(ZERO, a.at);
    const stop = max(start, end);
    const nodes = (g.overlayRoots.get(o.id) ?? []).flatMap((n) => walk(n, start).nodes);
    overlays.push({ id: o.id, layer: o.layer, start: sec(start), end: sec(stop), startR: start, durationR: sub(stop, start), resolvedBy: a.by, event: o.startEvent, leaves: nodes, meta: o.meta });
  }

  const segments: Segment[] = film.segments
    .filter((s) => s.duration[0] > 0)
    .map((s) => {
      const start = sec(s.start);
      const slot = slots.find((w) => start >= w.start - 1e-6 && start < w.end - 1e-6);
      const media = s.nodes.filter((n) => n.kind === "media" && n.asset && n.in);
      const source = (n: CutNode | undefined): Source | null => (n ? { asset: n.asset!, in: sec(n.in!), rate: sec(n.rate) } : null);
      const kind = (n: CutNode) => g.assets.get(n.asset!)?.kind ?? "";
      const sound = media.find((n) => kind(n) === "audio") ?? media.find((n) => HAS_SOUND.has(kind(n)));
      return {
        id: s.id, start, end: sec(add(s.start, s.duration)), startR: s.start, durationR: s.duration,
        slot: slot?.id ?? null, option: slot?.option ?? null,
        picture: source(media.find((n) => HAS_PICTURE.has(kind(n)))), sound: source(sound), leaves: s.nodes,
      };
    });

  return {
    duration: sec(film.duration), durationR: film.duration, fps: g.film.fps, segments, overlays,
    switches: slots.map(({ depth: _, ...s }) => s), lines: linesOf(g, segments), warnings,
  };
}

const indexes = new WeakMap<Graph, Map<string, { text: string; id: string; start: number; end: number; words: { event: string; text: string; in: number; out: number }[] }[]>>();

/** Spoken lines per asset, in source time. */
export function sourceLines(g: Graph, asset: string) {
  let idx = indexes.get(g);
  if (!idx) {
    idx = new Map();
    const all = [...g.events.values()].sort((a, b) => cmp(a.in, b.in));
    for (const e of all) if (e.kind === "caption") {
      const list = idx.get(e.asset) ?? [];
      list.push({ id: String(e.meta[KEY.line] ?? e.id), text: e.label, start: sec(e.in), end: sec(e.out), words: [] });
      idx.set(e.asset, list);
    }
    for (const e of all) if (e.kind === "word") {
      const mid = (sec(e.in) + sec(e.out)) / 2;
      idx.get(e.asset)?.find((l) => mid >= l.start - 1e-3 && mid <= l.end + 1e-3)?.words.push({ event: e.id, text: e.label, in: sec(e.in), out: sec(e.out) });
    }
    indexes.set(g, idx);
  }
  return idx.get(asset) ?? [];
}

function linesOf(g: Graph, segments: Segment[]): Line[] {
  const out: Line[] = [];
  for (const s of segments) {
    if (!s.sound) continue;
    const { asset, in: from, rate } = s.sound;
    const to = from + (s.end - s.start) * rate;
    const at = (t: number) => s.start + (t - from) / rate;
    for (const l of sourceLines(g, asset)) {
      // A word belongs to the range that holds its middle, so a rough timestamp cannot lose it.
      const kept = l.words.filter((w) => { const mid = (w.in + w.out) / 2; return mid >= from && mid <= to; }).map((w) => ({ ...w, in: Math.max(w.in, from), out: Math.min(w.out, to) }));
      const whole = l.start >= from - 0.02 && l.end <= to + 0.02;
      if (!kept.length && !(whole && !l.words.length)) continue;
      const words: Word[] = kept.map((w) => ({ event: w.event, text: w.text, start: at(w.in), end: at(w.out), line: l.id, asset, source: w.in }));
      out.push({ id: l.id, text: words.length ? words.map((w) => w.text).join(" ") : l.text, start: words[0]?.start ?? at(l.start), end: words.at(-1)?.end ?? at(l.end), asset, slot: s.slot, words });
    }
  }
  return out;
}

/** Cut a plan down to one time range and move it to zero. Used to audition a single slot. */
export function slicePlan(plan: Plan, start: number, end: number): Plan {
  const inside = (x: { start: number; end: number }) => x.end > start + 1e-6 && x.start < end - 1e-6;
  const shift = <T extends { start: number; end: number }>(x: T): T => ({ ...x, start: x.start - start, end: x.end - start });
  return {
    ...plan, duration: end - start, durationR: r(Math.round((end - start) * 48000), 48000),
    segments: plan.segments.filter(inside).map(shift), overlays: plan.overlays.filter(inside).map(shift),
    switches: plan.switches.filter(inside).map(shift),
    lines: plan.lines.filter(inside).map((l) => ({ ...shift(l), words: l.words.map(shift) })),
  };
}
