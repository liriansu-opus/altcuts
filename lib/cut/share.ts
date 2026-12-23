/**
 * A cut as a link. The link holds only what the cut changes about the bundled film, so it needs no server and does not
 * expire. Options that were built along the way travel with it as the lines they were made of.
 *
 * It also holds two marks: which bundled film it was made from, and what exactly was playing. A later release may ship
 * another film. The page then says so, and never plays something else under the same name.
 */
import { applyProposal, diagnoseProposal, type Change, type LineRef } from "./assemble.ts";
import type { CutDoc } from "./doc.ts";
import { KEY, cutsOf, optionNode } from "./meta.ts";
import { fromBase64Url, gunzip, gzip, toBase64Url } from "./pack.ts";
import { resolve } from "./resolve.ts";
import { sha256 } from "./sha256.ts";
import type { Graph, NamedCut, Plan, Switches } from "./types.ts";

type PackedLine = [sound: string, line: string, picture?: string];
type PackedChange = [sw: string, use: string] | [sw: string, label: string, note: string, lines: PackedLine[]];
/** No changes at all means the cut that ships with the film, by its own id. */
type Packed = [version: 2, film: string, plays: string, title: string, bet: string, base: string, changes: PackedChange[]];

/** The most a link may hold, before and after unpacking. A real one is a few hundred bytes. */
export const LINK_MAX = 8_000, LINK_UNPACKED_MAX = 32_000;

const mark = (v: unknown) => sha256(new TextEncoder().encode(JSON.stringify(v))).slice(0, 16);
/** The bundled film, as far as a cut can tell: its takes, its words and its tree. */
export const filmMark = (g: Graph) => mark([
  [...g.assets.values()].map((a) => [a.id, a.sha256, a.duration]), [...g.events.values()].map((e) => [e.id, e.asset, e.label, e.in, e.out]),
  [...g.nodes.values()].map((n) => [n.id, n.parent, n.overlay, n.kind, n.optionKey, n.asset, n.in, n.out, n.duration, n.rate]), cutsOf(g).map((c) => [c.id, c.switches]),
]);
/** What is seen and heard, in order: every take by the hash of its file, from where, and for how long. */
export const playMark = (g: Graph, plan: Plan) => {
  const take = (id: string) => [id, g.assets.get(id)?.sha256 ?? null], at = (s: { asset: string; in: number; rate: number } | null) => s && [...take(s.asset), s.in, s.rate];
  return mark([
    plan.durationR, plan.segments.map((s) => [s.startR, s.durationR, at(s.sound), at(s.picture)]), plan.lines.map((l) => l.text),
    plan.overlays.map((o) => [o.startR, o.durationR, o.layer, o.leaves.map((n) => [n.kind, n.asset && take(n.asset), n.in, n.params])]).map((o) => JSON.stringify(o)).sort(),
  ]);
};

const apart = (a: Switches, b: Switches) => Object.keys(b).filter((k) => a[k] !== b[k]).length;

/** Describe `cut` as changes to the bundled film. Null when it uses an option nobody wrote a recipe for. */
export function changesFrom(sample: Graph, g: Graph, cut: NamedCut): { base: string; changes: Change[] } | null {
  const base = [...cutsOf(sample)].sort((a, b) => apart(a.switches, cut.switches) - apart(b.switches, cut.switches))[0], changes: Change[] = [];
  for (const [sw, key] of Object.entries(cut.switches)) {
    if (base.switches[sw] === key) continue;
    if (optionNode(sample, sw, key)) { changes.push({ switch: sw, use: key }); continue; }
    const node = optionNode(g, sw, key), lines = node?.meta[KEY.recipe] as LineRef[] | undefined;
    if (!node || !lines?.length) return null;
    changes.push({ switch: sw, build: { label: String(node.meta[KEY.label] ?? key), note: node.meta[KEY.note] as string | undefined, lines } });
  }
  return { base: base.id, changes };
}

export async function packCut(sample: Graph, g: Graph, cut: NamedCut): Promise<string | null> {
  const from = changesFrom(sample, g, cut);
  if (!from) return null;
  const changes = from.changes.map((c): PackedChange => ("use" in c ? [c.switch, c.use] : [c.switch, c.build.label, c.build.note ?? "", c.build.lines.map((l): PackedLine => (l.picture ? [l.sound, l.line, l.picture] : [l.sound, l.line]))]));
  const packed: Packed = [2, filmMark(sample), playMark(g, resolve(g, cut.switches)), cut.name, cut.bet ?? "", from.base, changes];
  const text = toBase64Url(await gzip(new TextEncoder().encode(JSON.stringify(packed))));
  return text.length <= LINK_MAX ? text : null;
}

/**
 * Find or rebuild the cut inside `doc`, a fresh copy of the bundled film, and return it. Throws a plain sentence when
 * the link is damaged, or when it would not play what it played when it was made.
 */
export async function unpackCut(doc: CutDoc, text: string): Promise<NamedCut> {
  let packed: Packed;
  try {
    if (text.length > LINK_MAX || !/^[\w-]+$/.test(text)) throw new Error("size");
    packed = JSON.parse(new TextDecoder().decode(await gunzip(fromBase64Url(text), LINK_UNPACKED_MAX))) as Packed;
    if (!Array.isArray(packed) || packed[0] !== 2 || !Array.isArray(packed[6])) throw new Error("shape");
  } catch { throw new Error("This link is damaged. Part of it may be missing."); }
  const [, film, plays, title, bet, base, list] = packed, g = doc.graph(), moved = filmMark(g) !== film;
  const no = () => new Error(moved ? "This link was made for an earlier version of the bundled film, and that cut cannot be played any more." : "This link describes a cut the bundled film cannot make.");
  let cut: NamedCut | undefined;
  if (!list.length) cut = cutsOf(g).find((c) => c.id === base && c.origin === "original");
  else {
    const changes = list.map((c) => (c?.length === 2 ? { switch: c[0], use: c[1] } : { switch: c?.[0], build: { label: c?.[1], note: c?.[2], lines: (Array.isArray(c?.[3]) ? c[3] : []).map((l) => ({ sound: l?.[0], line: l?.[1], picture: l?.[2] })) } }));
    const { proposal, problems } = diagnoseProposal(g, { title, bet, changes }, "ai", base);
    if (proposal && !problems.length) cut = applyProposal(doc, proposal);
  }
  if (!cut) throw no();
  const after = doc.graph();
  if (playMark(after, resolve(after, cut.switches)) !== plays) throw no();
  return cut;
}
