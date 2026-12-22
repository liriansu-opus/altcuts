"use client";
/**
 * Every option of every slot, drawn once. The bright line is what plays now,
 * the quiet ones are alive and one click away. Bars are to scale, so a shorter
 * option is visibly shorter. A slot with more options than fit folds the rest
 * behind "+3 more"; unfolded, the map scrolls and keeps its rows readable.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { signed } from "@/lib/cut/align.ts";
import { KEY, commentsOf, optionsOf, slotsOf, verdictOf } from "@/lib/cut/meta.ts";
import { resolve } from "@/lib/cut/resolve.ts";
import type { Graph, Plan, Switches, Verdict } from "@/lib/cut/types.ts";
import { PEAK_RATE } from "@/lib/player/media.ts";
import { labelOf, placeOf, possible, room, useRoom } from "@/lib/store.ts";
import { DiffLines } from "./CutCard.tsx";
import { Icon } from "./icons.tsx";
import { useTick } from "./useTick.ts";

interface Bar { sw: string; key: string; label: string; short: string; note: string; x: number; y: number; w: number; h: number; tw: number; d: number; wave: string; verdict: Verdict | null; reason: string; active: boolean; trunk: boolean; origin: string }
interface Col { sw: string; label: string; x0: number; x1: number; from: number; to: number; bars: Bar[]; scrolls: boolean; more: number; moreY: number; killed: { key: string; label: string; reason?: string }[] }

const TOP = 22, FOOT = 18, GAP = 24, ROW = 31, OPEN_ROW = 40, NARROWEST = 108;

let ruler: CanvasRenderingContext2D | null = null;
const widthOf = (t: string) => { if (!ruler) { ruler = document.createElement("canvas").getContext("2d")!; ruler.font = '500 11.5px "Instrument Sans Variable", system-ui, sans-serif'; } return ruler.measureText(t).width; };
const fit = (t: string, room: number) => {
  if (widthOf(t) <= room) return t;
  let n = t.length;
  while (n > 1 && widthOf(`${t.slice(0, n)}\u2026`) > room) n--;
  return `${t.slice(0, n).trimEnd()}\u2026`;
};
const isNew = (origin: string) => origin === "ai" || origin === "local-composer";

function useOptions(g: Graph) {
  return useMemo(() => new Map(slotsOf(g).flatMap((s) => optionsOf(g, s.switch).map((o) => {
    const p = resolve(g, { [s.switch]: o.optionKey! }), w = p.switches.find((x) => x.id === s.switch);
    const segs = w ? p.segments.filter((x) => x.start >= w.start - 1e-6 && x.end <= w.end + 1e-6).map((x) => ({ at: x.start - w.start, len: x.end - x.start, asset: x.sound?.asset ?? null, in: x.sound?.in ?? 0 })) : [];
    return [`${s.switch}/${o.optionKey}`, { d: w ? w.end - w.start : 0, segs }] as const;
  }))), [g]);
}

function layout(g: Graph, live: Switches, sizes: ReturnType<typeof useOptions>, W: number, H: number, open: boolean, zoom: number) {
  const slots = slotsOf(g), size = (sw: string, key: string) => sizes.get(`${sw}/${key}`)!, space = H - TOP - FOOT, cap = Math.max(2, Math.floor(space / ROW));
  const alive = slots.map((s) => optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag !== "KILL" || live[s.switch] === o.optionKey));
  // Folded, a slot keeps what plays now, then what someone marked, then the oldest.
  const rank = (sw: string, o: (typeof alive)[0][0]) => (live[sw] === o.optionKey ? 0 : { FIRE: 1, KEEP: 2, KILL: 4 }[verdictOf(o.meta)?.tag as Verdict] ?? 3);
  const shown = slots.map((s, i) => {
    if (open || alive[i].length <= cap) return alive[i];
    const best = new Set([...alive[i]].sort((a, b) => rank(s.switch, a) - rank(s.switch, b)).slice(0, cap - 1));
    return alive[i].filter((o) => best.has(o));
  });
  const longest = slots.map((s, i) => Math.max(0.5, ...alive[i].map((o) => size(s.switch, o.optionKey!).d))), thumb = slots.map((s) => (s.trunk ? 36 : 56));
  const widths = (pps: number) => slots.map((_, i) => Math.max(NARROWEST, thumb[i] + 4 + longest[i] * pps)), sum = (a: number[]) => a.reduce((x, y) => x + y, 0), free = W - GAP * (slots.length + 1);
  let lo = 0, hi = 2000;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (sum(widths(m)) > free) hi = m; else lo = m; }
  const pps = Math.max(0.2, lo) * zoom, wide = widths(pps), full = Math.max(W, Math.ceil(sum(wide) + GAP * (slots.length + 1)));
  const rows = Math.max(1, ...shown.map((l) => l.length)), tall = open ? Math.max(H, TOP + rows * OPEN_ROW + FOOT) : H, mid = (TOP + H - FOOT) / 2;
  let x = GAP;
  const cols = slots.map((s, i): Col => {
    const list = shown[i], more = alive[i].length - list.length, n = list.length + (more ? 1 : 0), over = n * OPEN_ROW > space && open;
    const step = over ? OPEN_ROW : Math.min(s.trunk ? 38 : 58, space / n), h = Math.max(9, Math.min(s.trunk ? 20 : 32, step - 17)), top = over ? TOP + OPEN_ROW / 2 : mid - ((n - 1) / 2) * step;
    const x0 = x, x1 = x + wide[i];
    x = x1 + GAP;
    const bars = list.map((o, k): Bar => {
      const { d, segs } = size(s.switch, o.optionKey!), tw = Math.min(thumb[i], (h * 16) / 9), bx = Math.round(x0 + tw + 4), y = top + k * step - h / 2 + 6, v = verdictOf(o.meta), origin = String(o.meta[KEY.origin] ?? ""), label = labelOf(o.meta, o.optionKey!);
      let wave = "";
      for (const seg of segs) {
        const peaks = seg.asset ? room.media.get(seg.asset)?.peaks : null;
        for (let px = Math.ceil((seg.at * pps) / 2) * 2; px < (seg.at + seg.len) * pps - 0.5; px += 2) {
          const t = seg.in + px / pps - seg.at, a = peaks ? Math.max(0.06, peaks[Math.min(peaks.length - 1, Math.floor(t * PEAK_RATE))]) : 0.06;
          wave += `M${(bx + px + 0.5).toFixed(1)} ${(h / 2 - (a * h) / 2.3).toFixed(1)}v${((a * h * 2) / 2.3).toFixed(1)}`;
        }
      }
      return { sw: s.switch, key: o.optionKey!, label, short: fit(label, wide[i] + 6 - (v || isNew(origin) ? 36 : 0)), note: String(o.meta[KEY.note] ?? ""), x: bx, y, w: Math.max(3, d * pps), h, tw, d, wave, verdict: v?.tag ?? null, reason: v?.reason ?? "", active: live[s.switch] === o.optionKey, trunk: !!s.trunk, origin };
    });
    const killed = optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag === "KILL").map((o) => ({ key: o.optionKey!, label: labelOf(o.meta, o.optionKey!), reason: verdictOf(o.meta)?.reason }));
    return { sw: s.switch, label: s.label, x0, x1, from: x0 - GAP / 2 - 2, to: x1 + GAP / 2 - 2, bars, scrolls: over, more, moreY: top + list.length * step + 6, killed };
  });
  return { cols, mid: mid + 6, width: full, height: tall, folds: alive.some((l) => l.length > cap), most: Math.max(0, ...alive.map((l) => l.length)) };
}
/** Only the column that is too long scrolls. The trunk and the other columns stay where they can be seen. */
const follow = (cols: Col[], down: number) => (down ? cols.map((c) => (c.scrolls ? c : { ...c, moreY: c.moreY + down, bars: c.bars.map((b) => ({ ...b, y: b.y + down })) })) : cols);
const route = (c: Col, b: Bar, mid: number) => {
  const y = b.y + b.h / 2, a = b.x - b.tw - 4, k = Math.min(10, (a - c.from) * 0.7);
  return `M${c.from} ${mid}C${c.from + k} ${mid} ${a - k} ${y} ${a} ${y}M${b.x + b.w} ${y}H${c.x1}C${c.x1 + k} ${y} ${c.to - k} ${mid} ${c.to} ${mid}`;
};

