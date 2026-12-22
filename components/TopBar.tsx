"use client";
import { useEffect, useRef, useState } from "react";
import { clock, signed } from "@/lib/cut/align.ts";
import { room, useRoom } from "@/lib/store.ts";
import { Icon } from "./icons.tsx";

export function TopBar() {
  const s = useRoom(), main = s.cuts[0] && s.plans.get(s.cuts[0].id), file = useRef<HTMLInputElement>(null);
  return (
    <header className="top">
      <div className="top-left">
        <span className="wordmark">cutroom</span>
        <span className="project" title={s.fileName}>{String(s.g.film.meta.title ?? s.fileName)}</span>
        <span className="live-pill" data-testid="live-cut">
          <b>{s.cut?.name ?? "Mix"}</b>
          <span className="num">{clock(s.plan.duration)}</span>
          {main && s.cut?.id !== s.cuts[0].id && <span className="num dim">{signed(s.plan.duration - main.duration)}</span>}
        </span>
      </div>
      <div className="seg" role="tablist" aria-label="View">
        <button role="tab" aria-selected={s.mode === "stage"} onClick={() => room.setMode("stage")}><Icon name="stage" />Stage<kbd>S</kbd></button>
        <button role="tab" aria-selected={s.mode === "grid"} onClick={() => room.setMode("grid")}><Icon name="grid" />Audition Grid<kbd>G</kbd></button>
      </div>
      <div className="top-right">
        <input ref={file} type="file" hidden multiple accept="video/*,.cut" data-testid="upload" onChange={(e) => { void room.open([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <button className="btn" onClick={() => file.current?.click()} title="Upload a video, or a .cut with its media. Your video stays on this machine.">Upload Video</button>
        <button className="btn" onClick={() => room.set({ inspector: !s.inspector })} aria-expanded={s.inspector}>Inspect .cut</button>
        <button className="btn" onClick={() => room.downloadCut()} data-testid="download-cut">Download .cut</button>
        <Export />
      </div>
    </header>
  );
}

function Export() {
  const s = useRoom(), [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", away); addEventListener("keydown", away);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", away); };
  }, [open]);
  const ready = !!room.prerendered, can = ready || s.ffmpeg, pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <div className="menu-box" ref={box}>
      <button className="btn solid" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">{s.exporting ? "Rendering…" : "Export"}<Icon name="chevron" size={14} /></button>
      {open && (
        <div className="menu" role="menu">
          <p className="menu-head">{s.cut?.name ?? "Mix"} <span className="num">{clock(s.plan.duration)}</span></p>
          <button role="menuitem" onClick={pick(() => room.downloadCut())}>Download .cut<small>Every cut, comment and verdict in one SQLite file</small></button>
          <button role="menuitem" onClick={pick(() => room.exportFcpxml())}>Export FCPXML<small>For Final Cut Pro and DaVinci Resolve</small></button>
          <button role="menuitem" onClick={pick(() => void room.exportPackage())}>FCPXML with media<small>A zip that opens without relinking</small></button>
          <button role="menuitem" disabled={!can || s.exporting} onClick={pick(() => void room.exportMp4())}>Export MP4<small>{ready ? "Already rendered" : s.ffmpeg ? "Rendered on this machine with ffmpeg" : "A new mix needs ffmpeg. Run cutroom locally to render it."}</small></button>
        </div>
      )}
    </div>
  );
}
