"use client";
/** The keyboard. One key, one move, and none while the room is changing films. */
import type { Room } from "./store.ts";

type Press = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "target" | "preventDefault">;

export function pressKey(room: Room, e: Press) {
  const st = room.state, el = e.target as HTMLElement | null;
  // The film on screen is on its way out while the room is busy. A key must not reach it, nor the one that comes.
  if (st.status !== "ready" || st.busy || e.metaKey || e.ctrlKey || e.altKey || el?.closest?.("input,textarea,select")) return;
  const k = e.key.toLowerCase(), done = () => e.preventDefault();
  if (k >= "1" && k <= "9") { const c = st.cuts[Number(k) - 1]; if (c) { done(); if (st.mode === "grid") room.setMode("stage"); room.playCut(c); } }
  else if (k === " ") { done(); room.toggle(); }
  else if (k === "s") { done(); room.setMode("stage"); }
  else if (k === "g") { done(); room.setMode("grid"); }
  else if (k === "t") { done(); room.openTab("transcript", true); }
  else if (k === "p") { done(); room.openTab("proposals", true); }
  else if (k === "c") { done(); if (st.commenting) { room.startComment(false); room.set({ drawer: false }); } else { room.openTab("comments"); room.startComment(true); } }
  else if (k === "m") { done(); room.mute(!st.muted); }
  else if (k === "escape") { if (st.commenting) room.startComment(false); else if (st.drawer && !st.inspector) room.set({ drawer: false }); else if (st.notice) room.set({ notice: null }); }
  else if (k === "arrowleft" || k === "arrowright") {
    done();
    const t = room.director!.transport.now(), lines = st.plan.lines;
    if (st.mode === "grid") room.seek(t + (k === "arrowleft" ? -2 : 2));
    else room.seek(k === "arrowleft" ? (lines.findLast((l) => l.start < t - 0.6)?.start ?? 0) : (lines.find((l) => l.start > t + 0.05)?.start ?? t));
  }
}
