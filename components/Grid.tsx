"use client";
/** Three films at once on one clock. Point at one to hear it, take what works from each. */
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { clock, signed } from "@/lib/cut/align.ts";
import { KEY, optionLabel, optionsOf, slotsOf, verdictOf } from "@/lib/cut/meta.ts";
import { resolve, slicePlan } from "@/lib/cut/resolve.ts";
import type { Plan, Switches } from "@/lib/cut/types.ts";
import { PEAK_RATE } from "@/lib/player/media.ts";
import { room, useRoom } from "@/lib/store.ts";
import { Icon } from "./icons.tsx";
import { useTick } from "./useTick.ts";
import { Viewport } from "./Viewport.tsx";

interface Cell { id: string; name: string; note: string; plan: Plan; switches: Switches }

function wave(plan: Plan, h: number) {
  let d = "";
  for (let x = 0; x < 230; x++) {
    const t = (x / 230) * plan.duration, s = plan.segments.find((q) => t < q.end), p = s?.sound && room.media.get(s.sound.asset)?.peaks;
    const a = p ? Math.max(0.05, p[Math.min(p.length - 1, Math.floor((s!.sound!.in + t - s!.start) * PEAK_RATE))]) : 0.05;
    d += `M${x * 2 + 1} ${(h / 2 - (a * h) / 2.2).toFixed(1)}v${((a * h) / 1.1).toFixed(1)}`;
  }
  return d;
}

