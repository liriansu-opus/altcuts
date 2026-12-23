"use client";
import { useEffect, useState } from "react";
import { pressKey } from "@/lib/keys.ts";
import { room, useRoom } from "@/lib/store.ts";
import { Wordmark } from "./Dots.tsx";
import { Grid } from "./Grid.tsx";
import { Icon } from "./icons.tsx";
import { Inspector, findGlyphs } from "./Inspector.tsx";
import { Panel } from "./Panel.tsx";
import { Stage } from "./Stage.tsx";
import { TopBar } from "./TopBar.tsx";
import { Poster } from "./Viewport.tsx";

export function App() {
  const s = useRoom("status", "error", "mode", "saved", "started", "drawer", "inspector", "notice", "busy"), [drag, setDrag] = useState(false);
  useEffect(() => { void room.boot(); return () => room.unfollow(); }, []);
  useEffect(() => { if (!s.started) return; const calm = setTimeout(findGlyphs, 1000); return () => clearTimeout(calm); }, [s.started]);
  useEffect(() => {
    const wake = () => void room.unlock();
    const key = (e: KeyboardEvent) => pressKey(room, e);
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
    <main className="app view-stage boot">
      <header className="top"><div className="top-left"><Wordmark /></div></header>
      <section className="stage" aria-busy={s.status === "loading"} style={{ ["--ar" as string]: 16 / 9 }}>
        <div className="screen" style={{ aspectRatio: 16 / 9 }}><Poster />{s.status !== "error" && <div className="boot-bar"><i /></div>}</div>
        {s.status === "error" && <p className="boot-error" role="alert">{s.error} <button className="link strong" onClick={() => location.reload()}>Try again</button></p>}
      </section>
    </main>
  );
  return (
    <main className={`app view-${s.mode}`} aria-busy={s.busy} data-saved={s.saved} data-started={s.started} data-drawer={s.drawer && s.mode === "stage"}>
      <TopBar />
      {s.mode === "stage" ? <><Stage /><Panel /></> : <Grid />}
      {s.inspector && <Inspector />}
      <div className="toasts">
        <JobCard />
        {s.notice && <p className="toast" role="alert" data-testid="notice"><span>{s.notice.text}</span>{s.notice.action && <button className="act" onClick={s.notice.action.run} data-testid="notice-action">{s.notice.action.label}</button>}<button onClick={() => room.set({ notice: null })} aria-label="Dismiss"><Icon name="close" size={14} /></button></p>}
      </div>
      {drag && <div className="dropzone"><p>Drop a video or a .cut</p><small>It stays on this machine</small></div>}
    </main>
  );
}

function JobCard() {
  const { job } = useRoom("job");
  if (!job) return null;
  return (
    <div className={`toast job${job.done ? " done" : ""}`} role="status" data-testid="job" data-done={!!job.done}>
      {job.done && <Icon name="check" size={14} />}
      <span>{job.label}</span>
      {!job.done && job.progress !== null && <span className="num">{Math.round(job.progress * 100)}%</span>}
      {!job.done && job.cancel && <button onClick={job.cancel}>Stop</button>}
      {!job.done && <i className={job.progress === null ? "busy" : ""} style={job.progress === null ? undefined : { transform: `scaleX(${job.progress})` }} />}
    </div>
  );
}
