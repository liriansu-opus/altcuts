"use client";
/**
 * Every option of every slot, drawn once. The film leaves one point, runs through one option per slot
 * and ends in one point. All the ways through are there as hairlines, and the bright one plays now.
 * The first three cuts have a lane each, so key 1, 2 or 3 moves the whole line. Lengths are to scale.
 * Names stay out of the picture until someone points at a branch. A slot with more options than fit
 * folds the rest behind "+3"; unfolded, it scrolls.
 */
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { signed } from "@/lib/cut/align.ts";
import { KEY, commentsOf, optionsOf, slotsOf, verdictOf } from "@/lib/cut/meta.ts";
import { resolve } from "@/lib/cut/resolve.ts";
import type { Graph, NamedCut, Plan, Switches, Verdict } from "@/lib/cut/types.ts";
import { glide } from "@/lib/player/beat.ts";
import { PEAK_RATE } from "@/lib/player/media.ts";
import { labelOf, placeOf, possible, room, useRoom } from "@/lib/store.ts";
import { DiffLines } from "./CutCard.tsx";
import { dot, glyphs } from "./Dots.tsx";
import { Icon } from "./icons.tsx";
import { CREEP, STEPS, useTick } from "./useTick.ts";

interface Bar { sw: string; key: string; label: string; note: string; x: number; y: number; w: number; h: number; tw: number; d: number; wave: string; verdict: Verdict | null; reason: string; active: boolean; origin: string }
interface Col { sw: string; label: string; x0: number; x1: number; bars: Bar[]; scrolls: boolean; more: number; moreY: number; killed: { key: string; label: string; reason?: string }[] }

const TOP = 24, FOOT = 4, LEFT = 66, RIGHT = 46, GAP = 46, LANE = 42, ROW = 25, OPEN_ROW = 34, NARROWEST = 84, DOT = 4, AXIS = 22;
const isNew = (origin: string) => origin === "ai" || origin === "local-composer";

type Sizes = Map<string, { d: number; segs: { at: number; len: number; asset: string | null; in: number }[] }>;
/** How long every option is, and what sounds in it. Worked out once per film, so coming back to the stage costs nothing. */
const measured = new WeakMap<Graph, Sizes>();
function optionSizes(g: Graph): Sizes {
  let sizes = measured.get(g);
  if (!sizes) measured.set(g, (sizes = new Map(slotsOf(g).flatMap((s) => optionsOf(g, s.switch).map((o) => {
    const p = resolve(g, { [s.switch]: o.optionKey! }), w = p.switches.find((x) => x.id === s.switch);
    const segs = w ? p.segments.filter((x) => x.start >= w.start - 1e-6 && x.end <= w.end + 1e-6).map((x) => ({ at: x.start - w.start, len: x.end - x.start, asset: x.sound?.asset ?? null, in: x.sound?.in ?? 0 })) : [];
    return [`${s.switch}/${o.optionKey}`, { d: w ? w.end - w.start : 0, segs }] as const;
  })))));
  return sizes;
}

/** Switching a cut moves no option, so the dots of all of them are kept from one switch to the next. */
const waves = new WeakMap<Sizes, Map<string, string>>();
function waveOf(sizes: Sizes, id: `${string}/${string}`, pps: number, x: number, h: number, arrived: number) {
  const known = waves.get(sizes) ?? waves.set(sizes, new Map()).get(sizes)!, key = [id, pps, x, h, arrived].join();
  let d = known.get(key);
  if (d === undefined) {
    if (known.size > 200) known.clear(); // a window being resized asks for a new width every frame
    known.set(key, (d = wave(sizes.get(id)!.segs, pps, x, h)));
  }
  return d;
}
/** Sound as columns of dots, one to five high. */
function wave(segs: { at: number; len: number; asset: string | null; in: number }[], pps: number, x: number, h: number) {
  let d = "";
  const most = Math.max(1, Math.floor((h - 2) / 2 / DOT));
  for (const seg of segs) {
    const peaks = seg.asset ? room.media.get(seg.asset)?.peaks : null;
    for (let px = Math.ceil((seg.at * pps) / DOT) * DOT; px < (seg.at + seg.len) * pps - 1; px += DOT) {
      const from = Math.floor((seg.in + px / pps - seg.at) * PEAK_RATE), to = from + Math.max(1, Math.round((DOT / pps) * PEAK_RATE));
      let a = 0;
      if (peaks) for (let i = from; i < to; i++) a += (peaks[i] ?? 0) / (to - from);
      const n = Math.min(most, Math.round(a * most * 1.3));
      for (let k = -n; k <= n; k++) d += dot(x + px + 1, h / 2 + k * DOT);
    }
  }
  return d;
}

