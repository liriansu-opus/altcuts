"use client";
import { useEffect, useMemo, useRef } from "react";
import type { CardFrame } from "@/lib/player/player.ts";
import { room, useRoom } from "@/lib/store.ts";

/** Runs inside the sandboxed frame: draws whenever it is told the time. */
const BRIDGE = `<script>addEventListener("message",e=>{const m=e.data;if(m&&m.altcuts&&window.renderFrame)try{window.renderFrame(m.t,m.duration,m.params)}catch{}})</script>`;

/** The bundled film's first frame. It is in the page before any script runs, and gives way to the real picture. */
export const Poster = () => <img className="poster" src="/samples/default/poster.jpg" alt="" fetchPriority="high" decoding="sync" />;

/** One picture: the main deck, the B-roll deck, and the film's own live graphics on top. */
export function Viewport({ index }: { index: number }) {
  const main = useRef<HTMLDivElement>(null), broll = useRef<HTMLDivElement>(null), frames = useRef(new Map<string, HTMLIFrameElement>());
  const { g, sample, started, cut, cuts } = useRoom();

  const cards = useMemo(() => [...g.assets.values()].filter((a) => a.kind === "code" && a.blob).map((a) => ({ id: a.id, html: (room.doc.blobText(a.blob!) ?? "") + BRIDGE })), [g.film.id, room.doc]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const d = room.director!, off = d.mount(index, main.current!, broll.current!);
    d.players[index]!.onCards = (now: CardFrame[]) => {
      for (const [id, el] of frames.current) {
        const c = now.find((x) => x.asset === id);
        if (c) el.contentWindow?.postMessage({ altcuts: 1, t: c.t, duration: c.duration, params: c.params }, "*");
        if (el.dataset.on !== String(!!c)) { el.dataset.on = String(!!c); el.style.visibility = c ? "visible" : "hidden"; }
      }
    };
    return off;
  }, [index]);

  return (
    <div className="viewport">
      <div className="deck" ref={main} />
      <div className="deck" ref={broll} style={{ visibility: "hidden" }} />
      {cards.map((c) => (
        <iframe key={c.id} title="Live graphic" tabIndex={-1} aria-hidden="true" sandbox="allow-scripts" srcDoc={c.html} style={{ visibility: "hidden" }}
          ref={(el) => { if (el) frames.current.set(c.id, el); else frames.current.delete(c.id); }} />
      ))}
      {index === 0 && sample && !started && cut && cut.id === cuts[0].id && <Poster />}
    </div>
  );
}
