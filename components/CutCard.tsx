"use client";
import { diffPlans, quote, signed } from "@/lib/cut/align.ts";
import { KEY } from "@/lib/cut/meta.ts";
import type { Graph, Plan } from "@/lib/cut/types.ts";

/** What changes between two cuts, in the words of an editor. */
export function DiffLines({ g, from, to, slot }: { g: Graph; from: Plan; to: Plan; slot?: boolean }) {
  const d = diffPlans(g, from, to), rows: [string, string][] = [];
  const list = (a: string[]) => a.map((x) => `\u201c${quote(x, 40)}\u201d`).join(", ");
  if (d.dropped.length) rows.push(["Drops", d.dropped.length > 2 ? `${list(d.dropped.slice(0, 2).map((l) => l.text))} and ${d.dropped.length - 2} more` : list(d.dropped.map((l) => l.text))]);
  if (d.added.length) rows.push(["Adds", d.added.length > 2 ? `${list(d.added.slice(0, 2).map((l) => l.text))} and ${d.added.length - 2} more` : list(d.added.map((l) => l.text))]);
  if (!slot && d.pictures.length) rows.push(["Swaps", d.pictures.map((p) => `${p.slot} to ${p.to}`).join(", ")]);
  if (d.overlaysLost.length) {
    const said = new Set(to.lines.flatMap((l) => l.words.map((w) => w.event)));
    rows.push(["Loses", d.overlaysLost.map((n) => `${n}, ${from.overlays.some((o) => String(o.meta[KEY.label] ?? o.id) === n && o.event && said.has(o.event)) ? "this camera plays without it" : "cut with its line"}`).join("; ")]);
  }
  if (d.overlaysGained.length) rows.push(["Gains", d.overlaysGained.join(", ")]);
  if (slot && !d.dropped.length && !d.added.length) rows.unshift(["Words", "The same. Only the picture changes."]);
  return <dl className="diff">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
export const Delta = ({ from, to }: { from: Plan; to: Plan }) => <span className="num">{signed(to.duration - from.duration)}</span>;