function layout(g: Graph, live: Switches, cuts: NamedCut[], sizes: Sizes, W: number, H: number, open: boolean, zoom: number, arrived: number) {
  const slots = slotsOf(g), size = (sw: string, key: string) => sizes.get(`${sw}/${key}`)!, space = H - TOP - FOOT, cap = Math.max(3, Math.floor(space / ROW)), lanes = cuts.slice(0, 3);
  const alive = slots.map((s) => optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag !== "KILL" || live[s.switch] === o.optionKey));
  // Folded, a slot keeps what plays now, then what someone marked, then the oldest.
  const rank = (sw: string, o: (typeof alive)[0][0]) => (live[sw] === o.optionKey ? 0 : { FIRE: 1, KEEP: 2, KILL: 4 }[verdictOf(o.meta)?.tag as Verdict] ?? 3);
  const shown = slots.map((s, i) => {
    if (open || alive[i].length <= cap) return alive[i];
    const best = new Set([...alive[i]].sort((a, b) => rank(s.switch, a) - rank(s.switch, b)).slice(0, cap - 1));
    return alive[i].filter((o) => best.has(o));
  });
  const longest = slots.map((s, i) => Math.max(0.5, ...alive[i].map((o) => size(s.switch, o.optionKey!).d)));
  const lane = Math.min(LANE, space / 3), tall = Math.min(22, lane - 14), thumb = Math.round((tall * 16) / 9);
  const widths = (pps: number) => slots.map((_, i) => Math.max(NARROWEST, thumb + 6 + longest[i] * pps)), sum = (a: number[]) => a.reduce((x, y) => x + y, 0), fixed = LEFT + RIGHT + GAP * (slots.length - 1);
  let lo = 0, hi = 2000;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (sum(widths(m)) > W - fixed) hi = m; else lo = m; }
  const pps = Math.max(0.2, lo) * zoom, wide = widths(pps), full = Math.max(W, Math.ceil(sum(wide) + fixed));
  const most = Math.max(1, ...shown.map((l) => l.length)), height = open ? Math.max(H, TOP + most * OPEN_ROW + FOOT) : H, mid = TOP + space / 2;
  let x = LEFT;
  const cols = slots.map((s, i): Col => {
    const list = shown[i], more = alive[i].length - list.length, n = list.length + (more ? 1 : 0), over = n * OPEN_ROW > space && open;
    // An option sits in the lane of the cut that uses it, or between the lanes of the cuts that share it.
    const homes = list.map((o) => { const at = lanes.flatMap((c, k) => (c.switches[s.switch] === o.optionKey ? [k] : [])); return at.length ? at.reduce((a, b) => a + b, 0) / at.length : NaN; });
    const sorted = [...homes].sort((a, b) => a - b), laned = lanes.length === 3 && n <= 3 && homes.every((v) => v === v) && sorted.every((v, k) => !k || v - sorted[k - 1] >= 1);
    const step = over ? OPEN_ROW : Math.min(lane, space / n), h = laned ? tall : Math.max(9, Math.min(tall, step - 11)), first = over ? TOP + OPEN_ROW / 2 : mid - ((n - 1) / 2) * step;
    const x0 = x, x1 = x + wide[i];
    x = x1 + GAP;
    const bars = list.map((o, k): Bar => {
      const { d } = size(s.switch, o.optionKey!), bx = x0 + thumb + 6, y = (laned ? mid + (homes[k] - 1) * lane : first + k * step) - h / 2, v = verdictOf(o.meta);
      return { sw: s.switch, key: o.optionKey!, label: labelOf(o.meta, o.optionKey!), note: String(o.meta[KEY.note] ?? ""), x: bx, y, w: Math.max(3, d * pps), h, tw: thumb, d, wave: waveOf(sizes, `${s.switch}/${o.optionKey}`, pps, bx, h, arrived), verdict: v?.tag ?? null, reason: v?.reason ?? "", active: live[s.switch] === o.optionKey, origin: String(o.meta[KEY.origin] ?? "") };
    });
    const killed = optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag === "KILL").map((o) => ({ key: o.optionKey!, label: labelOf(o.meta, o.optionKey!), reason: verdictOf(o.meta)?.reason }));
    return { sw: s.switch, label: s.label, x0, x1, bars, scrolls: over, more, moreY: first + list.length * step, killed };
  });
  return { cols, mid, width: full, height, folds: alive.some((l) => l.length > cap), most: Math.max(0, ...alive.map((l) => l.length)) };
}
type Laid = ReturnType<typeof layout>;
/** Nothing is laid out before the size of the map is known. That is one frame after the stage is on screen. */
const NOTHING: Laid = { cols: [], mid: 0, width: 0, height: 0, folds: false, most: 0 };
/** The last few maps that were laid out. Keys 1, 2 and 3 go round in circles, and so do the stage and the grid. */
let laid: { g: Graph; cuts: NamedCut[]; key: string; map: Laid }[] = [];
function layoutOf(g: Graph, live: Switches, cuts: NamedCut[], ...size: [W: number, H: number, open: boolean, zoom: number, arrived: number]): Laid {
  const key = JSON.stringify([Object.entries(live).sort(([a], [b]) => (a < b ? -1 : 1)), size]), hit = laid.find((x) => x.g === g && x.cuts === cuts && x.key === key);
  if (hit) return hit.map;
  const map = layout(g, live, cuts, optionSizes(g), ...size);
  laid = [{ g, cuts, key, map }, ...laid.filter((x) => x.g === g && x.cuts === cuts)].slice(0, 6);
  return map;
}
/** Only the column that is too long scrolls. The other columns stay where they can be seen. */
const follow = (cols: Col[], down: number) => (down ? cols.map((c) => (c.scrolls ? c : { ...c, moreY: c.moreY + down, bars: c.bars.map((b) => ({ ...b, y: b.y + down })) })) : cols);
const curve = (x0: number, y0: number, x1: number, y1: number) => `M${x0} ${y0.toFixed(1)}C${(x0 + x1) / 2} ${y0.toFixed(1)} ${(x0 + x1) / 2} ${y1.toFixed(1)} ${x1} ${y1.toFixed(1)}`;
const level = (b: Bar) => b.y + b.h / 2;
/** From one set of options to the next, with the stretch a short option leaves open. */
function wires(cols: Col[], mid: number, W: number, pick: (b: Bar) => boolean) {
  let d = "";
  const inner = cols.map((c) => c.bars.filter(pick));
  cols.forEach((c, i) => {
    for (const b of inner[i]) {
      const y = level(b), end = b.x + b.w + 5;
      if (end < c.x1) d += `M${end} ${y}H${c.x1}`;
      if (!i) d += `${curve(6, mid, LEFT - 26, y)}`;
      if (i === cols.length - 1) d += curve(c.x1, y, W - 6, mid);
      else for (const n of inner[i + 1]) d += curve(c.x1, y, cols[i + 1].x0 - 5, level(n));
    }
  });
  return d;
}

