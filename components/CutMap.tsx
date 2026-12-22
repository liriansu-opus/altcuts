"use client";
/**
 * Every option of every slot, drawn once. The bright line is what plays now,
 * the quiet ones are alive and one click away. Bars are to scale, so a shorter
 * option is visibly shorter.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { signed } from "@/lib/cut/align.ts";
import { KEY, commentsOf, optionsOf, slotsOf, verdictOf } from "@/lib/cut/meta.ts";
import { resolve } from "@/lib/cut/resolve.ts";
import type { Graph, Plan, Switches, Verdict } from "@/lib/cut/types.ts";
import { PEAK_RATE } from "@/lib/player/media.ts";
import { labelOf, placeOf, possible, room, useRoom } from "@/lib/store.ts";
import { DiffLines } from "./CutCard.tsx";
import { useTick } from "./useTick.ts";

interface Bar { sw: string; key: string; label: string; note: string; x: number; y: number; w: number; h: number; tw: number; d: number; wave: string; verdict: Verdict | null; active: boolean; trunk: boolean; origin: string }
interface Col { sw: string; label: string; x0: number; x1: number; from: number; to: number; bars: Bar[]; killed: { key: string; label: string; reason?: string }[] }

const TOP = 22, FOOT = 18, GAP = 24;

function useOptions(g: Graph) {
  return useMemo(() => new Map(slotsOf(g).flatMap((s) => optionsOf(g, s.switch).map((o) => {
    const p = resolve(g, { [s.switch]: o.optionKey! }), w = p.switches.find((x) => x.id === s.switch);
    const segs = w ? p.segments.filter((x) => x.start >= w.start - 1e-6 && x.end <= w.end + 1e-6).map((x) => ({ at: x.start - w.start, len: x.end - x.start, asset: x.sound?.asset ?? null, in: x.sound?.in ?? 0 })) : [];
    return [`${s.switch}/${o.optionKey}`, { d: w ? w.end - w.start : 0, segs }] as const;
  }))), [g]);
}

function layout(g: Graph, live: Switches, sizes: ReturnType<typeof useOptions>, W: number, H: number): { cols: Col[]; mid: number } {
  const slots = slotsOf(g), size = (sw: string, key: string) => sizes.get(`${sw}/${key}`)!;
  const shown = slots.map((s) => optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag !== "KILL" || live[s.switch] === o.optionKey));
  const longest = slots.map((s, i) => Math.max(0.5, ...shown[i].map((o) => size(s.switch, o.optionKey!).d)));
  const thumb = slots.map((s) => (s.trunk ? 36 : 56)), mid = (TOP + H - FOOT) / 2;
  const pps = Math.max(1, (W - GAP * (slots.length + 1) - thumb.reduce((a, b) => a + b + 4, 0)) / longest.reduce((a, b) => a + b, 0));
  let x = GAP;
  const cols = slots.map((s, i): Col => {
    const list = shown[i], n = list.length, step = Math.min(s.trunk ? 38 : 58, (H - TOP - FOOT) / n), h = Math.max(6, Math.min(s.trunk ? 20 : 32, step - 17));
    const x0 = x, x1 = x + thumb[i] + 4 + longest[i] * pps;
    x = x1 + GAP;
    const bars = list.map((o, k): Bar => {
      const { d, segs } = size(s.switch, o.optionKey!), tw = Math.min(thumb[i], (h * 16) / 9), bx = Math.round(x0 + tw + 4), y = mid + (k - (n - 1) / 2) * step - h / 2 + 6;
      let wave = "";
      for (const seg of segs) {
        const peaks = seg.asset ? room.media.get(seg.asset)?.peaks : null;
        for (let px = Math.ceil((seg.at * pps) / 2) * 2; px < (seg.at + seg.len) * pps - 0.5; px += 2) {
          const t = seg.in + px / pps - seg.at, a = peaks ? Math.max(0.06, peaks[Math.min(peaks.length - 1, Math.floor(t * PEAK_RATE))]) : 0.06;
          wave += `M${(bx + px + 0.5).toFixed(1)} ${(y + h / 2 - (a * h) / 2.3).toFixed(1)}v${((a * h * 2) / 2.3).toFixed(1)}`;
        }
      }
      return { sw: s.switch, key: o.optionKey!, label: labelOf(o.meta, o.optionKey!), note: String(o.meta[KEY.note] ?? ""), x: bx, y, w: Math.max(3, d * pps), h, tw, d, wave, verdict: verdictOf(o.meta)?.tag ?? null, active: live[s.switch] === o.optionKey, trunk: !!s.trunk, origin: String(o.meta[KEY.origin] ?? "") };
    });
    const killed = optionsOf(g, s.switch).filter((o) => verdictOf(o.meta)?.tag === "KILL").map((o) => ({ key: o.optionKey!, label: labelOf(o.meta, o.optionKey!), reason: verdictOf(o.meta)?.reason }));
    return { sw: s.switch, label: s.label, x0, x1, from: x0 - GAP / 2 - 2, to: x1 + GAP / 2 - 2, bars, killed };
  });
  return { cols, mid: mid + 6 };
}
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
  const sizes = useOptions(g), { cols, mid } = useMemo(() => layout(g, live, sizes, Math.max(300, size.w), Math.max(120, size.h)), [g, live, sizes, size]);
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
  useTick((t) => {
    const w = plan.switches.find((x) => t < x.end - 1e-4) ?? plan.switches.at(-1), b = w && active.get(w.id);
    if (!w || !b || !head.current || !dot.current) return;
    const x = b.x + (Math.min(1, Math.max(0, (t - w.start) / Math.max(0.01, w.end - w.start)))) * b.w, y = b.y + b.h / 2, p = pos.current;
    p.x += (x - p.x) * 0.38; p.y += (y - p.y) * 0.38;
    if (Math.abs(x - p.x) < 0.05) p.x = x;
    head.current.setAttribute("transform", `translate(${p.x.toFixed(2)} 0)`);
    dot.current.setAttribute("cy", p.y.toFixed(2));
  });

  const [hover, setHover] = useState<{ sw: string; key: string } | null>(null), [tray, setTray] = useState<string | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const enter = (b: { sw: string; key: string }) => { clearTimeout(timer.current); timer.current = setTimeout(() => { setHover(b); setTray(null); }, hover ? 40 : 130); };
  const leave = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setHover(null), 180); };
  const over = hover && cols.flatMap((c) => c.bars).find((b) => b.sw === hover.sw && b.key === hover.key);
  const films = possible(g), all = slotsOf(g).reduce((n, x) => n * Math.max(1, optionsOf(g, x.switch).length), 1);

  return (
    <div className="map">
      <p className="map-head"><b>{films.toLocaleString("en")} possible films</b>{films < all ? ` still alive out of ${all.toLocaleString("en")}` : " in this file, all of them live"}</p>
      <div className="map-box" ref={box}>
        {size.w > 0 && (
          <svg width={size.w} height={size.h} role="group" aria-label="Branching cut map">
            <path className="wire" d={cols.flatMap((c) => c.bars.filter((b) => !b.active).map((b) => route(c, b, mid))).join("")} />
            <path className="wire on" d={`M0 ${mid}H${cols[0]?.from ?? 0}${cols.map((c) => { const b = active.get(c.sw); return b ? route(c, b, mid) : ""; }).join("")}M${cols.at(-1)?.to ?? 0} ${mid}H${size.w}`} />
            {cols.map((c) => <circle key={c.sw} className="joint" cx={c.from} cy={mid} r="2.5" />)}
            {cols.map((c) => <text key={c.sw} className="slot" x={c.x0} y="12">{c.label}</text>)}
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
                <path className="wave" d={b.wave} />
                {thumbs.get(`${b.sw}/${b.key}`) ? <image href={thumbs.get(`${b.sw}/${b.key}`)} x={b.x - b.tw - 3} y={b.y} width={b.tw} height={b.h} preserveAspectRatio="xMidYMid slice" clipPath="inset(0 round 3px)" /> : <rect className="body" x={b.x - b.tw - 3} y={b.y} width={b.tw} height={b.h} rx="3" />}
                <text x={b.x - b.tw - 3} y={b.y - 4}>{b.label}{b.verdict && <tspan dx="6" className={`tag ${b.verdict}`}>{b.verdict}</tspan>}{!b.verdict && (b.origin === "ai" || b.origin === "local-composer") && <tspan dx="6" className="tag">NEW</tspan>}</text>
              </g>
            ))}
            {marks.overlays.map((o) => <rect key={o.id} className="roll" x={o.x} y={o.y} width={o.w} height="2" rx="1" />)}
            {marks.notes.map((n) => <circle key={n.id} className="note" cx={n.x} cy={n.y} r="3" />)}
            <g ref={head} className="head"><line y1={TOP - 2} y2={size.h - FOOT + 6} /><circle ref={dot} r="4" /></g>
          </svg>
        )}
        {cols.map((c) => c.killed.length > 0 && (
          <div key={c.sw} className="tray" style={{ left: c.x0 }}>
            <button onClick={() => setTray(tray === c.sw ? null : c.sw)} aria-expanded={tray === c.sw} data-testid={`tray-${c.sw}`}>{c.killed.length} killed</button>
            {tray === c.sw && <div className="card">{c.killed.map((k) => <div className="killed" key={k.key}><div><b>{k.label}</b>{k.reason && <p>{k.reason}</p>}</div><button className="link" onClick={() => { room.verdict(c.sw, k.key, null); setTray(null); }}>Bring back</button></div>)}</div>}
          </div>
        ))}
        {over && <BranchCard bar={over} W={size.w} H={size.h} plan={plan} onEnter={() => clearTimeout(timer.current)} onLeave={leave} />}
      </div>
    </div>
  );
}

function BranchCard({ bar, W, H, plan, onEnter, onLeave }: { bar: Bar; W: number; H: number; plan: Plan; onEnter: () => void; onLeave: () => void }) {
  const { g, live } = useRoom(), [why, setWhy] = useState<string | null>(null), to = useMemo(() => resolve(g, { ...live, [bar.sw]: bar.key }), [g, live, bar.sw, bar.key]);
  useEffect(() => setWhy(null), [bar.sw, bar.key]);
  const mark = (tag: Verdict) => room.verdict(bar.sw, bar.key, bar.verdict === tag ? null : tag);
  return (
    <div className="card branch-card" style={{ left: Math.max(0, Math.min(bar.x - bar.tw - 4, W - 312)), bottom: H - bar.y + 15 }} onMouseEnter={onEnter} onMouseLeave={() => { if (why === null) onLeave(); }}>
      <p className="card-title">{bar.label}<span className="num">{bar.active ? `${bar.d.toFixed(1)}s, live` : signed(to.duration - plan.duration)}</span></p>
      {bar.note && <p className="bet">{bar.note}</p>}
      {!bar.active && <DiffLines g={g} from={plan} to={to} slot />}
      {why === null ? (
        <div className="verdicts">
          <button className={bar.verdict === "FIRE" ? "on FIRE" : ""} onClick={() => mark("FIRE")} data-testid="fire">Fire</button>
          <button className={bar.verdict === "KEEP" ? "on" : ""} onClick={() => mark("KEEP")} data-testid="keep">Keep</button>
          <button className={bar.verdict === "KILL" ? "on" : ""} onClick={() => (bar.verdict === "KILL" ? mark("KILL") : setWhy(""))} data-testid="kill">Kill</button>
        </div>
      ) : (
        <form className="why" onSubmit={(e) => { e.preventDefault(); room.verdict(bar.sw, bar.key, "KILL", why.trim()); setWhy(null); }}>
          <input autoFocus value={why} placeholder="Why? (optional)" onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setWhy(null); } }} data-testid="why" />
          <button type="submit">Kill it</button>
        </form>
      )}
    </div>
  );
}