export function Grid() {
  const s = useRoom(), { g } = s, slots = slotsOf(g);
  const [view, setView] = useState<string>("cuts"), [chosen, setChosen] = useState<Record<string, string[]>>({}), [solo, setSolo] = useState(0), [picks, setPicks] = useState<Switches>(s.live);

  const pool = useMemo((): Cell[] => {
    if (view === "cuts") return s.cuts.map((c) => ({ id: c.id, name: c.name, note: c.bet ?? "", plan: s.plans.get(c.id)!, switches: c.switches }));
    return optionsOf(g, view).filter((o) => verdictOf(o.meta)?.tag !== "KILL").map((o) => {
      const switches = { ...s.live, [view]: o.optionKey! }, p = resolve(g, switches), w = p.switches.find((x) => x.id === view)!;
      return { id: o.optionKey!, name: optionLabel(g, view, o.optionKey!), note: String(o.meta[KEY.note] ?? ""), plan: slicePlan(p, w.start, w.end), switches };
    });
  }, [view, g, s.cuts, s.plans, s.live]);
  const ids = (chosen[view] ?? []).filter((id) => pool.some((c) => c.id === id)), rest = pool.filter((c) => !ids.includes(c.id)).map((c) => c.id);
  // What is live on the stage is always one of the three, unless the viewer chose otherwise.
  const live = view === "cuts" ? s.cut?.id : s.live[view], order = [...ids, ...rest];
  if (!ids.length && live && order.indexOf(live) > 2) order.splice(2, 0, ...order.splice(order.indexOf(live), 1));
  const cells = order.slice(0, 3).map((id) => pool.find((c) => c.id === id)!), key = cells.map((c) => c.id).join("|");

  const first = useRef(true);
  useEffect(() => {
    const d = room.director!;
    room.slotStart = view === "cuts" ? null : (s.plan.switches.find((w) => w.id === view)?.start ?? 0);
    d.transport.loop = true;
    d.setPlans(cells.map((c) => c.plan), first.current && view === "cuts" ? d.transport.now() : 0);
    first.current = false;
    if (!d.transport.playing) d.play();
  }, [view, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { room.director!.players.forEach((p, i) => p?.setGain(i === solo && !s.muted ? 1 : 0)); }, [solo, s.muted, view, key]);

  const longest = Math.max(...cells.map((c) => c.plan.duration)), made = useMemo(() => resolve(g, picks), [g, picks]), twin = s.cuts.find((c) => Object.keys(picks).every((k) => c.switches[k] === picks[k]));
  const time = useRef<HTMLSpanElement>(null), fill = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), heads = useRef<(HTMLElement | null)[]>([]);
  useTick((t) => {
    if (time.current) time.current.textContent = clock(t);
    if (fill.current) fill.current.style.transform = `scaleX(${Math.min(1, t / longest)})`;
    cells.forEach((c, i) => { const el = heads.current[i]; if (el) { el.style.left = `${Math.min(1, t / c.plan.duration) * 100}%`; const over = String(t > c.plan.duration + 0.02), box = el.closest<HTMLElement>(".cell"); if (box && box.dataset.over !== over) box.dataset.over = over; } });
  });
  const to = (e: PointerEvent) => { const r = bar.current!.getBoundingClientRect(); room.seek(Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * longest); };
  const swap = (i: number, id: string) => { const now = cells.map((c) => c.id), j = now.indexOf(id); if (j >= 0) now[j] = now[i]; now[i] = id; setChosen({ ...chosen, [view]: now }); };
  const slotName = slots.find((x) => x.switch === view)?.label;

  return (
    <section className="grid" aria-label="Audition Grid">
      <div className="grid-head">
        <div className="seg small" role="tablist" aria-label="Compare">
          <button role="tab" aria-selected={view === "cuts"} onClick={() => setView("cuts")}>Whole cuts</button>
          {slots.map((x) => <button key={x.switch} role="tab" aria-selected={view === x.switch} onClick={() => setView(x.switch)} data-testid={`slot-${x.switch}`}>{x.label}</button>)}
        </div>
        <p className="dim">{s.audible ? "Point at a picture to hear it" : "Click anywhere for sound, then point at a picture to hear it"}</p>
      </div>
      <div className="cells" style={{ ["--n" as string]: Math.max(2, cells.length) }}>
        {cells.map((c, i) => (
          <article key={i} className={`cell${solo === i ? " solo" : ""}`} onMouseEnter={() => setSolo(i)} data-testid={`cell-${i}`}>
            <div className="cell-screen" style={{ aspectRatio: g.film.width / g.film.height }} onClick={() => { if (s.audible) room.toggle(); }}><Viewport index={i} /><span className="ended">Ended at {clock(c.plan.duration)}</span></div>
            <div className="cell-wave"><svg viewBox="0 0 460 26" preserveAspectRatio="none" aria-hidden="true"><path d={wave(c.plan, 26)} /></svg><i ref={(el) => { heads.current[i] = el; }} /></div>
            <div className="cell-name">
              {pool.length > 3 ? <label className="pick"><select value={c.id} onChange={(e) => swap(i, e.target.value)} aria-label="Shown here">{pool.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><Icon name="chevron" size={14} /></label> : <b>{c.name}</b>}
              <Icon name={solo === i && s.audible && !s.muted ? "sound" : "mute"} size={14} />
              <span className="num">{clock(c.plan.duration)}</span>
            </div>
            {c.note && <p className="cell-note">{c.note}</p>}
            {view !== "cuts" && <p className="cell-words">{c.plan.lines.map((l) => l.text).join(" ")}</p>}
            {view === "cuts" ? (
              <ul className="uses">{slots.map((x) => { const on = picks[x.switch] === c.switches[x.switch]; return (
                <li key={x.switch}><button className={on ? "on" : ""} aria-pressed={on} onClick={() => setPicks({ ...picks, [x.switch]: c.switches[x.switch] })} data-testid={`use-${i}-${x.switch}`}>
                  <span>{on ? "Using this" : "Use this"} {x.label}</span><em>{optionLabel(g, x.switch, c.switches[x.switch])}</em>{on && <Icon name="check" size={14} />}</button></li>); })}</ul>
            ) : (
              <button className={`btn wide${picks[view] === c.id ? " solid" : ""}`} aria-pressed={picks[view] === c.id} onClick={() => setPicks({ ...picks, [view]: c.id })} data-testid={`use-${i}-${view}`}>{picks[view] === c.id ? `Using this ${slotName}` : `Use this ${slotName}`}</button>
            )}
          </article>
        ))}
      </div>
      <div className="grid-foot">
        <div className="grid-transport">
          <button className="round" onClick={() => room.toggle()} aria-label={s.playing ? "Pause" : "Play"}><Icon name={s.playing ? "pause" : "play"} /></button>
          <span className="time num"><span ref={time}>00:00.0</span><span className="dim">{clock(longest)}</span></span>
          <div ref={bar} className="scrub" role="slider" aria-label="Position in all films" aria-valuemin={0} aria-valuemax={Math.round(longest)} aria-valuenow={0} tabIndex={-1}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); to(e); }} onPointerMove={(e) => { if (e.buttons) to(e); }}>
            <div className="scrub-track"><div className="scrub-fill" ref={fill} />{cells.filter((c) => c.plan.duration < longest - 0.05).map((c) => <i key={c.id} title={`${c.name} ends`} style={{ left: `${(c.plan.duration / longest) * 100}%` }} />)}</div>
          </div>
        </div>
        <div className="assembly">
          <ol>{slots.map((x) => <li key={x.switch}>{s.thumbs.get(`${x.switch}/${picks[x.switch]}`) && <img src={s.thumbs.get(`${x.switch}/${picks[x.switch]}`)} alt="" />}<span><small>{x.label}</small>{optionLabel(g, x.switch, picks[x.switch])}</span></li>)}</ol>
          <p className="num" data-testid="assembled">{clock(made.duration)}<small>{twin ? `this is ${twin.name}` : `${signed(made.duration - s.plans.get(s.cuts[0].id)!.duration)} against ${s.cuts[0].name}`}</small></p>
          <button className="btn solid big" onClick={() => { room.setMode("stage"); room.keepMix(picks); }} data-testid="assemble">{twin ? `Play ${twin.name}` : "Assemble as New Cut"}</button>
        </div>
      </div>
    </section>
  );
}
