"use client";
import { memo, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { afterPaint } from "@/lib/after-paint.ts";
import { clock, signed } from "@/lib/cut/align.ts";
import { gap } from "@/lib/cut/transcript.ts";
import type { Comment, NamedCut } from "@/lib/cut/types.ts";
import { openComments, placeOf, room, useRoom } from "@/lib/store.ts";
import { DiffLines } from "./CutCard.tsx";
import { CutMap } from "./CutMap.tsx";
import { Digit } from "./Dots.tsx";
import { Icon } from "./icons.tsx";
import { CREEP, useTick } from "./useTick.ts";
import { Viewport } from "./Viewport.tsx";

export const Stage = memo(function Stage() {
  const s = useRoom("g", "commenting", "audible", "draft", "hud"), box = useRef<HTMLDivElement>(null), landscape = s.g.film.width / s.g.film.height;
  useEffect(() => {
    room.director!.transport.loop = true;
    room.director!.setPlans([room.state.plan], room.director!.transport.now());
    room.mute(room.state.muted);
  }, []);
  const press = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("button,form,.scrub") || s.commenting) return;
    if (!s.audible) void room.unlock(); else room.toggle();
  };
  // On release, so the browser has finished moving focus before the text field asks for it.
  const place = (e: MouseEvent) => {
    if (!s.commenting || (e.target as HTMLElement).closest("button,form")) return;
    const r = box.current!.getBoundingClientRect();
    room.placeDraft((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  };
  return (
    <section className="stage" aria-label="Stage" style={{ ["--ar" as string]: landscape }}>
      <div ref={box} className={`screen${s.commenting ? " picking" : ""}`} style={{ aspectRatio: landscape }} onPointerDown={press} onClick={place} data-testid="screen">
        <Viewport index={0} />
        <Pins />
        {s.draft && <DraftBox />}
        {s.hud && <p className="hud" key={s.hud.id} role="status" data-testid="hud">{s.hud.text}{s.hud.strong && <b>{s.hud.strong}</b>}</p>}
        {s.commenting && !s.draft && <p className="hint">Click the picture</p>}
        {!s.commenting && <Scrub />}
      </div>
      <Caption />
      <Controls />
      <CutMap />
    </section>
  );
});

const Scrub = memo(function Scrub() {
  const { plan } = useRoom("plan"), bar = useRef<HTMLDivElement>(null), fill = useRef<HTMLDivElement>(null);
  useTick((t, playing) => { if (fill.current) fill.current.style.transform = `scaleX(${Math.min(1, t / plan.duration)})`; return playing && innerWidth / plan.duration > CREEP; });
  const to = (e: PointerEvent) => { const r = bar.current!.getBoundingClientRect(); room.seek(Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * plan.duration); };
  return (
    <div ref={bar} className="scrub" role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(plan.duration)} aria-valuenow={0} tabIndex={-1}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); to(e); }} onPointerMove={(e) => { if (e.buttons) to(e); }}>
      <div className="scrub-track"><div className="scrub-fill" ref={fill} /></div>
    </div>
  );
});

/** The sentence being said, and nothing else. Words light up as they are spoken. */
const Caption = memo(function Caption() {
  const { plan, cut } = useRoom("plan", "cut"), [at, setAt] = useState(0), row = useRef<HTMLParagraphElement>(null), lit = useRef<{ box: Element | null; said: number }>({ box: null, said: -1 }), line = plan.lines[Math.min(at, plan.lines.length - 1)];
  useTick((t) => {
    const i = Math.max(0, plan.lines.findLastIndex((l) => l.start <= t + 0.03));
    if (i !== at) setAt(i);
    const box = row.current, said = line?.words.filter((w) => w.start <= t + 0.03).length ?? 0;
    if (!box || (lit.current.box === box && lit.current.said === said)) return;
    lit.current = { box, said };
    [...box.children].forEach((el, k) => { (el as HTMLElement).dataset.said = String(k < said || !line?.words.length); });
  });
  return (
    <p className="caption" ref={row} key={line ? `${cut?.id}/${line.id}` : ""} data-testid="caption">
      {line && (line.words.length ? line.words.map((w, i) => [<span key={i}>{w.text}</span>, gap(w.text, line.words[i + 1]?.text)]) : <span>{line.text}</span>)}
    </p>
  );
});

