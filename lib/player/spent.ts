"use client";
/**
 * Videos that left the page. Letting go of a decoder can hold up a frame, and the grid has twelve of them, so they
 * go one at a time, once the next view is on screen. Someone who keeps swapping views adds them faster than that,
 * so there is a limit to how many may wait: past it, the oldest go at once. It takes about ten quick
 * swaps to get there.
 */
export const MOST = 48;

export class Spent<T> {
  private list: T[] = [];
  private timer: unknown;
  private free: (one: T) => void;
  private wait: (fn: () => void, ms: number) => unknown;
  constructor(free: (one: T) => void, wait: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms)) { this.free = free; this.wait = wait; }
  get size() { return this.list.length; }
  add(one: T) {
    this.list.push(one);
    while (this.list.length > MOST) this.free(this.list.shift()!);
    this.timer ??= this.wait(this.next, 120);
  }
  private next = () => {
    this.free(this.list.shift()!);
    this.timer = this.list.length ? this.wait(this.next, 30) : undefined;
  };
}