export function CutMap() {
  const s = useRoom(), { g, live, plan, thumbs } = s, box = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const [unfolded, setUnfolded] = useState(false), [zoom, setZoom] = useState(1), pane = useRef<HTMLDivElement>(null), [scroll, setScroll] = useState({ x: 0, y: 0 });
  const sizes = useOptions(g), { cols: still, mid: middle, width, height, folds, most } = useMemo(() => layout(g, live, sizes, Math.max(300, size.w), Math.max(120, size.h), unfolded, zoom), [g, live, sizes, size, unfolded, zoom, s.arrived]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = unfolded && folds, down = open ? scroll.y : 0, mid = middle + down, cols = useMemo(() => follow(still, down), [still, down]);
  const active = useMemo(() => new Map(cols.flatMap((c) => c.bars.filter((b) => b.active).map((b) => [c.sw, b] as const))), [cols]);
  const marks = useMemo(() => {
    const at = (t: number) => { const w = plan.switches.find((x) => t >= x.start - 1e-6 && t < x.end), b = w && active.get(w.id); return w && b ? { x: b.x + ((t - w.start) / Math.max(0.01, w.end - w.start)) * b.w, b } : null; };
    return {
      notes: commentsOf(g).filter((c) => !c.resolved).flatMap((c) => { const t = placeOf(plan, c), m = t === null ? null : at(t); return m ? [{ id: c.id, x: m.x, y: m.b.y }] : []; }),
      overlays: plan.overlays.flatMap((o) => { const a = at(o.start), z = at(o.end - 0.01); return a && z ? [{ id: o.id, x: a.x, w: Math.max(3, (z.b === a.b ? z.x : a.b.x + a.b.w) - a.x), y: a.b.y + a.b.h + 3 }] : []; }),
    };
  }, [g, plan, active]);

  // The playhead rides the live route. Between slots it glides instead of jumping.
  const head = useRef<SVGGElement>(null), dot = useRef<SVGCircleElement>(null), pos = useRef({ x: 0, y: 0 });
  const touched = useRef(0);
  useTick((t, playing) => {
    const w = plan.switches.find((x) => t < x.end - 1e-4) ?? plan.switches.at(-1), b = w && active.get(w.id);
    if (!w || !b || !head.current || !dot.current) return;
    const el = pane.current!;
    const x = b.x + (Math.min(1, Math.max(0, (t - w.start) / Math.max(0.01, w.end - w.start)))) * b.w, y = b.y + b.h / 2, p = pos.current;
    p.x += (x - p.x) * 0.38; p.y += (y - p.y) * 0.38;
    if (Math.abs(x - p.x) < 0.05) p.x = x;
    head.current.setAttribute("transform", `translate(${p.x.toFixed(2)} 0)`);
    dot.current.setAttribute("cy", p.y.toFixed(2));
    // Zoomed in, the map turns the page when the playhead reaches the edge.
    if (playing && width > size.w && performance.now() - touched.current > 2500 && (p.x < el.scrollLeft + 8 || p.x > el.scrollLeft + size.w - 24)) { touched.current = performance.now() - 1500; el.scrollTo({ left: Math.max(0, p.x - 60), behavior: "smooth" }); }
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
  const films = possible(g), all = slotsOf(g).reduce((n, x) => n * Math.max(1, optionsOf(g, x.switch).length), 1);

  return (
    <div className="map">
      <div className="map-head"><p><b>{films.toLocaleString("en")} possible films</b>{films < all ? ` still alive out of ${all.toLocaleString("en")}` : " in this file, all of them live"}</p>
        <div className="map-tools">
          {folds && <button onClick={() => { setUnfolded(!open); pane.current?.scrollTo({ top: 0 }); }} aria-expanded={open} data-testid="unfold">{open ? "Fold" : `Show all ${most}`}</button>}
          <button onClick={() => setZoom(Math.max(1, zoom / 1.6))} disabled={zoom <= 1} aria-label="Zoom out" title="Zoom out"><Icon name="minus" size={14} /></button>
          <button onClick={() => setZoom(Math.min(6.6, zoom * 1.6))} disabled={zoom > 6} aria-label="Zoom in" title="Zoom in" data-testid="zoom-in"><Icon name="plus" size={14} /></button>
        </div>
      </div>
      <div className="map-box" ref={box}>
        <div className="map-pane" ref={pane} onScroll={(e) => setScroll({ x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop })} onWheel={() => { touched.current = performance.now(); setHover(null); }} data-testid="map-pane">
        {size.w > 0 && <div className="slots" style={{ width }}>{cols.map((c) => <span key={c.sw} style={{ left: c.x0, maxWidth: c.x1 - c.x0 }}>{c.label}</span>)}</div>}
        {size.w > 0 && (
          <svg width={width} height={height} role="group" aria-label="Branching cut map">
            <path className="wire" d={cols.flatMap((c) => c.bars.filter((b) => !b.active).map((b) => route(c, b, mid))).join("")} />
            <path className="wire on" d={`M0 ${mid}H${cols[0]?.from ?? 0}${cols.map((c) => { const b = active.get(c.sw); return b ? route(c, b, mid) : ""; }).join("")}M${cols.at(-1)?.to ?? 0} ${mid}H${width}`} />
            {cols.map((c) => <circle key={c.sw} className="joint" cx={c.from} cy={mid} r="2.5" />)}
            {cols.flatMap((c) => c.bars).map((b) => (
              <g key={`${b.sw}/${b.key}`} className={`bar${b.active ? " on" : ""}${over === b ? " over" : ""}`} role="button" tabIndex={0} aria-pressed={b.active} aria-label={`${b.label}, ${b.d.toFixed(1)} seconds`} data-testid={`branch-${b.sw}-${b.key}`}
                onMouseEnter={() => enter(b)} onMouseLeave={leave} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setHover(b); }} onBlur={leave}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); room.branch(b.sw, b.key); } }}
                onClick={(e) => {
                  if (!b.active) { room.branch(b.sw, b.key); return; }
                  const w = plan.switches.find((x) => x.id === b.sw), r = e.currentTarget.ownerSVGElement!.getBoundingClientRect(), k = (e.clientX - r.left - b.x) / b.w;
                  if (w) room.seek(w.start + Math.min(0.99, Math.max(0, k)) * (w.end - w.start));
                }}>
                <rect className="hit" x={b.x - b.tw - 6} y={b.y - 14} width={b.w + b.tw + 10} height={b.h + 18} />
                <rect className="body" x={b.x} y={b.y} width={b.w} height={b.h} rx="3" />
                <path className="wave" d={b.wave} transform={`translate(0 ${b.y})`} />
                {thumbs.get(`${b.sw}/${b.key}`) ? <image href={thumbs.get(`${b.sw}/${b.key}`)} x={b.x - b.tw - 3} y={b.y} width={b.tw} height={b.h} preserveAspectRatio="xMidYMid slice" clipPath="inset(0 round 3px)" /> : <rect className="body" x={b.x - b.tw - 3} y={b.y} width={b.tw} height={b.h} rx="3" />}
                <text x={b.x - b.tw - 3} y={b.y - 4}>{b.short}{b.verdict && <tspan dx="6" className={`tag ${b.verdict}`}>{b.verdict}</tspan>}{!b.verdict && isNew(b.origin) && <tspan dx="6" className="tag">NEW</tspan>}</text>
              </g>
            ))}
            {cols.map((c) => c.more > 0 && (
              <g key={c.sw} className="more" role="button" tabIndex={0} aria-label={`Show ${c.more} more in ${c.label}`} data-testid={`more-${c.sw}`} onClick={() => setUnfolded(true)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setUnfolded(true); } }}>
                <rect x={c.x0 - 2} y={c.moreY - 13} width={76} height={20} rx="4" /><text x={c.x0 + 6} y={c.moreY + 1}>+{c.more} more</text>
              </g>
            ))}
            {marks.overlays.map((o) => <rect key={o.id} className="roll" x={o.x} y={o.y} width={o.w} height="2" rx="1" />)}
            {marks.notes.map((n) => <circle key={n.id} className="note" cx={n.x} cy={n.y} r="3" />)}
            <g ref={head} className="head"><line y1={TOP - 2} y2={height - FOOT + 6} /><circle ref={dot} r="4" /></g>
          </svg>
        )}
        </div>
        {cols.map((c) => c.killed.length > 0 && (
          <div key={c.sw} className="tray" style={{ left: c.x0 - scroll.x, visibility: c.x0 - scroll.x < 0 || c.x0 - scroll.x > size.w - 60 ? "hidden" : "visible" }}>
            <button onClick={() => setTray(tray === c.sw ? null : c.sw)} aria-expanded={tray === c.sw} data-testid={`tray-${c.sw}`}>{c.killed.length} killed</button>
            {tray === c.sw && <div className="card">{c.killed.map((k) => <div className="killed" key={k.key}><div><b>{k.label}</b>{k.reason && <p>{k.reason}</p>}</div><button className="link" onClick={() => { room.verdict(c.sw, k.key, null); setTray(null); }}>Bring back</button></div>)}</div>}
          </div>
        ))}
        {over && <BranchCard bar={over} x={over.x - over.tw - 4 - scroll.x} y={over.y - scroll.y} W={size.w} H={size.h} plan={plan} onEnter={() => clearTimeout(timer.current)} onLeave={leave} />}
      </div>
    </div>
  );
}

function BranchCard({ bar, x, y, W, H, plan, onEnter, onLeave }: { bar: Bar; x: number; y: number; W: number; H: number; plan: Plan; onEnter: () => void; onLeave: () => void }) {
  const { g, live } = useRoom(), to = useMemo(() => resolve(g, { ...live, [bar.sw]: bar.key }), [g, live, bar.sw, bar.key]);
  // Killing asks first, since the branch leaves the map. The other two are marked at once and may get a reason after.
  const [ask, setAsk] = useState<Verdict | null>(null), [why, setWhy] = useState("");
  useEffect(() => { setAsk(null); setWhy(""); }, [bar.sw, bar.key]);
  const mark = (tag: Verdict) => {
    if (bar.verdict === tag) { room.verdict(bar.sw, bar.key, null); setAsk(null); return; }
    setWhy(""); setAsk(tag);
    if (tag !== "KILL") room.verdict(bar.sw, bar.key, tag);
  };
  return (
    <div className="card branch-card" style={{ left: Math.max(0, Math.min(x, W - 312)), bottom: H - y + 15 }} onMouseEnter={onEnter} onMouseLeave={() => { if (ask !== "KILL" && !why) onLeave(); }} data-testid="branch-card">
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
