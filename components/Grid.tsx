"use client";
/** Three films at once on one clock. Point at one to hear it, take a part from each, play what that makes. */
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { clock, signed } from "@/lib/cut/align.ts";
import { KEY, optionLabel, optionsOf, slotsOf, verdictOf } from "@/lib/cut/meta.ts";
import { resolve, slicePlan } from "@/lib/cut/resolve.ts";
import type { Plan, Switches } from "@/lib/cut/types.ts";
import { room, useRoom } from "@/lib/store.ts";
import { Digit } from "./Dots.tsx";
import { Icon } from "./icons.tsx";
import { CREEP, useTick } from "./useTick.ts";
import { Viewport } from "./Viewport.tsx";

interface Cell { id: string; name: string; note: string; plan: Plan; switches: Switches }

export const Grid = memo(function Grid() {
  const s = useRoom("g", "cuts", "plans", "live", "cut", "plan", "muted", "audible", "playing", "thumbs"), { g } = s, slots = slotsOf(g);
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
  useTick((t, playing) => {
    const now = clock(t);
    if (time.current && time.current.textContent !== now) time.current.textContent = now;
    if (fill.current) fill.current.style.transform = `scaleX(${Math.min(1, t / longest)})`;
    cells.forEach((c, i) => { const el = heads.current[i]; if (el) { el.style.transform = `scaleX(${Math.min(1, t / c.plan.duration)})`; const over = String(t > c.plan.duration + 0.02), box = el.closest<HTMLElement>(".cell"); if (box && box.dataset.over !== over) box.dataset.over = over; } });
    return playing && innerWidth / longest > CREEP;
  });
  const to = (e: PointerEvent) => { const r = bar.current!.getBoundingClientRect(); room.seek(Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * longest); };
  const swap = (i: number, id: string) => { const now = cells.map((c) => c.id), j = now.indexOf(id); if (j >= 0) now[j] = now[i]; now[i] = id; setChosen({ ...chosen, [view]: now }); };
  const slotName = slots.find((x) => x.switch === view)?.label;
  /** The number of the cut an option comes from. */
  const from = (sw: string, key: string) => s.cuts.findIndex((c) => c.switches[sw] === key) + 1;

  return (
    <section className="grid" aria-label="Audition Grid">
      <div className="cells" style={{ ["--n" as string]: Math.max(2, cells.length), ["--ar" as string]: g.film.width / g.film.height }}>
        {cells.map((c, i) => (
          <article key={i} className={`cell${solo === i ? " solo" : ""}`} onMouseEnter={() => setSolo(i)} data-testid={`cell-${i}`}>
            <div className="cell-screen" style={{ aspectRatio: g.film.width / g.film.height }} onClick={() => { if (s.audible) room.toggle(); }}><Viewport index={i} canvas /><span className="ended">Ended</span><i ref={(el) => { heads.current[i] = el; }} /></div>
            <div className="cell-name" title={c.note}>
              <Digit n={view === "cuts" ? s.cuts.findIndex((x) => x.id === c.id) + 1 : from(view, c.id)} />
              {pool.length > 3 ? <label className="pick"><select value={c.id} onChange={(e) => swap(i, e.target.value)} aria-label="Shown here">{pool.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><Icon name="chevron" size={12} /></label> : <b>{c.name}</b>}
              {solo === i && <Icon name={s.audible && !s.muted ? "sound" : "mute"} size={14} />}
              <span className="num">{Math.round(c.plan.duration)}s</span>
            </div>
            {view === "cuts" ? (
              <ul className="chips">{slots.map((x) => { const on = picks[x.switch] === c.switches[x.switch]; return (
                <li key={x.switch}><button className={on ? "on" : ""} aria-pressed={on} title={on ? `This ${x.label} is in your mix` : `Use this ${x.label}`} onClick={() => setPicks({ ...picks, [x.switch]: c.switches[x.switch] })} data-testid={`use-${i}-${x.switch}`}>{x.label}</button></li>); })}</ul>
            ) : <>
              <ul className="chips"><li><button className={picks[view] === c.id ? "on" : ""} aria-pressed={picks[view] === c.id} onClick={() => setPicks({ ...picks, [view]: c.id })} data-testid={`use-${i}-${view}`}>{slotName}</button></li></ul>
              <p className="cell-words">{c.plan.lines.map((l) => l.text).join(" ")}</p>
            </>}
          </article>
        ))}
      </div>
      <div className="mixer">
        <div ref={bar} className="scrub" role="slider" aria-label="Position in all films" aria-valuemin={0} aria-valuemax={Math.round(longest)} aria-valuenow={0} tabIndex={-1}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); to(e); }} onPointerMove={(e) => { if (e.buttons) to(e); }}>
          <div className="scrub-track"><div className="scrub-fill" ref={fill} /></div>
        </div>
        <button className="round" onClick={() => room.toggle()} aria-label={s.playing ? "Pause" : "Play"} title="Space"><Icon name={s.playing ? "pause" : "play"} size={14} /></button>
        <span className="time"><span ref={time}>00:00.0</span></span>
        <ol className="tiles">{slots.map((x) => { const n = from(x.switch, picks[x.switch]), still = s.thumbs.get(`${x.switch}/${picks[x.switch]}`); return (
          <li key={x.switch}><button aria-pressed={view === x.switch} title={view === x.switch ? "Back to whole cuts" : `Compare every ${x.label}`} onClick={() => setView(view === x.switch ? "cuts" : x.switch)} data-testid={`slot-${x.switch}`}>{still ? <img src={still} alt="" /> : <i />}<span><Digit n={n} pitch={2.5} />{x.label}</span></button></li>); })}</ol>
        <span className="time" data-testid="assembled" title={twin ? `This is ${twin.name}` : `${signed(made.duration - s.plans.get(s.cuts[0].id)!.duration)} against ${s.cuts[0].name}`}>{clock(made.duration)}</span>
        <button className="btn solid" onClick={() => room.assemble(picks)} title={twin ? `Play ${twin.name}` : "Save this mix as a new cut"} data-testid="assemble">{twin ? "Play" : "Assemble"}</button>
      </div>
    </section>
  );
});