/** Play and time, the cuts in the middle, sound and comments. */
const Controls = memo(function Controls() {
  const s = useRoom("film", "playing", "plan", "cuts", "cut", "muted", "audible", "commenting"), time = useRef<HTMLSpanElement>(null), shelf = useRef<HTMLDivElement>(null), silent = s.muted || !s.audible;
  useTick((t) => { const v = clock(t); if (time.current && time.current.textContent !== v) time.current.textContent = v; });
  useEffect(() => {
    const show = () => shelf.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    // Where the pills are is known once they are drawn. Asking before that has the browser lay out the page in the middle of the press.
    let here = true;
    afterPaint(() => { if (here) show(); });
    addEventListener("resize", show);
    return () => { here = false; removeEventListener("resize", show); };
  }, [s.cut?.id, s.cuts.length]);
  return (
    <div className="controls">
      <div className="side">
        <button className="round" onClick={() => room.toggle()} aria-label={s.playing ? "Pause" : "Play"} title="Space"><Icon name={s.playing ? "pause" : "play"} size={14} /></button>
        <span className="time"><span ref={time}>00:00.0</span><span className="dim"> / {clock(s.plan.duration)}</span></span>
      </div>
      <div className="pills" ref={shelf} data-many={s.cuts.length > 4}>
        {s.cuts.map((c, i) => <Pill key={`${s.film} ${c.id}`} cut={c} n={i + 1} />)}
        {!s.cut && <span className="pill on mix"><b>Mix</b><button onClick={() => room.keepMix()} title="Keep this mix as a cut" data-testid="keep-mix">Keep</button></span>}
      </div>
      <div className="side end">
        <button className={`icon-btn${s.audible ? "" : " nudge"}`} onClick={() => { void room.unlock(); room.mute(s.audible ? !s.muted : false); }} aria-label={silent ? "Turn sound on" : "Mute"} title={silent ? "Sound on (M)" : "Mute (M)"} data-testid="sound"><Icon name={silent ? "mute" : "sound"} /></button>
        <button className={`icon-btn${s.commenting ? " on" : ""}`} onClick={() => room.startComment()} title="Comment on the picture (C)" aria-label="Comment on the picture" aria-pressed={s.commenting} data-testid="comment"><Icon name="pin" /></button>
      </div>
    </div>
  );
});

const Pill = memo(function Pill({ cut, n }: { cut: NamedCut; n: number }) {
  const s = useRoom("g", "plans", "cuts", "cut", "plan"), plan = s.plans.get(cut.id)!, on = s.cut?.id === cut.id;
  const [at, setAt] = useState<{ left: number; bottom: number } | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), [name, setName] = useState<string | null>(null), [film] = useState(() => room.state.film);
  const show = (el: HTMLElement) => { clearTimeout(timer.current); const r = el.getBoundingClientRect(); timer.current = setTimeout(() => setAt({ left: Math.max(12, Math.min(r.left + r.width / 2 - 146, innerWidth - 304)), bottom: innerHeight - r.top + 14 }), 450); };
  const hide = () => { clearTimeout(timer.current); timer.current = setTimeout(() => { setAt(null); setName(null); }, 160); };
  return (
    <span className="pill-box" onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={hide}>
      <button className={`pill${on ? " on" : ""}`} aria-pressed={on} onClick={() => { clearTimeout(timer.current); setAt(null); room.playCut(cut); }} data-testid={`cut-${n}`}>
        <Digit n={n} /><b>{cut.name}</b><span className="num">{Math.round(plan.duration)}s</span>
      </button>
      {at && (
        <div className="card" style={{ position: "fixed", ...at }}>
          {name === null ? <p className="card-title">{cut.name}<span className="num">{clock(plan.duration)}</span></p>
            : <form onSubmit={(e) => { e.preventDefault(); room.renameCut(cut.id, name, film); setName(null); }}><input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Cut name" /></form>}
          {cut.bet && <p className="bet">{cut.bet}</p>}
          {on ? null : <><p className="card-sub">{signed(plan.duration - s.plan.duration)} against {s.cut?.name ?? "your mix"}</p><DiffLines g={s.g} from={s.plan} to={plan} /></>}
          {cut.origin !== "original" && <div className="card-row"><button className="link" onClick={() => setName(cut.name)}>Rename</button>{s.cuts.length > 1 && cut.origin !== "upload" && <button className="link" onClick={() => room.removeCut(cut.id)}>Take off the shelf</button>}</div>}
        </div>
      )}
    </span>
  );
});

const Pins = memo(function Pins() {
  const s = useRoom("g", "plan", "focusComment"), list = useMemo(() => openComments(s.g).map((c, i) => ({ c, n: i + 1, at: placeOf(s.plan, c) })), [s.g, s.plan]);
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
});
function Pin({ c, n, open, hold }: { c: Comment; n: number; open: boolean; hold: (el: HTMLElement | null) => void }) {
  return (
    <button ref={hold} className={`pin${open ? " open" : ""}${c.x > 0.6 ? " flip" : ""}`} style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }} onClick={() => { room.set({ focusComment: c.id }); room.openTab("comments"); }} aria-label={`Comment ${n}: ${c.text}`}>
      <i>{n}</i><span><b>{c.author}</b>{c.text}</span>
    </button>
  );
}

function DraftBox() {
  const { draft: d } = useRoom("draft"), [text, setText] = useState("");
  if (!d) return null;
  return (
    <form className={`draft${d.x > 0.62 ? " flip" : ""}${d.y > 0.6 ? " rise" : ""}`} style={{ left: `${d.x * 100}%`, top: `${d.y * 100}%` }} onSubmit={(e) => { e.preventDefault(); room.saveDraft(text); }}>
      <i className="dot" />
      <div>
        <textarea autoFocus rows={2} value={text} placeholder="What should change here?" onChange={(e) => setText(e.target.value)} data-testid="draft"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); room.saveDraft(text); } if (e.key === "Escape") { e.stopPropagation(); room.startComment(false); } }} />
        <p><span>{d.quote ? <>Pinned to <b>{`\u201c${d.quote}\u201d`}</b></> : <>Pinned at {clock(d.at)}</>}</span><button type="submit" disabled={!text.trim()}>Save</button></p>
      </div>
    </form>
  );
}
