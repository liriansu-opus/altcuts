"use client";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { clock, signed } from "@/lib/cut/align.ts";
import type { Comment, NamedCut } from "@/lib/cut/types.ts";
import { openComments, placeOf, room, useRoom } from "@/lib/store.ts";
import { DiffLines } from "./CutCard.tsx";
import { CutMap } from "./CutMap.tsx";
import { Icon } from "./icons.tsx";
import { useTick } from "./useTick.ts";
import { Viewport } from "./Viewport.tsx";

export function Stage() {
  const s = useRoom(), box = useRef<HTMLDivElement>(null), landscape = s.g.film.width / s.g.film.height;
  useEffect(() => {
    room.director!.transport.loop = true;
    room.director!.setPlans([room.state.plan], room.director!.transport.now());
    room.mute(room.state.muted);
  }, []);
  const press = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("button,form") || s.commenting) return;
    if (!s.audible) void room.unlock(); else room.toggle();
  };
  // On release, so the browser has finished moving focus before the text field asks for it.
  const place = (e: MouseEvent) => {
    if (!s.commenting || (e.target as HTMLElement).closest("button,form")) return;
    const r = box.current!.getBoundingClientRect();
    room.placeDraft((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  };
  return (
    <section className="stage" aria-label="Stage">
      <div className="screen-row">
        <div ref={box} className={`screen${s.commenting ? " picking" : ""}`} style={{ aspectRatio: landscape, ["--ar" as string]: landscape }} onPointerDown={press} onClick={place} data-testid="screen">
          <Viewport index={0} />
          <Pins />
          {s.draft && <DraftBox />}
          {s.hud && <p className="hud" key={s.hud.id} role="status" data-testid="hud">{s.hud.text}{s.hud.strong && <b>{s.hud.strong}</b>}</p>}
          {s.commenting && !s.draft && <p className="hint">Click the picture to pin a comment</p>}
          {!s.audible && !s.commenting && <button className="sound-pill" onClick={() => { void room.unlock(); }}><Icon name="mute" />Click for sound</button>}
        </div>
      </div>
      <Scrub />
      <Shelf />
      <CutMap />
    </section>
  );
}

function Scrub() {
  const { plan } = useRoom(), bar = useRef<HTMLDivElement>(null), fill = useRef<HTMLDivElement>(null);
  useTick((t) => { if (fill.current) fill.current.style.transform = `scaleX(${Math.min(1, t / plan.duration)})`; });
  const to = (e: PointerEvent) => { const r = bar.current!.getBoundingClientRect(); room.seek(Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * plan.duration); };
  return (
    <div ref={bar} className="scrub" role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(plan.duration)} aria-valuenow={0} tabIndex={-1}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); to(e); }} onPointerMove={(e) => { if (e.buttons) to(e); }}>
      <div className="scrub-track"><div className="scrub-fill" ref={fill} />{plan.switches.slice(1).map((w) => <i key={w.id} style={{ left: `${(w.start / plan.duration) * 100}%` }} />)}</div>
    </div>
  );
}

/** Play, time, and every cut on the shelf. */
function Shelf() {
  const s = useRoom(), time = useRef<HTMLSpanElement>(null), shelf = useRef<HTMLDivElement>(null);
  useTick((t) => { const v = clock(t); if (time.current && time.current.textContent !== v) time.current.textContent = v; });
  useEffect(() => {
    const show = () => shelf.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    show();
    addEventListener("resize", show);
    return () => removeEventListener("resize", show);
  }, [s.cut?.id, s.cuts.length]);
  return (
    <div className="shelf">
      <button className="round" onClick={() => room.toggle()} aria-label={s.playing ? "Pause" : "Play"} title="Space"><Icon name={s.playing ? "pause" : "play"} /></button>
      <span className="time num"><span ref={time}>00:00.0</span><span className="dim">{clock(s.plan.duration)}</span></span>
      <div className="pills" ref={shelf}>
        {s.cuts.map((c, i) => <Pill key={c.id} cut={c} n={i + 1} />)}
        {!s.cut && (
          <span className="pill on mix"><b>Mix</b><button onClick={() => room.keepMix()}>Keep as a cut</button></span>
        )}
      </div>
      <button className={`tool${s.commenting ? " on" : ""}`} onClick={() => room.startComment()} title="Comment on the picture (C)" aria-pressed={s.commenting}><Icon name="pin" />Comment<kbd>C</kbd></button>
      <button className="round ghost" onClick={() => { void room.unlock(); room.mute(s.audible ? !s.muted : false); }} aria-label={s.muted || !s.audible ? "Turn sound on" : "Mute"} title="Sound (M)"><Icon name={s.muted || !s.audible ? "mute" : "sound"} /></button>
    </div>
  );
}

