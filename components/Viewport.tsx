"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { CardFrame } from "@/lib/player/player.ts";
import { room, useRoom } from "@/lib/store.ts";

/** Runs inside the sandboxed frame: draws whenever it is told the time. */
const BRIDGE = `<script>addEventListener("message",e=>{const m=e.data;if(m&&m.altcuts&&window.renderFrame)try{window.renderFrame(m.t,m.duration,m.params)}catch{}})</script>`;

/** The bundled film's first frame. It is in the page before any script runs, and gives way to the real picture. */
export const Poster = () => <img className="poster" src="/samples/default/poster.jpg" alt="" fetchPriority="high" decoding="sync" />;

/** One picture: the main deck, the B-roll deck, and the film's own live graphics on top. */
export const Viewport = memo(function Viewport({ index, canvas = false }: { index: number; canvas?: boolean }) {
  const main = useRef<HTMLDivElement>(null), broll = useRef<HTMLDivElement>(null), frames = useRef(new Map<string, HTMLIFrameElement>()), drawn = useRef(new Map<string, string>());
  const { cards, sample, started, cut, cuts, busy } = useRoom("cards", "sample", "started", "cut", "cuts", "busy"), [drawing, setDrawing] = useState(false);

  // Each graphic is a page of its own, and the picture does not wait for it. It is opened when the film gets to it, or
  // once nobody has changed the view for a moment.
  const pages = useMemo(() => cards.map((c) => ({ id: c.id, html: c.html + BRIDGE })), [cards]);
  useEffect(() => { const calm = setTimeout(() => setDrawing(true), 250); return () => clearTimeout(calm); }, []);

  useEffect(() => {
    const d = room.director!, off = d.mount(index, main.current!, broll.current!, canvas);
    d.players[index]!.onCards = (now: CardFrame[]) => {
      if (now.length) setDrawing(true);
      for (const [id, el] of frames.current) {
        const c = now.find((x) => x.asset === id);
        // Standing still, a graphic has nothing new to draw.
        const at = c ? `${c.id} ${c.t}` : "";
        if (c && drawn.current.get(id) !== at) el.contentWindow?.postMessage({ altcuts: 1, t: c.t, duration: c.duration, params: c.params }, "*");
        drawn.current.set(id, at);
        if (el.dataset.on !== String(!!c)) { el.dataset.on = String(!!c); el.style.visibility = c ? "visible" : "hidden"; }
      }
    };
    return off;
  }, [index, canvas]);

  return (
    <div className="viewport">
      <div className="deck" ref={main} />
      <div className="deck" ref={broll} style={{ visibility: "hidden" }} />
      {drawing && pages.map((c) => (
        <iframe key={c.id} title="Live graphic" tabIndex={-1} aria-hidden="true" sandbox="allow-scripts" srcDoc={c.html} style={{ visibility: "hidden" }} onLoad={() => drawn.current.delete(c.id)}
          ref={(el) => { if (el) frames.current.set(c.id, el); else frames.current.delete(c.id); }} />
      ))}
      {index === 0 && sample && !started && cut && cut.id === cuts[0].id && <Poster />}
      {busy && <div className="boot-bar"><i /></div>}
    </div>
  );
});
