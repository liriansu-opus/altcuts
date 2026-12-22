"use client";
import { useEffect, useRef } from "react";
import { room } from "@/lib/store.ts";

/** Run `fn` on every animation frame with the current film time, without re-rendering. */
export function useTick(fn: (t: number, playing: boolean) => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => room.director!.onTick((t, p) => latest.current(t, p)), []);
}