function Pill({ cut, n }: { cut: NamedCut; n: number }) {
  const s = useRoom(), plan = s.plans.get(cut.id)!, on = s.cut?.id === cut.id, main = s.plans.get(s.cuts[0].id)!;
  const [at, setAt] = useState<{ left: number; bottom: number } | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), [name, setName] = useState<string | null>(null);
  const show = (el: HTMLElement) => { clearTimeout(timer.current); const r = el.getBoundingClientRect(); timer.current = setTimeout(() => setAt({ left: Math.min(r.left, innerWidth - 340), bottom: innerHeight - r.top + 8 }), 220); };
  const hide = () => { clearTimeout(timer.current); timer.current = setTimeout(() => { setAt(null); setName(null); }, 160); };
  return (
    <span className="pill-box" onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={hide}>
      <button className={`pill${on ? " on" : ""}`} aria-pressed={on} onClick={() => { clearTimeout(timer.current); setAt(null); room.playCut(cut); }} data-testid={`cut-${n}`}>
        {n < 10 && <kbd>{n}</kbd>}<b>{cut.name}</b><span className="num">{n === 1 ? `${plan.duration.toFixed(1)}s` : signed(plan.duration - main.duration)}</span>
      </button>
      {at && (
        <div className="card" style={{ position: "fixed", ...at }}>
          {name === null ? <p className="card-title">{cut.name}<span className="num">{clock(plan.duration)}</span></p>
            : <form onSubmit={(e) => { e.preventDefault(); room.renameCut(cut.id, name); setName(null); }}><input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Cut name" /></form>}
          {cut.bet && <p className="bet">{cut.bet}</p>}
          {on ? null : <><p className="card-sub">Compared with {s.cut?.name ?? "your mix"}, {signed(plan.duration - s.plan.duration)}</p><DiffLines g={s.g} from={s.plan} to={plan} /></>}
          {cut.origin !== "original" && <div className="card-row"><button className="link" onClick={() => setName(cut.name)}>Rename</button>{s.cuts.length > 1 && cut.origin !== "upload" && <button className="link" onClick={() => room.removeCut(cut.id)}>Take off the shelf</button>}</div>}
        </div>
      )}
    </span>
  );
}

function Pins() {
  const s = useRoom(), list = useMemo(() => openComments(s.g).map((c, i) => ({ c, n: i + 1, at: placeOf(s.plan, c) })), [s.g, s.plan]);
  const els = useRef(new Map<string, HTMLElement>());
  useTick((t, playing) => {
    for (const { c, at } of list) {
      const el = els.current.get(c.id);
      if (!el) continue;
      const on = at !== null && t >= at - 0.25 && t < at + (playing ? 2.6 : 1.2);
      if (el.dataset.on !== String(on)) el.dataset.on = String(on);
    }
  });
  return <>{list.map(({ c, n }) => <Pin key={c.id} c={c} n={n} open={s.focusComment === c.id} hold={(el) => { if (el) els.current.set(c.id, el); else els.current.delete(c.id); }} />)}</>;
}
function Pin({ c, n, open, hold }: { c: Comment; n: number; open: boolean; hold: (el: HTMLElement | null) => void }) {
  return (
    <button ref={hold} className={`pin${open ? " open" : ""}${c.x > 0.6 ? " flip" : ""}`} style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }} onClick={() => { room.set({ focusComment: c.id, tab: "comments" }); }} aria-label={`Comment ${n}: ${c.text}`}>
      <i>{n}</i><span><b>{c.author}</b>{c.text}</span>
    </button>
  );
}

function DraftBox() {
  const { draft: d } = useRoom(), [text, setText] = useState("");
  if (!d) return null;
  return (
    <form className={`draft${d.x > 0.62 ? " flip" : ""}${d.y > 0.6 ? " rise" : ""}`} style={{ left: `${d.x * 100}%`, top: `${d.y * 100}%` }} onSubmit={(e) => { e.preventDefault(); room.saveDraft(text); }}>
      <i className="dot" />
      <div>
        <textarea autoFocus rows={2} value={text} placeholder="What should change here?" onChange={(e) => setText(e.target.value)} data-testid="draft"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); room.saveDraft(text); } if (e.key === "Escape") { e.stopPropagation(); room.startComment(false); } }} />
        <p><span>{d.quote ? <>Pinned to <b>{`\u201c${d.quote}\u201d`}</b>, in every cut that keeps it</> : <>Pinned at {clock(d.at)}</>}</span><button type="submit" disabled={!text.trim()}>Save</button></p>
      </div>
    </form>
  );
}
