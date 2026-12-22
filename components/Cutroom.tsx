"use client";
import { useEffect, useState } from "react";
import { room, useRoom } from "@/lib/store.ts";
import { Grid } from "./Grid.tsx";
import { Icon } from "./icons.tsx";
import { Inspector } from "./Inspector.tsx";
import { Panel } from "./Panel.tsx";
import { Stage } from "./Stage.tsx";
import { TopBar } from "./TopBar.tsx";

export function Cutroom() {
  const s = useRoom(), [drag, setDrag] = useState(false);
  useEffect(() => { void room.boot(); }, []);
  useEffect(() => {
    const wake = () => void room.unlock();
    const key = (e: KeyboardEvent) => {
      const st = room.state, el = e.target as HTMLElement;
      if (st.status !== "ready" || e.metaKey || e.ctrlKey || e.altKey || el.closest?.("input,textarea,select")) return;
      const k = e.key.toLowerCase(), done = () => e.preventDefault();
      if (k >= "1" && k <= "9") { const c = st.cuts[Number(k) - 1]; if (c) { done(); if (st.mode === "grid") room.setMode("stage"); room.playCut(c); } }
      else if (k === " ") { done(); room.toggle(); }
      else if (k === "s") { done(); room.setMode("stage"); }
      else if (k === "g") { done(); room.setMode("grid"); }
      else if (k === "c") { done(); room.startComment(); }
      else if (k === "m") { done(); room.mute(!st.muted); }
      else if (k === "escape") { if (st.commenting) room.startComment(false); else if (st.notice) room.set({ notice: null }); }
      else if (k === "arrowleft" || k === "arrowright") {
        done();
        const t = room.director!.transport.now(), lines = st.plan.lines;
        if (st.mode === "grid") room.seek(t + (k === "arrowleft" ? -2 : 2));
        else room.seek(k === "arrowleft" ? (lines.findLast((l) => l.start < t - 0.6)?.start ?? 0) : (lines.find((l) => l.start > t + 0.05)?.start ?? t));
      }
    };
    addEventListener("pointerdown", wake); addEventListener("keydown", wake); addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", wake); removeEventListener("keydown", wake); removeEventListener("keydown", key); };
  }, []);
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const over = (e: DragEvent) => { if (files(e)) e.preventDefault(); };
    const enter = (e: DragEvent) => { if (files(e)) { depth++; setDrag(true); } };
    const leave = (e: DragEvent) => { if (files(e) && --depth <= 0) { depth = 0; setDrag(false); } };
    const drop = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); depth = 0; setDrag(false); void room.open([...(e.dataTransfer?.files ?? [])]); };
    addEventListener("dragover", over); addEventListener("dragenter", enter); addEventListener("dragleave", leave); addEventListener("drop", drop);
    return () => { removeEventListener("dragover", over); removeEventListener("dragenter", enter); removeEventListener("dragleave", leave); removeEventListener("drop", drop); };
  }, []);

  if (s.status !== "ready") return (
    <main className="boot">
      <p className="wordmark">cutroom</p>
      {s.status === "error" ? <p role="alert">{s.error} <button className="link strong" onClick={() => location.reload()}>Try again</button></p> : <div className="boot-bar"><i style={{ transform: `scaleX(${s.loaded[1] ? s.loaded[0] / s.loaded[1] : 0})` }} /></div>}
    </main>
  );
  return (
    <main className={`app view-${s.mode}`}>
      <TopBar />
      {s.mode === "stage" ? <><Stage /><Panel /></> : <Grid />}
      {s.inspector && <Inspector />}
      {s.notice && <p className="toast" role="alert">{s.notice}<button onClick={() => room.set({ notice: null })} aria-label="Dismiss"><Icon name="close" size={14} /></button></p>}
      {drag && <div className="dropzone"><p>Drop a video to get three cuts of it</p><small>Or a .cut file together with its media. Your video stays on this machine.</small></div>}
    </main>
  );
}
