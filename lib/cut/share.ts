/**
 * A cut as a link. The link holds only what the cut changes about the bundled film, so it needs no server and never
 * expires. Options that were built along the way travel with it as the lines they were made of.
 */
import { applyProposal, diagnoseProposal, type Change, type LineRef } from "./assemble.ts";
import type { CutDoc } from "./doc.ts";
import { KEY, cutsOf, optionNode } from "./meta.ts";
import { fromBase64Url, gunzip, gzip, toBase64Url } from "./pack.ts";
import type { Graph, NamedCut, Switches } from "./types.ts";

type PackedLine = [sound: string, line: string, picture?: string];
type PackedChange = [sw: string, use: string] | [sw: string, label: string, note: string, lines: PackedLine[]];
type Packed = [version: 1, title: string, bet: string, base: string, changes: PackedChange[]];

/** The most a link may hold, before and after unpacking. A real one is a few hundred bytes. */
export const LINK_MAX = 8_000, LINK_UNPACKED_MAX = 32_000;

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
  const text = toBase64Url(await gzip(new TextEncoder().encode(JSON.stringify([1, cut.name, cut.bet ?? "", from.base, changes] satisfies Packed))));
  return text.length <= LINK_MAX ? text : null;
}

/** Rebuild the cut inside `doc`, a fresh copy of the bundled film. Throws a plain sentence when the link is damaged. */
export async function unpackCut(doc: CutDoc, text: string): Promise<NamedCut> {
  let packed: Packed;
  try {
    if (text.length > LINK_MAX || !/^[\w-]+$/.test(text)) throw new Error("size");
    packed = JSON.parse(new TextDecoder().decode(await gunzip(fromBase64Url(text), LINK_UNPACKED_MAX))) as Packed;
    if (!Array.isArray(packed) || packed[0] !== 1 || !Array.isArray(packed[4])) throw new Error("shape");
  } catch { throw new Error("This link is damaged. Part of it may be missing."); }
  const [, title, bet, base, list] = packed;
  const changes = list.map((c) => (c?.length === 2 ? { switch: c[0], use: c[1] } : { switch: c?.[0], build: { label: c?.[1], note: c?.[2], lines: (Array.isArray(c?.[3]) ? c[3] : []).map((l) => ({ sound: l?.[0], line: l?.[1], picture: l?.[2] })) } }));
  const { proposal, problems } = diagnoseProposal(doc.graph(), { title, bet, changes }, "ai", base);
  if (!proposal || problems.length) throw new Error("This link describes a cut the bundled film cannot make.");
  return applyProposal(doc, proposal);
}
