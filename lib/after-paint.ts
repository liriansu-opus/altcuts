/** Work that nobody has to see yet waits here until the answer to a press is on screen. */
type Work = () => void;

/** Call `fn` right after the next frame is drawn. A hidden tab draws no frames, so there it runs a moment later. */
export function afterPaint(fn: Work) {
  let done = false;
  const go = () => { if (done) return; done = true; clearTimeout(late); fn(); };
  const late = setTimeout(go, 150);
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); go(); }; port2.postMessage(0); });
}
export const painted = () => new Promise<void>((ok) => afterPaint(ok));

/**
 * Work kept in order. It runs after the paint, or at once when someone needs its result:
 * whoever is about to read what this work writes calls `settle` first.
 */
export class Later {
  private list: Work[] = [];
  private asked = false;
  private wait: (fn: Work) => void;
  constructor(wait: (fn: Work) => void = afterPaint) { this.wait = wait; }
  add(fn: Work) {
    this.list.push(fn);
    if (this.asked) return;
    this.asked = true;
    this.wait(() => { this.asked = false; this.settle(); });
  }
  settle() { for (let fn = this.list.shift(); fn; fn = this.list.shift()) fn(); }
}