/** The lines between the options, and the sound of the live ones. Both follow from where the options are. */
const drawn = new WeakMap<Col[], { all: string; live: string; passed: string[] }>();
function linesOf(cols: Col[], mid: number, width: number) {
  let d = drawn.get(cols);
  if (!d) drawn.set(cols, (d = {
    all: wires(cols, mid, width, () => true), live: wires(cols, mid, width, (b) => b.active),
    passed: cols.flatMap((c) => c.bars.filter((b) => b.active).slice(-1)).map((b) => b.wave.replace(/ (-?[\d.]+)h0/g, (_, y: string) => ` ${(Number(y) + b.y).toFixed(1)}h0`)),
  }));
  return d;
}

export const CutMap = memo(function CutMap() {
  const s = useRoom("g", "live", "plan", "thumbs", "cuts", "cut", "arrived"), { g, live, plan, thumbs, cuts } = s, box = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const [unfolded, setUnfolded] = useState(false), [zoom, setZoom] = useState(1), pane = useRef<HTMLDivElement>(null), [scroll, setScroll] = useState({ x: 0, y: 0 });
  const { cols: still, mid: middle, width, height, folds, most } = useMemo(() => (size.w ? layoutOf(g, live, cuts, size.w < 620 ? 900 : size.w, Math.max(110, size.h - AXIS), unfolded, zoom, s.arrived) : NOTHING), [g, live, cuts, size, unfolded, zoom, s.arrived]);
  const open = unfolded && folds, tall = Math.max(110, size.h - AXIS), down = open ? scroll.y : 0, mid = middle + down, cols = useMemo(() => follow(still, down), [still, down]);
  const active = useMemo(() => new Map(cols.flatMap((c) => c.bars.filter((b) => b.active).map((b) => [c.sw, b] as const))), [cols]);
  const wired = linesOf(cols, mid, width);
  const marks = useMemo(() => {
    const at = (t: number) => { const w = plan.switches.find((x) => t >= x.start - 1e-6 && t < x.end), b = w && active.get(w.id); return w && b ? { x: b.x + ((t - w.start) / Math.max(0.01, w.end - w.start)) * b.w, b } : null; };
    return {
      notes: commentsOf(g).filter((c) => !c.resolved).flatMap((c) => { const t = placeOf(plan, c), m = t === null ? null : at(t); return m ? [{ id: c.id, x: m.x, y: m.b.y }] : []; }),
      overlays: plan.overlays.flatMap((o) => { const a = at(o.start), z = at(o.end - 0.01); return a && z ? [{ id: o.id, x: a.x, w: Math.max(3, (z.b === a.b ? z.x : a.b.x + a.b.w) - a.x), y: a.b.y + a.b.h + 4 }] : []; }),
    };
  }, [g, plan, active]);

  // The playhead rides the live route. Between slots it glides instead of jumping. It moves on every frame, so it
  // and what it has passed are layers of their own: inside the map, each step would draw all those dots again.
  const head = useRef<HTMLDivElement>(null), bead = useRef<HTMLElement>(null), past = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null), pos = useRef({ x: 0, y: 0 });
  const touched = useRef(0);
  useTick((t, playing) => {
    const w = plan.switches.find((x) => t < x.end - 1e-4) ?? plan.switches.at(-1), b = w && active.get(w.id);
    if (!w || !b || !head.current || !bead.current) return;
    const el = pane.current!;
    const x = b.x + (Math.min(1, Math.max(0, (t - w.start) / Math.max(0.01, w.end - w.start)))) * b.w, y = b.y + b.h / 2, p = pos.current;
    // While the film plays, one step of the playhead is as good as there. It would never catch up otherwise, and never rest.
    const speed = b.w / Math.max(0.01, w.end - w.start);
    p.x = glide(p.x, x, playing ? Math.min(CREEP, speed) / STEPS : undefined); p.y = glide(p.y, y);
    head.current.style.transform = `translateX(${p.x.toFixed(2)}px)`;
    bead.current.style.transform = `translateY(${p.y.toFixed(2)}px)`;
    // A window as wide as the map slides over it, and the sheet inside slides back. Nothing is drawn again.
    const seen = Math.max(0, p.x) - width;
    if (past.current && sheet.current) { past.current.style.transform = `translateX(${seen.toFixed(2)}px)`; sheet.current.style.transform = `translateX(${(-seen).toFixed(2)}px)`; }
    // Zoomed in, the map turns the page when the playhead reaches the edge.
    if (playing && width > size.w && performance.now() - touched.current > 2500 && (p.x < el.scrollLeft + 8 || p.x > el.scrollLeft + size.w - 24)) { touched.current = performance.now() - 1500; el.scrollTo({ left: Math.max(0, p.x - 60), behavior: "smooth" }); }
    return p.x !== x || p.y !== y || (playing && speed > CREEP);
  });
  // Unfolded, bring the live branch into view when it changes.
  useEffect(() => {
    const el = pane.current;
    if (!el || !open) return;
    const long = new Set(cols.filter((c) => c.scrolls).map((c) => c.sw)), rows = [...active.values()].filter((b) => long.has(b.sw)).filter((b) => b.y + b.h > el.scrollTop + el.clientHeight || b.y < el.scrollTop + TOP);
    if (rows.length === 1) el.scrollTo({ top: rows[0].y - el.clientHeight / 2, behavior: "smooth" });
  }, [live, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const [hover, setHover] = useState<{ sw: string; key: string } | null>(null), [tray, setTray] = useState<string | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const enter = (b: { sw: string; key: string }) => { clearTimeout(timer.current); timer.current = setTimeout(() => { setHover(b); setTray(null); }, hover ? 40 : 130); };
  const leave = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setHover(null), 180); };
  const over = hover && cols.flatMap((c) => c.bars).find((b) => b.sw === hover.sw && b.key === hover.key);
  const does = useRef<Does>(null!);
  does.current = {
    enter, leave, point: setHover,
    press: (b, el, x) => {
      if (!b.active) { room.branch(b.sw, b.key); return; }
      const w = plan.switches.find((x) => x.id === b.sw), k = (x - el.ownerSVGElement!.getBoundingClientRect().left - b.x) / b.w;
      if (w) room.seek(w.start + Math.min(0.99, Math.max(0, k)) * (w.end - w.start));
    },
  };
  const films = possible(g);
  // A lane carries its number where it starts, as long as its cut has an opening to itself.
  const keys = cuts.slice(0, 3).flatMap((c, i) => { const col = cols[0], b = col?.bars.find((x) => x.key === c.switches[col.sw]); return b && cuts.slice(0, 3).findIndex((x) => x.switches[col.sw] === b.key) === i ? [{ cut: c, n: i + 1, y: level(b) }] : []; });

  return (
    <div className="map">
      <div className="map-tools">
        {folds && <button onClick={() => { setUnfolded(!open); pane.current?.scrollTo({ top: 0 }); }} aria-expanded={open} data-testid="unfold">{open ? "Fold" : `All ${most}`}</button>}
        <button className="quiet" onClick={() => setZoom(Math.max(1, zoom / 1.6))} disabled={zoom <= 1} aria-label="Zoom out" title="Zoom out"><Icon name="minus" size={12} /></button>
        <button className="quiet" onClick={() => setZoom(Math.min(6.6, zoom * 1.6))} disabled={zoom > 6} aria-label="Zoom in" title="Zoom in" data-testid="zoom-in"><Icon name="plus" size={12} /></button>
        <span title="Every way through the options in this file" data-testid="films">{films.toLocaleString("en")} cuts</span>
      </div>
      <div className="map-box" ref={box}>
        <div className="map-pane" ref={pane} onScroll={(e) => setScroll({ x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop })} onWheel={() => { touched.current = performance.now(); setHover(null); }} data-testid="map-pane">
        {size.w > 0 && (
          <div className="map-sheet" style={{ width, height }}>
          <svg width={width} height={height} role="group" aria-label="Branching cut map">
            <path className="wire" d={wired.all} />
            <path className="wire on" d={wired.live} />
            <circle className="joint" cx="4" cy={mid} r="2.6" /><circle className="joint" cx={width - 4} cy={mid} r="2.6" />
            {keys.map((k) => { const at = glyphs(String(k.n), LEFT - 22, k.y - 6.75, 2.7); return (
              <g key={k.cut.id} className={`lane${s.cut?.id === k.cut.id ? " on" : ""}`} onClick={() => room.playCut(k.cut)}><rect x={LEFT - 24} y={k.y - 11} width="18" height="22" /><path className="dots" d={at.d} strokeWidth="2.2" /></g>
            ); })}
            {cols.flatMap((c) => c.bars).map((b) => <Option key={`${b.sw}/${b.key}`} bar={b} over={over === b} still={thumbs.get(`${b.sw}/${b.key}`)} does={does} />)}
            {cols.map((c) => c.more > 0 && (
              <g key={c.sw} className="more" role="button" tabIndex={0} aria-label={`Show ${c.more} more in ${c.label}`} data-testid={`more-${c.sw}`} onClick={() => setUnfolded(true)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setUnfolded(true); } }}>
                <rect x={c.x0} y={c.moreY - 10} width={36} height={20} rx="10" /><text x={c.x0 + 18} y={c.moreY + 4} textAnchor="middle">+{c.more}</text>
              </g>
            ))}
            {marks.overlays.map((o) => <rect key={o.id} className="roll" x={o.x} y={o.y} width={o.w} height="1" />)}
            {marks.notes.map((n) => <circle key={n.id} className="note" cx={n.x} cy={n.y - 4} r="2.2" />)}
          </svg>
          <div className="past" ref={past}><div ref={sheet}><svg width={width} height={height} aria-hidden="true">{wired.passed.map((d, i) => <path key={i} className="dots" d={d} strokeWidth="1.9" />)}</svg></div></div>
          <div className="head" ref={head}><i style={{ top: TOP - 10 }} /><b ref={bead} /></div>
          </div>
        )}
        </div>
        {size.w > 0 && cols.map((c) => (
          <div key={c.sw} className="axis" style={{ left: c.x0 - scroll.x, visibility: c.x0 - scroll.x < 0 || c.x0 - scroll.x > size.w - 40 ? "hidden" : "visible" }}>
            <span>{c.label}</span>
            {c.killed.length > 0 && <button onClick={() => setTray(tray === c.sw ? null : c.sw)} aria-expanded={tray === c.sw} data-testid={`tray-${c.sw}`}>{c.killed.length} killed</button>}
            {tray === c.sw && c.killed.length > 0 && <div className="card">{c.killed.map((k) => <div className="killed" key={k.key}><div><b>{k.label}</b>{k.reason && <p>{k.reason}</p>}</div><button className="link" onClick={() => { room.verdict(c.sw, k.key, null); setTray(null); }}>Bring back</button></div>)}</div>}
          </div>
        ))}
        {over && <BranchCard bar={over} slot={cols.find((c) => c.sw === over.sw)!.label} x={over.x - over.tw - 6 - scroll.x} y={over.y - scroll.y} W={size.w} H={tall + AXIS} plan={plan} onEnter={() => clearTimeout(timer.current)} onLeave={leave} />}
      </div>
    </div>
  );
});

