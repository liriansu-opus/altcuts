"use client";
/** The file itself: what is in the SQLite database right now, and every change made since it was opened. */
import { memo, useEffect, useMemo, useState } from "react";
import { KEY, verdictOf } from "@/lib/cut/meta.ts";
import type { CutNode } from "@/lib/cut/types.ts";
import { labelOf, room, useRoom } from "@/lib/store.ts";
import { Icon } from "./icons.tsx";

const LAYERS: [string, string, string[]][] = [
  ["Sources", "What was filmed, and code that draws", ["assets", "blobs"]],
  ["Words", "Every line and word, with its time in the take", ["events"]],
  ["Structure", "One tree: in order, on top, or choose one", ["film", "nodes"]],
  ["Overlays", "B-roll and graphics pinned to words", ["overlays", "locks"]],
  ["Memory", "Revisions, comments and verdicts", ["revisions"]],
];
const GLYPH: Record<string, string> = { sequence: "→", stack: "≡", switch: "⑂", media: "▪", code: "‹›" };
/** These signs are in none of the app's own fonts, and finding one that has them takes the browser longer than a frame. Asked once ahead of time, it knows. */
export function findGlyphs() {
  const g = document.createElement("canvas").getContext("2d");
  if (!g) return;
  g.font = `13px ${getComputedStyle(document.documentElement).getPropertyValue("--mono")}`;
  g.measureText(Object.values(GLYPH).join(""));
}

export const Inspector = memo(function Inspector() {
  const s = useRoom("g", "fileName", "version"), [view, setView] = useState<"tree" | "log">("tree"), counts = useMemo(() => new Map(room.file.counts().map((c) => [c.table, c.rows])), [s.g]);
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") room.set({ inspector: false }); }; addEventListener("keydown", esc); return () => removeEventListener("keydown", esc); }, []);
  const ms = room.director!.lastSwitch.ms;
  return (
    <aside className="inspector" aria-label="Inspect .cut" data-testid="inspector">
      <header><div><h2>{s.fileName}</h2><p>A SQLite 3 database in the open cutfile/v1 format</p></div><button className="round ghost" onClick={() => room.set({ inspector: false })} aria-label="Close"><Icon name="close" /></button></header>
      <ol className="layers">{LAYERS.map(([name, what, tables]) => (
        <li key={name}><div><b>{name}</b><p>{what}</p></div><div className="tables">{tables.map((t) => <span key={t}><code>{t}</code><b className="num">{counts.get(t as "film")}</b></span>)}</div></li>
      ))}</ol>
      <div className="seg small" role="tablist"><button role="tab" aria-selected={view === "tree"} onClick={() => setView("tree")}>Film tree</button><button role="tab" aria-selected={view === "log"} onClick={() => setView("log")}>JSON Patch log<span className="num">{room.file.log.length}</span></button></div>
      <div className="inspector-body">{view === "tree" ? <div className="tree"><Branch id={s.g.film.rootId} depth={0} on /></div> : <Log />}</div>
      <footer><button className="btn solid wide" onClick={() => void room.downloadCut()}><Icon name="down" size={14} />Download .cut</button><p>{ms > 0 ? `Last hot switch reached the screen in ${Math.round(ms)} ms. ` : ""}Open the file with <code>sqlite3</code>.</p></footer>
    </aside>
  );
});
const Branch = memo(function Branch({ id, depth, on }: { id: string; depth: number; on: boolean }) {
  const { g, live } = useRoom("g", "live"), n = g.nodes.get(id), kids = g.children.get(id) ?? [], [open, setOpen] = useState(depth < 2);
  if (!n) return null;
  const v = verdictOf(n.meta), name = labelOf(n.meta, String(n.meta.title ?? n.id));
  const row = <><i>{GLYPH[n.kind] ?? "·"}</i><code>{n.kind}</code><span>{n.optionKey || n.kind === "switch" || !depth ? name : what(n)}</span>{v && <em className={`tag ${v.tag}`}>{v.tag}</em>}</>;
  return (
    <div className={on ? "" : "off"}>
      {kids.length ? <button style={{ paddingLeft: 8 + depth * 16 }} onClick={() => setOpen(!open)} aria-expanded={open}>{row}<small className="num">{kids.length}</small></button> : <p style={{ paddingLeft: 8 + depth * 16 }}>{row}</p>}
      {open && kids.map((k) => <Branch key={k.id} id={k.id} depth={depth + 1} on={on && (n.kind !== "switch" || live[n.id] === k.optionKey)} />)}
    </div>
  );
});
const what = (n: CutNode) => (n.asset ? `${n.asset} ${n.in ? `${n.in[0]}/${n.in[1]}` : ""}${n.out ? ` to ${n.out[0]}/${n.out[1]}` : ""}` : String(n.meta[KEY.label] ?? n.id));
function Log() {
  useRoom("version");
  if (!room.file.log.length) return <p className="note-box">Nothing has changed since this file was opened. Switch a cut and watch.</p>;
  return <div className="log">{room.file.log.map((e) => (
    <details key={e.id}><summary><span>{e.label}</span><small className="num">{e.patch.length} {e.patch.length === 1 ? "change" : "changes"}</small></summary><pre>{JSON.stringify(e.patch, null, 2)}</pre></details>
  ))}</div>;
}
