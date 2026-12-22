"use client";
import { useEffect, useMemo, useRef } from "react";
import type { CardFrame } from "@/lib/player/player.ts";
import { room, useRoom } from "@/lib/store.ts";

/** Runs inside the sandboxed frame: draws whenever it is told the time. */
const BRIDGE = `<script>addEventListener("message",e=>{const m=e.data;if(m&&m.cutroom&&window.renderFrame)try{window.renderFrame(m.t,m.duration,m.params)}catch{}})</script>`;

/** One picture: the main deck, the B-roll deck, and the film's own live graphics on top. */
export function Viewport({ index }: { index: number }) {
  const main = useRef<HTMLDivElement>(null), broll = useRef<HTMLDivElement>(null), frames = useRef(new Map<string, HTMLIFrameElement>());
  const { g } = useRoom();

  const cards = useMemo(() => [...g.assets.values()].filter((a) => a.kind === "code" && a.blob).map((a) => ({ id: a.id, html: (room.doc.blobText(a.blob!) ?? "") + BRIDGE })), [g.film.id, room.doc]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const d = room.director!, off = d.mount(index, main.current!, broll.current!);
    d.players[index]!.onCards = (now: CardFrame[]) => {
      for (const [id, el] of frames.current) {
        const c = now.find((x) => x.asset === id);
        if (c) el.contentWindow?.postMessage({ cutroom: 1, t: c.t, duration: c.duration, params: c.params }, "*");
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
    </div>
  );
}
