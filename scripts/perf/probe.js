/**
 * Runs inside the page, before the app's own scripts. It does two jobs.
 *
 * 1. Keeps the run harmless: storage goes to a scratch database, sound is routed to silence and
 *    downloads and file pickers are swallowed at the last step, so nobody's saved film, ears or disk are touched.
 * 2. Times one interaction at a time, from the browser's own event timestamp to the frame that
 *    carries a change a person could see.
 *
 * It is turned into text and injected, so it must not refer to anything outside itself.
 */
export function probe(scratch) {
  if (window.top !== window || window.__perf) return;

  // ---- harmless ----
  const openDb = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function (name, ...rest) { return openDb.call(this, name + scratch, ...rest); };
  for (const fn of ["getItem", "setItem", "removeItem"]) {
    const own = Storage.prototype[fn];
    Storage.prototype[fn] = function (key, ...rest) { return own.call(this, String(key).startsWith("altcuts.") ? key + scratch : key, ...rest); };
  }
  const connect = AudioNode.prototype.connect, silent = new WeakMap();
  AudioNode.prototype.connect = function (to, ...rest) {
    if (!(to instanceof AudioDestinationNode)) return connect.call(this, to, ...rest);
    let mute = silent.get(to.context);
    if (!mute) { mute = to.context.createGain(); mute.gain.value = 0; connect.call(mute, to); silent.set(to.context, mute); }
    return connect.call(this, mute, ...rest);
  };
  const saved = [], press = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute("download")) saved.push(this.download); else press.call(this); };
  const pick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () { if (this.type !== "file") pick.call(this); };

  // ---- what went wrong ----
  const errors = [], complain = console.error;
  console.error = (...a) => { errors.push(`console: ${a.map(String).join(" ").slice(0, 300)}`); complain(...a); };
  addEventListener("error", (e) => errors.push(`page: ${e.message}`));
  addEventListener("unhandledrejection", (e) => errors.push(`promise: ${e.reason?.message ?? e.reason}`));

  // ---- what the browser says ----
  const events = [], frames = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId || /^(pointerdown|pointerup|click|keydown|keyup)$/.test(e.name)) events.push(e); }).observe({ type: "event", buffered: true, durationThreshold: 0 });
  try { new PerformanceObserver((l) => frames.push(...l.getEntries())).observe({ type: "long-animation-frame", buffered: true }); } catch { /* not in every browser */ }

  // ---- what a person sees ----
  const find = (sel) => (typeof sel === "string" ? document.querySelector(sel) : null);
  const colour = (() => {
    const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true }), known = new Map();
    return (c) => { if (!known.has(c)) { g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = c; g.fillRect(0, 0, 1, 1); known.set(c, [...g.getImageData(0, 0, 1, 1).data].map((v, i, a) => (i < 3 ? (v * a[3]) / 255 : v))); } return known.get(c); };
  })();
  const COLOURS = ["backgroundColor", "color", "fill", "stroke"];
  /** Null when nobody could see it, otherwise the traits a person could tell apart. */
  function look(el) {
    if (!el?.isConnected) return null;
    let opacity = 1;
    for (let n = el; n instanceof Element; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (opacity < 0.1 || s.visibility === "hidden" || !r.width || !r.height) return null;
    return { opacity, box: [r.left, r.top, r.right, r.bottom], ink: COLOURS.map((k) => colour(s[k])), filter: s.filter, words: `${el.value ?? ""}|${el.checked ?? ""}|${el.textContent}|${[...el.querySelectorAll("path")].map((p) => p.getAttribute("d")).join()}` };
  }
  const visiblyDiffers = (a, b) => {
    if (!a || !b) return !!a !== !!b;
    return a.words !== b.words || a.filter !== b.filter || Math.abs(a.opacity - b.opacity) >= 0.1 || a.box.some((v, i) => Math.abs(v - b.box[i]) >= 2) || a.ink.some((c, i) => c.some((v, k) => Math.abs(v - b.ink[i][k]) >= 20));
  };

  const clockOf = (t) => { const m = /(\d+):(\d+\.\d)/.exec(t ?? ""); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
  const tools = { find, all: (s) => [...document.querySelectorAll(s)], clock: () => clockOf(find(".controls .time, .mixer .time")?.textContent), length: () => clockOf(find(".controls .time .dim")?.textContent) };
  const frame = () => new Promise((ok) => requestAnimationFrame(ok));
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  let current = null;

  window.__perf = {
    errors, saved, tools,
    /** Where to press, and whether that point really belongs to the control. */
    async aim(sel, at = [0.5, 0.5]) {
      const el = find(sel);
      if (!el) return { error: `nothing matches ${sel}` };
      let r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth || el.closest(".panel-body, .inspector-body")) { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); await frame(); r = el.getBoundingClientRect(); }
      // Words can wrap over two lines, so take the first line's box.
      const box = getComputedStyle(el).display === "inline" ? el.getClientRects()[0] : r, x = box.left + box.width * at[0], y = box.top + box.height * at[1], hit = document.elementFromPoint(x, y);
      return hit && (el.contains(hit) || hit.closest?.("button,[role=button],label") === el) ? { x, y } : { error: `${sel} is covered by ${hit?.tagName}.${hit?.getAttribute?.("class")}`, x, y };
    },
    /** The time between frames right now. A browser may drop to 30 a second when the machine is short of power. */
    async pace() { const g = []; for (let i = 0, last = await frame(); i < 4; i++) { const t = await frame(); g.push(t - last); last = t; } return g.sort((a, b) => a - b)[2]; },
    /** Get ready for one input. The signal must be off now, or seeing it later would prove nothing. */
    async arm({ look: sel, ok, arg, fresh, on }) {
      await frame(); await frame();
      const test = new Function("el", "was", "arg", "t", `return (${ok})(el, was, arg, t)`), el = find(sel);
      // Settle the hover fade the pointer has just started, so it cannot pass for the answer to the press.
      for (const a of el?.getAnimations({ subtree: true }) ?? []) if (a instanceof CSSTransition) a.finish();
      const was = { el, text: el?.textContent ?? "", clock: tools.clock(), count: tools.all(sel).length }, before = look(el);
      if (test(el, was, arg, tools)) { current = null; return { error: "the signal was already on before the input" }; }
      const from = events.length, loaf = frames.length;
      current = new Promise((done) => {
        const start = (e) => {
          removeEventListener(on, start, true);
          const t0 = e.timeStamp, heard = performance.now(), limit = t0 + 2500;
          let first = null, dom = null;
          const step = () => {
            const now = performance.now();
            if (first !== null) return done({ t0, heard, dom, single: first - t0, double: now - t0, from, loaf });
            const el = find(sel);
            if (test(el, was, arg, tools)) { dom ??= now - t0; if (visiblyDiffers(fresh && el !== was.el ? null : before, look(el))) first = now; }
            if (now > limit) return done({ t0, heard, dom, single: null, double: null, from, loaf });
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        };
        addEventListener(on, start, true);
        setTimeout(() => { removeEventListener(on, start, true); done({ error: `no ${on} reached the page` }); }, 4000);
      });
      return {};
    },
    async collect() {
      const s = await current;
      if (!s || s.error) return s ?? { error: "not armed" };
      // The browser reports an event once its frame has been presented.
      const mine = () => { const near = events.slice(s.from).filter((e) => e.startTime >= s.t0 - 1), id = near.find((e) => e.interactionId)?.interactionId; return near.filter((e) => e.interactionId === id); };
      for (let i = 0; i < 12 && !mine().some((e) => /click|keydown/.test(e.name)); i++) await sleep(12);
      await sleep(24);
      const list = mine(), worst = list.sort((a, b) => b.duration - a.duration || b.processingEnd - b.processingStart - (a.processingEnd - a.processingStart))[0], n = (v) => (v === null ? null : +v.toFixed(1));
      const input = worst ? worst.processingStart - worst.startTime : 0, work = worst ? worst.processingEnd - worst.processingStart : 0;
      return {
        domMs: n(s.dom), singleRafMs: n(s.single), visualPaintMs: n(s.double),
        // Below 16 ms the browser reports nothing at all, which is the best answer there is.
        event: worst ? { name: worst.name, duration: worst.duration, inputDelay: n(input), processing: n(work), presentation: n(Math.max(0, worst.duration - input - work)) } : null,
        // Work that was put off until after the paint still has to be short, or the next press pays for it.
        longestFrameAfterMs: n(Math.max(0, ...frames.slice(s.loaf).filter((f) => f.startTime + f.duration > s.t0).map((f) => f.duration))),
      };
    },
    /** A plain button with one line of code behind it: what this page and this machine cost before the app does anything. */
    floor(on) { find("#perf-floor")?.remove(); if (!on) return; const b = Object.assign(document.createElement("button"), { id: "perf-floor", textContent: "0" }); b.style.cssText = "position:fixed;left:2px;top:48%;width:18px;height:18px;z-index:999;color:#fff"; b.onclick = () => { b.textContent = "1"; }; document.body.append(b); },
    mark: () => ({ events: events.length, frames: frames.length }),
    since: (m) => ({ worstEvent: Math.max(0, ...events.slice(m.events).map((e) => e.duration)), slowest: events.slice(m.events).sort((a, b) => b.duration - a.duration).slice(0, 1).map((e) => ({ name: e.name, on: e.target?.closest?.("[data-testid]")?.dataset.testid ?? null, inputDelay: +(e.processingStart - e.startTime).toFixed(1), processing: +(e.processingEnd - e.processingStart).toFixed(1) }))[0] ?? null, longestFrame: Math.round(Math.max(0, ...frames.slice(m.frames).map((f) => f.duration))) }),
  };
}
