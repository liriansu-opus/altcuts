/** What a .cut has to be before this server keeps it or a page opens it from a link. */
import type { SqlJsStatic } from "sql.js";
import { CutDoc } from "../cut/doc.ts";
import { cutsOf, optionNode, slotsOf } from "../cut/meta.ts";
import { TooBig, drain, gunzip, zipped } from "../cut/pack.ts";
import { sec, type R } from "../cut/rational.ts";
import { resolve } from "../cut/resolve.ts";
import type { CutNode, Graph, Plan, Switches } from "../cut/types.ts";

export const MAX_BYTES = 8 * 1024 * 1024, MAX_PACKED = 1024 * 1024;

/** Unpack a stored or downloaded film. Size and header are checked before SQLite sees a byte. */
export async function unpackFilm(packed: Uint8Array): Promise<Uint8Array> {
  let bytes = packed;
  if (zipped(packed)) {
    if (packed.length > MAX_PACKED) throw new TooBig("This .cut is larger than 1 MB packed.");
    bytes = await gunzip(packed, MAX_BYTES);
  }
  if (bytes.length > MAX_BYTES) throw new TooBig("This .cut is larger than 8 MB.");
  if (bytes.length < 512 || new TextDecoder().decode(bytes.subarray(0, 16)) !== "SQLite format 3\0") throw new Error("This file is not a SQLite database.");
  return bytes;
}

/** Read a film off the network. Reading stops at the limit, before anything is unpacked. */
export const readFilm = async (res: Response) => unpackFilm(res.body ? await drain(res.body, (head) => (zipped(head) ? MAX_PACKED : MAX_BYTES), "This .cut") : new Uint8Array());

/** References and times that do not add up, in plain sentences. An empty list means the film is sound. */
export function inspectFilm(doc: CutDoc): string[] {
  const out: string[] = [];
  if (String(doc.rows("PRAGMA quick_check(1)")[0]?.quick_check) !== "ok") return ["The database is damaged."];
  if (doc.rows("SELECT name FROM sqlite_master WHERE type IN ('trigger', 'view')").length) out.push("The file holds triggers or views, which a .cut never has.");
  for (const r of doc.rows("PRAGMA foreign_key_check").slice(0, 5)) out.push(`A row of ${r.table} points at a missing row of ${r.parent}.`);
  const g = doc.graph(), frame = 1 / sec(g.film.fps);
  if (!g.nodes.has(g.film.rootId)) out.push("The film has no root node.");
  for (const s of slotsOf(g)) if (g.nodes.get(s.switch)?.kind !== "switch") out.push(`Slot "${s.label}" points at "${s.switch}", which is not a switch.`);
  for (const c of cutsOf(g)) for (const [sw, key] of Object.entries(c.switches)) if (!optionNode(g, sw, key)) out.push(`Cut "${c.name}" uses option "${key}" of "${sw}", which does not exist.`);
  for (const e of g.events.values()) {
    const long = g.assets.get(e.asset)?.duration;
    if (!sound(e.in, e.out) || e.in[0] < 0 || sec(e.out) < sec(e.in)) out.push(`Event "${e.id}" ends before it starts.`);
    else if (long && sec(e.out) > sec(long) + frame) out.push(`Event "${e.id}" ends at ${sec(e.out).toFixed(2)}s, but "${e.asset}" is ${sec(long).toFixed(2)}s long.`);
  }
  out.push(...outOfBounds(g, g.nodes.keys()));
  // What plays is decided by the whole tree, so every option is played once, and then every cut.
  const plans = [...[...g.nodes.values()].filter((n) => n.optionKey !== null).map((n) => resolve(g, wayTo(g, n))), ...cutsOf(g).map((c) => resolve(g, c.switches))];
  for (const p of plans) out.push(...p.warnings, ...overrun(g, p));
  return [...new Set(out)];
}

const sound = (...times: (R | null)[]) => times.every((t) => !t || (Number.isSafeInteger(t[0]) && Number.isSafeInteger(t[1])));
/** The switches that make one option play, however deep it sits. */
function wayTo(g: Graph, n: CutNode): Switches {
  const out: Switches = {};
  for (let at: CutNode | undefined = n, up; at?.parent && (up = g.nodes.get(at.parent)) && !(up.id in out); at = up) if (up.kind === "switch" && at.optionKey !== null) out[up.id] = at.optionKey;
  return out;
}

/**
 * Media ranges that start before their take, end after it, or run backwards. A clip without an out point plays for as
 * long as its duration says, the same as in resolve.ts. One frame of rounding is allowed.
 */
export function outOfBounds(g: Graph, ids: Iterable<string>): string[] {
  const out: string[] = [], frame = 1 / sec(g.film.fps);
  for (const id of ids) {
    const n = g.nodes.get(id);
    if (n?.kind !== "media" || !n.asset) continue;
    if (!n.in) { out.push(`"${id}" has no in point, so nothing of "${n.asset}" would play.`); continue; }
    if (!n.out && !n.duration) { out.push(`"${id}" has neither an out point nor a length.`); continue; }
    if (!sound(n.in, n.out, n.duration, n.rate)) { out.push(`"${id}" has a time that is not a number.`); continue; }
    const from = sec(n.in), end = n.out ? sec(n.out) : Infinity, played = n.duration ? from + sec(n.duration) * sec(n.rate) : end, to = Math.max(played, n.out ? end : played), long = g.assets.get(n.asset)?.duration;
    if (from < 0 || Math.min(end, played) <= from) out.push(`"${id}" runs from ${from.toFixed(2)}s to ${Math.min(end, played).toFixed(2)}s.`);
    else if (long && to > sec(long) + frame) out.push(`"${id}" ends at ${to.toFixed(2)}s, but "${n.asset}" is ${sec(long).toFixed(2)}s long.`);
  }
  return out;
}

/** Whatever would still be playing after its take has ended, in one plan. A stack can outlast the clips inside it. */
export function overrun(g: Graph, plan: Plan): string[] {
  const frame = 1 / sec(g.film.fps), out: string[] = [];
  const check = (id: string, asset: string, from: number, length: number, rate: number) => {
    const long = g.assets.get(asset)?.duration, to = from + length * rate;
    if (long && to > sec(long) + frame) out.push(`"${id}" plays "${asset}" up to ${to.toFixed(2)}s, but it is ${sec(long).toFixed(2)}s long.`);
  };
  for (const s of plan.segments) for (const x of [s.sound, s.picture]) if (x) check(s.id, x.asset, x.in, s.end - s.start, x.rate);
  for (const o of plan.overlays) for (const n of o.leaves) if (n.kind === "media" && n.asset && n.in) check(o.id, n.asset, sec(n.in), o.end - o.start, sec(n.rate));
  return out;
}

/** Whoever calls this closes what it returns. */
export async function openFilm(SQL: SqlJsStatic, packed: Uint8Array) { return CutDoc.open(SQL, await unpackFilm(packed)); }
