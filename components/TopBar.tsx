"use client";
import { useEffect, useRef, useState } from "react";
import { clock, signed } from "@/lib/cut/align.ts";
import { room, useRoom } from "@/lib/store.ts";
import { Icon } from "./icons.tsx";

export function TopBar() {
  const s = useRoom(), main = s.cuts[0] && s.plans.get(s.cuts[0].id), video = useRef<HTMLInputElement>(null), cut = useRef<HTMLInputElement>(null), kept = { clean: "Nothing changed yet", saving: "Saving in this browser", saved: "Saved in this browser", failed: "Not saved. Download the .cut to keep it" }[s.saved];
  const take = (e: React.ChangeEvent<HTMLInputElement>) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; void room.open(files); };
  return (
    <header className="top">
      <div className="top-left">
        <span className="wordmark">altcuts</span>
        <span className="project" title={`${s.fileName}. ${kept}.`}>{String(s.g.film.meta.title ?? s.fileName)}<i className={`kept ${s.saved}`} role="img" aria-label={kept} data-testid="kept" /></span>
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
        <input ref={cut} type="file" hidden multiple accept=".cut,video/*" data-testid="open-cut" onChange={take} />
        <input ref={video} type="file" hidden accept="video/*,.mov,.m4v" data-testid="upload" onChange={take} />
        <button className="btn" disabled={s.sample && s.saved === "clean"} onClick={() => void room.reset()} title="Go back to the bundled film. You can undo this." data-testid="reset">Reset</button>
        <button className="btn" onClick={() => cut.current?.click()} title="Open a .cut file, with its video if this browser does not have it. Dropping it on the window works too.">Open .cut</button>
        <button className="btn" onClick={() => video.current?.click()} title="Your video stays on this machine.">Upload Video</button>
        <button className="btn" onClick={() => room.set({ inspector: !s.inspector })} aria-expanded={s.inspector}>Inspect .cut</button>
        <button className="btn" onClick={() => void room.downloadCut()} data-testid="download-cut">Download .cut</button>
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
  const ready = !!room.prerendered, busy = !!s.job && !s.job.done, pick = (fn: () => unknown) => () => { setOpen(false); void fn(); };
  return (
    <div className="menu-box" ref={box}>
      <button className="btn solid" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" data-testid="export">Export<Icon name="chevron" size={14} /></button>
      {open && (
        <div className="menu" role="menu">
          <p className="menu-head">{s.cut?.name ?? "Mix"} <span className="num">{clock(s.plan.duration)}</span></p>
          <button role="menuitem" disabled={busy} onClick={pick(() => room.exportMp4(ready ? "ready" : "browser"))} data-testid="export-mp4">Export MP4<small>{ready ? "Already rendered" : "Rendered in this browser, nothing is uploaded"}</small></button>
          {s.ffmpeg && <button role="menuitem" disabled={busy} onClick={pick(() => room.exportMp4("ffmpeg"))} data-testid="export-ffmpeg">MP4 with ffmpeg<small>Found on this machine, and faster</small></button>}
          <button role="menuitem" disabled={busy} onClick={pick(() => room.exportFcpxml())} data-testid="export-fcpxml">Export FCPXML<small>For Final Cut Pro and DaVinci Resolve</small></button>
          <button role="menuitem" disabled={busy} onClick={pick(() => room.exportBundle())} data-testid="export-bundle">Export Bundle (.zip)<small>FCPXML, .cut and media, opens without relinking</small></button>
          <button role="menuitem" disabled={busy} onClick={pick(() => room.downloadCut())} data-testid="export-cut">Download .cut<small>Every cut, comment and verdict in one SQLite file</small></button>
        </div>
      )}
    </div>
  );
}