interface Does { enter: (b: Bar) => void; leave: () => void; point: (b: Bar) => void; press: (b: Bar, el: SVGGElement, x: number) => void }
const alike = (a: Bar, b: Bar) => (Object.keys(a) as (keyof Bar)[]).every((k) => a[k] === b[k]);
/** One option. A switch redraws the two that trade places and leaves the others alone. */
const Option = memo(function Option({ bar: b, over, still, does }: { bar: Bar; over: boolean; still?: string; does: RefObject<Does> }) {
  return (
    <g className={`bar${b.active ? " on" : ""}${over ? " over" : ""}`} role="button" tabIndex={0} aria-pressed={b.active} aria-label={`${b.label}, ${b.d.toFixed(1)} seconds`} data-testid={`branch-${b.sw}-${b.key}`}
      onMouseEnter={() => does.current.enter(b)} onMouseLeave={() => does.current.leave()} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) does.current.point(b); }} onBlur={() => does.current.leave()}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); room.branch(b.sw, b.key); } }}
      onClick={(e) => does.current.press(b, e.currentTarget, e.clientX)}>
      <rect className="hit" x={b.x - b.tw - 10} y={b.y - 6} width={b.w + b.tw + 14} height={b.h + 12} />
      <path className="dots" d={b.wave} transform={`translate(0 ${b.y})`} strokeWidth="1.9" />
      {still ? <image href={still} x={b.x - b.tw - 6} y={b.y} width={b.tw} height={b.h} preserveAspectRatio="xMidYMid slice" clipPath="inset(0 round 4px)" /> : <rect className="body" x={b.x - b.tw - 6} y={b.y} width={b.tw} height={b.h} rx="4" />}
      {(b.verdict || isNew(b.origin)) && <text className={`tag ${b.verdict ?? ""}`} x={b.x - b.tw - 6} y={b.y - 3}>{b.verdict ?? "NEW"}</text>}
    </g>
  );
}, (a, b) => a.over === b.over && a.still === b.still && alike(a.bar, b.bar));

