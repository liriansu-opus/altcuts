"use client";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { clock } from "@/lib/cut/align.ts";
import { openComments, room, useRoom } from "@/lib/store.ts";
import { Wordmark } from "./Dots.tsx";
import { Icon } from "./icons.tsx";

export const TopBar = memo(function TopBar() {
  const s = useRoom("g", "cuts", "sample", "mode", "drawer", "tab"), notes = openComments(s.g).length, models = s.sample && s.cuts.filter((c) => c.origin === "original").length === s.cuts.length;
  return (
    <header className="top">
      <div className="top-left"><Wordmark /><i className="sep" /><span className="tagline">{s.cuts.length} {models ? "models" : s.cuts.length === 1 ? "cut" : "cuts"} · 1 .cut</span></div>
      <div className="seg" role="tablist" aria-label="View">
        <button role="tab" aria-selected={s.mode === "stage"} onClick={() => room.setMode("stage")} title="Stage (S)"><Icon name="stage" size={14} />Stage</button>
        <button role="tab" aria-selected={s.mode === "grid"} onClick={() => room.setMode("grid")} title="Audition Grid (G)"><Icon name="grid" size={14} />Grid</button>
      </div>
      <div className="top-right">
        <button className="icon-btn" onClick={() => (s.drawer && s.mode === "stage" ? room.set({ drawer: false }) : room.openTab(s.tab))} aria-expanded={s.drawer && s.mode === "stage"} aria-label={`Transcript, proposals and comments${notes ? `, ${notes} open` : ""}`} title="Transcript (T), Proposals (P), Comments (C)" data-testid="drawer"><Icon name="panel" />{notes > 0 && <span className="count num">{notes}</span>}</button>
        <Export />
        <More />
      </div>
    </header>
  );
});

function Menu({ label, button, children, testid, wide }: { label: string; button: ReactNode; children: (close: () => void) => ReactNode; testid: string; wide?: boolean }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", away); addEventListener("keydown", away);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", away); };
  }, [open]);
  return (
    <div className="menu-box" ref={box}>
      <button className={wide ? "btn" : "icon-btn"} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" aria-label={label} title={wide ? undefined : label} data-testid={testid}>{button}</button>
      {open && <div className="menu" role="menu">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function Export() {
  const s = useRoom("cut", "plan", "sample", "job", "ffmpeg", "busy"), ready = !!room.prerendered, busy = s.busy || (!!s.job && !s.job.done);
  return (
    <Menu label="Export" button="Export" testid="export" wide>{(close) => {
      const item = (id: string, name: string, note: string, fn: () => unknown) => <button role="menuitem" disabled={busy} onClick={() => { close(); void fn(); }} data-testid={id}>{name}<small>{note}</small></button>;
      return <>
        <p className="menu-head"><b>{s.cut?.name ?? "Mix"}</b><span className="num">{clock(s.plan.duration)}</span></p>
        {item("export-cut", ".cut", "Every edit, one file", () => room.downloadCut())}
        {item("export-mp4", "MP4", ready ? "Ready" : "Rendered in this browser", () => room.exportMp4(ready ? "ready" : "browser"))}
        {s.ffmpeg && item("export-ffmpeg", "MP4, ffmpeg", "Rendered on this machine", () => room.exportMp4("ffmpeg"))}
        {item("export-fcpxml", "FCPXML", "Final Cut, Resolve", () => room.exportFcpxml())}
        {item("export-bundle", "Bundle .zip", "With every take", () => room.exportBundle())}
      </>;
    }}</Menu>
  );
}

function More() {
  const s = useRoom("saved", "fileName", "sample", "busy"), video = useRef<HTMLInputElement>(null), cut = useRef<HTMLInputElement>(null), kept = { clean: "Nothing changed yet", saving: "Saving", saved: "Saved in this browser", failed: "Not saved. Export the .cut to keep it" }[s.saved];
  const take = (e: React.ChangeEvent<HTMLInputElement>) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; void room.open(files); };
  return (
    <>
      <input ref={cut} type="file" hidden multiple accept=".cut,video/*" data-testid="open-cut" onChange={take} />
      <input ref={video} type="file" hidden accept="video/*,.mov,.m4v" data-testid="upload" onChange={take} />
      <i className={`kept ${s.saved}`} role="img" aria-label={kept} data-testid="kept" />
      <Menu label="More" button={<Icon name="more" />} testid="more">{(close) => <>
        <p className="menu-head"><b>{s.fileName}</b><span>{kept}</span></p>
        <button role="menuitem" onClick={() => { close(); room.set({ inspector: true }); }} data-testid="inspect">Inspect .cut</button>
        <button role="menuitem" onClick={() => { close(); cut.current?.click(); }}>Open .cut</button>
        <button role="menuitem" onClick={() => { close(); video.current?.click(); }}>Upload video<small>Stays on this machine</small></button>
        <button role="menuitem" disabled={s.busy || (s.sample && s.saved === "clean")} onClick={() => { close(); void room.reset(); }} data-testid="reset">Reset</button>
      </>}</Menu>
    </>
  );
}
