"use client";
import { useEffect, useRef } from "react";
import { room } from "@/lib/store.ts";

/** Steps a second for things that creep along. A playhead that covers 30 pixels a second gains nothing from more. */
export const STEPS = 30;
/** Pixels a second above which those steps would show. Whoever moves faster asks for every beat. */
export const CREEP = 60;

/**
 * Follow the film time without re-rendering. All followers step together, so most frames have nothing to draw
 * and a press does not queue behind them. While the film stands still `fn` runs once and then rests.
 * A jump, a new cut and a pause are answered on the very next frame. Return true to be called on every beat.
 */
export function useTick(fn: (t: number, playing: boolean) => boolean | void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    let last: { fn: typeof fn; step: number; playing: boolean; more: boolean } | null = null;
    return room.director!.onTick((t, playing, beat) => {
      const now = latest.current, step = playing ? Math.floor(t * STEPS) : t;
      if (last && last.fn === now && last.playing === playing) {
        const moved = Math.abs(step - last.step);
        if (!moved && !last.more) return;
        if (!beat && moved <= (playing ? 1 : 0)) return;
      }
      last = { fn: now, step, playing, more: !!now(t, playing) };
    });
  }, []);
}
