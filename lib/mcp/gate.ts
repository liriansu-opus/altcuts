/** What a .cut has to be before this server keeps it or a page opens it from a link. */
import type { SqlJsStatic } from "sql.js";
import { CutDoc } from "../cut/doc.ts";
import { cutsOf, optionNode, slotsOf } from "../cut/meta.ts";
import { TooBig, gunzip, zipped } from "../cut/pack.ts";
import { sec } from "../cut/rational.ts";
import { resolve } from "../cut/resolve.ts";
import type { Graph } from "../cut/types.ts";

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

/** References and times that do not add up, in plain sentences. An empty list means the film is sound. */
export function inspectFilm(doc: CutDoc): string[] {
  const out: string[] = [];
  if (String(doc.rows("PRAGMA quick_check(1)")[0]?.quick_check) !== "ok") return ["The database is damaged."];
  if (doc.rows("SELECT name FROM sqlite_master WHERE type IN ('trigger', 'view')").length) out.push("The file holds triggers or views, which a .cut never has.");
  for (const r of doc.rows("PRAGMA foreign_key_check").slice(0, 5)) out.push(`A row of ${r.table} points at a missing row of ${r.parent}.`);
  const g = doc.graph();
  if (!g.nodes.has(g.film.rootId)) out.push("The film has no root node.");
  for (const s of slotsOf(g)) if (g.nodes.get(s.switch)?.kind !== "switch") out.push(`Slot "${s.label}" points at "${s.switch}", which is not a switch.`);
  for (const c of cutsOf(g)) for (const [sw, key] of Object.entries(c.switches)) if (!optionNode(g, sw, key)) out.push(`Cut "${c.name}" uses option "${key}" of "${sw}", which does not exist.`);
  for (const e of g.events.values()) if (e.in[0] < 0 || sec(e.out) < sec(e.in)) out.push(`Event "${e.id}" ends before it starts.`);
  out.push(...outOfBounds(g, g.nodes.keys()));
  for (const c of cutsOf(g)) out.push(...resolve(g, c.switches).warnings);
  return [...new Set(out)];
}

/** Media ranges that start before their take, end after it, or run backwards. One frame of rounding is allowed. */
export function outOfBounds(g: Graph, ids: Iterable<string>): string[] {
  const out: string[] = [], frame = 1 / sec(g.film.fps);
  for (const id of ids) {
    const n = g.nodes.get(id);
    if (n?.kind !== "media" || !n.asset || !n.in) continue;
    const from = sec(n.in), to = n.out ? sec(n.out) : null, long = g.assets.get(n.asset)?.duration, whole = long ? sec(long) : null;
    if (from < 0 || (to !== null && to <= from)) out.push(`"${id}" runs from ${from.toFixed(2)}s to ${to?.toFixed(2)}s.`);
    else if (whole !== null && Math.max(from, to ?? 0) > whole + frame) out.push(`"${id}" ends at ${Math.max(from, to ?? 0).toFixed(2)}s, but "${n.asset}" is ${whole.toFixed(2)}s long.`);
  }
  return out;
}

export async function openFilm(SQL: SqlJsStatic, packed: Uint8Array) { return CutDoc.open(SQL, await unpackFilm(packed)); }