function BranchCard({ bar, slot, x, y, W, H, plan, onEnter, onLeave }: { bar: Bar; slot: string; x: number; y: number; W: number; H: number; plan: Plan; onEnter: () => void; onLeave: () => void }) {
  const { g, live } = useRoom("g", "live"), to = useMemo(() => resolve(g, { ...live, [bar.sw]: bar.key }), [g, live, bar.sw, bar.key]);
  // Killing asks first, since the branch leaves the map. The other two are marked at once and may get a reason after.
  const [ask, setAsk] = useState<Verdict | null>(null), [why, setWhy] = useState("");
  useEffect(() => { setAsk(null); setWhy(""); }, [bar.sw, bar.key]);
  const mark = (tag: Verdict) => {
    if (bar.verdict === tag) { room.verdict(bar.sw, bar.key, null); setAsk(null); return; }
    setWhy(""); setAsk(tag);
    if (tag !== "KILL") room.verdict(bar.sw, bar.key, tag);
  };
  return (
    <div className="card branch-card" style={{ left: Math.max(0, Math.min(x, W - 292)), bottom: H - y + 10 }} onMouseEnter={onEnter} onMouseLeave={() => { if (ask !== "KILL" && !why) onLeave(); }} data-testid="branch-card">
      <p className="card-slot">{slot}</p>
      <p className="card-title">{bar.label}<span className="num">{bar.active ? `${bar.d.toFixed(1)}s, live` : signed(to.duration - plan.duration)}</span></p>
      {bar.note && <p className="bet">{bar.note}</p>}
      {!bar.active && <DiffLines g={g} from={plan} to={to} slot />}
      {bar.verdict && bar.reason && !ask && <p className="reason"><em className={`tag ${bar.verdict}`}>{bar.verdict}</em>{bar.reason}</p>}
      {ask !== "KILL" && (
        <div className="verdicts">
          <button className={bar.verdict === "FIRE" ? "on FIRE" : ""} aria-pressed={bar.verdict === "FIRE"} onClick={() => mark("FIRE")} data-testid="fire">Fire</button>
          <button className={bar.verdict === "KEEP" ? "on" : ""} aria-pressed={bar.verdict === "KEEP"} onClick={() => mark("KEEP")} data-testid="keep">Keep</button>
          <button className={bar.verdict === "KILL" ? "on" : ""} aria-pressed={bar.verdict === "KILL"} onClick={() => mark("KILL")} data-testid="kill">Kill</button>
        </div>
      )}
      {ask && (
        <form className="why" onSubmit={(e) => { e.preventDefault(); room.verdict(bar.sw, bar.key, ask, why.trim()); setAsk(null); setWhy(""); }}>
          <input autoFocus={ask === "KILL"} value={why} placeholder={ask === "KILL" ? "Why? (optional)" : "Add a reason (optional)"} aria-label="Reason" onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setAsk(null); setWhy(""); } }} data-testid="why" />
          <button type="submit">{ask === "KILL" ? "Kill it" : "Save"}</button>
        </form>
      )}
    </div>
  );
}
