/**
 * Runs inside the page, before the app's own scripts. It does two jobs.
 *
 * 1. Keeps the run harmless: storage goes to a scratch database, sound is routed to silence,
 *    downloads and file pickers are swallowed at the last step and no request to a paid model leaves the page,
 *    so nobody's saved film, ears, disk or bill are touched.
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
  const plain = {};
  for (const fn of ["getItem", "setItem", "removeItem"]) {
    const own = (plain[fn] = Storage.prototype[fn]);
    Storage.prototype[fn] = function (key, ...rest) { return own.call(this, String(key).startsWith("altcuts.") ? key + scratch : key, ...rest); };
  }
  const connect = AudioNode.prototype.connect, silent = new WeakMap();
  AudioNode.prototype.connect = function (to, ...rest) {
    if (!(to instanceof AudioDestinationNode)) return connect.call(this, to, ...rest);
    let mute = silent.get(to.context);
    if (!mute) { mute = to.context.createGain(); mute.gain.value = 0; connect.call(mute, to); silent.set(to.context, mute); }
    return connect.call(this, mute, ...rest);
  };
  /** The server may have its own key. The page is told that it has none, so the Local Composer answers, and a request for a model is refused. */
  const ask = window.fetch, MODEL = /\/api\/(propose|transcribe)\b|\/\/api\.(anthropic|openai)\.com\//, asked = [], reached = [];
  window.fetch = function (to, init) {
    const url = String(to?.url ?? to), method = String(init?.method ?? to?.method ?? "GET").toUpperCase();
    if (!MODEL.test(url)) return ask.call(window, to, init);
    if (method === "GET") return Promise.resolve(Response.json({ anthropic: false, openai: false }));
    asked.push(`${method} ${url}`);
    return Promise.reject(new TypeError("The benchmark does not call models."));
  };
  // What went over the network, whoever sent it and however. It has to stay empty.
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (MODEL.test(e.name)) reached.push(e.name); }).observe({ type: "resource", buffered: true });
  /** Every file the app handed over: its name at once, its size and first bytes as soon as they are read. */
  const saved = [], press = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.hasAttribute("download")) { press.call(this); return; }
    const one = { name: this.download, size: null, head: "" };
    saved.push(one);
    ask.call(window, this.href).then((r) => r.blob()).then(async (b) => { one.head = new TextDecoder("latin1").decode(await b.slice(0, 4096).arrayBuffer()); one.size = b.size; });
  };
  const pick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () { if (this.type !== "file") pick.call(this); };

  // ---- what went wrong ----
  const errors = [], complain = console.error;
  console.error = (...a) => { errors.push(`console: ${a.map(String).join(" ").slice(0, 300)}`); complain(...a); };
  addEventListener("error", (e) => errors.push(`page: ${e.message}`));
  addEventListener("unhandledrejection", (e) => errors.push(`promise: ${e.reason?.message ?? e.reason}`));

  // ---- what the browser says ----
  const events = [], frames = [];
  /** The browser also reports these on its own, when something moves away from under the pointer. They count for a hover, never for a press. */
  const HOVER = /over|enter/;
  /** The last keys, and whether the room was changing films when each of them came. */
  const heard = [];
  addEventListener("keydown", (e) => { heard.push({ key: e.key, at: e.timeStamp, busy: document.querySelector(".app")?.ariaBusy === "true" }); heard.splice(0, heard.length - 60); }, true);
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId || /^(pointerdown|pointerup|click|keydown|keyup|pointerover|pointerenter|mouseover|mouseenter)$/.test(e.name)) events.push(e); }).observe({ type: "event", buffered: true, durationThreshold: 0 });
  try { new PerformanceObserver((l) => frames.push(...l.getEntries())).observe({ type: "long-animation-frame", buffered: true }); } catch { /* not in every browser */ }

  // ---- what a person sees ----
  const find = (sel) => (typeof sel === "string" ? document.querySelector(sel) : null);
  const colour = (() => {
    const known = new Map();
    let g;
    return (c) => { g ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true }); if (!known.has(c)) { g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = c; g.fillRect(0, 0, 1, 1); known.set(c, [...g.getImageData(0, 0, 1, 1).data].map((v, i, a) => (i < 3 ? (v * a[3]) / 255 : v))); } return known.get(c); };
  })();
  const COLOURS = ["backgroundColor", "color", "fill", "stroke"];
  /** The part of `el` that is inside the window and not cut off by a box around it. */
  function shownPart(el) {
    let { left, top, right, bottom } = el.getBoundingClientRect();
    const all = (right - left) * (bottom - top), within = (b) => { left = Math.max(left, b.left); top = Math.max(top, b.top); right = Math.min(right, b.right); bottom = Math.min(bottom, b.bottom); };
    within({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    for (let n = el; n instanceof Element && getComputedStyle(n).position !== "fixed"; n = n.parentElement) if (n !== el && getComputedStyle(n).overflow !== "visible") within(n.getBoundingClientRect());
    const w = Math.max(0, right - left), h = Math.max(0, bottom - top);
    return { share: all ? (w * h) / all : 0, w, h, x: left + w / 2, y: top + h / 2 };
  }
  /** Reported with every sample: how much of the answer is in view, and whether something lies on top of its middle. */
  function sight(el) {
    if (!el?.isConnected) return null;
    const part = shownPart(el), hit = part.share && getComputedStyle(el).pointerEvents !== "none" ? document.elementFromPoint(part.x, part.y) : null;
    return { inView: +part.share.toFixed(2), covered: hit ? !(el.contains(hit) || hit.contains(el)) : null };
  }
  /** Null when nobody could see it, otherwise the traits a person could tell apart. */
  function look(el) {
    if (!el?.isConnected) return null;
    let opacity = 1;
    for (let n = el; n instanceof Element; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (opacity < 0.1 || s.visibility === "hidden" || !r.width || !r.height) return null;
    const part = shownPart(el);
    if (part.w < 1 || part.h < 1) return null; // there, but outside the window
    return { opacity, box: [r.left, r.top, r.right, r.bottom], ink: COLOURS.map((k) => colour(s[k])), filter: s.filter, words: `${el.value ?? ""}|${el.checked ?? ""}|${el.textContent}|${[...el.querySelectorAll("path")].map((p) => p.getAttribute("d")).join()}` };
  }
  const visiblyDiffers = (a, b) => {
    if (!a || !b) return !!a !== !!b;
    return a.words !== b.words || a.filter !== b.filter || Math.abs(a.opacity - b.opacity) >= 0.1 || a.box.some((v, i) => Math.abs(v - b.box[i]) >= 2) || a.ink.some((c, i) => c.some((v, k) => Math.abs(v - b.ink[i][k]) >= 20));
  };

  const clockOf = (t) => { const m = /(\d+):(\d+\.\d)/.exec(t ?? ""); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
  /** A canvas inside `box` that can be seen and shows a picture, not a black box. */
  const pictured = (box) => [...box.querySelectorAll("canvas")].some((c) => {
    if (getComputedStyle(c).visibility !== "visible") return false;
    const g = Object.assign(document.createElement("canvas"), { width: 8, height: 8 }).getContext("2d", { willReadFrequently: true });
    g.drawImage(c, 0, 0, 8, 8);
    return g.getImageData(0, 0, 8, 8).data.some((v, i) => i % 4 < 3 && v > 24);
  });
  const tools = { pictured, find, all: (s) => [...document.querySelectorAll(s)], clock: () => clockOf(find(".controls .time, .mixer .time")?.textContent), length: () => clockOf(find(".controls .time .dim")?.textContent) };
  const frame = () => new Promise((ok) => requestAnimationFrame(ok));
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  let current = null;

  window.__perf = {
    saved, tools, heard,
    /** Hand over what went wrong so far, and every request for a model. Called before the page is left, since these lists go with it. */
    take: () => ({ errors: errors.splice(0), asked: asked.splice(0), reached: reached.splice(0) }),
    /** Take away what this run stored, and say what is still there after that. */
    async wipe() {
      const mine = () => [localStorage, sessionStorage].flatMap((s) => Object.keys(s).filter((k) => k.endsWith(scratch)).map((k) => [s, k])), name = `altcuts${scratch}`;
      for (const [s, k] of mine()) plain.removeItem.call(s, k); // these names carry the ending already
      await new Promise((ok) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = ok; setTimeout(ok, 4000); });
      return [...mine().map(([, k]) => k), ...(await indexedDB.databases()).filter((d) => d.name === name).map((d) => d.name)];
    },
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
      const from = events.length, loaf = frames.length, visible = document.visibilityState;
      current = new Promise((done) => {
        const start = (e) => {
          removeEventListener(on, start, true);
          const t0 = e.timeStamp, heard = performance.now(), limit = t0 + 2500;
          let first = null, dom = null;
          const step = () => {
            const now = performance.now();
            if (first !== null) return done({ t0, heard, dom, single: first - t0, double: now - t0, from, loaf, visible, on, sel });
            const el = find(sel);
            if (test(el, was, arg, tools)) { dom ??= now - t0; if (visiblyDiffers(fresh && el !== was.el ? null : before, look(el))) first = now; }
            if (now > limit) return done({ t0, heard, dom, single: null, double: null, from, loaf, visible, on, sel });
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
      const hover = s.on === "pointerover", last = hover ? HOVER : /click|keydown/;
      const mine = () => { const near = events.slice(s.from).filter((e) => e.startTime >= s.t0 - 1); if (hover) return near.filter((e) => last.test(e.name) && e.startTime < s.t0 + 1); const id = near.find((e) => e.interactionId)?.interactionId; return id ? near.filter((e) => e.interactionId === id) : []; };
      for (let i = 0; i < 40 && !mine().some((e) => last.test(e.name)); i++) await sleep(12);
      await sleep(24);
      const list = mine(), worst = list.sort((a, b) => b.duration - a.duration || b.processingEnd - b.processingStart - (a.processingEnd - a.processingStart))[0], n = (v) => (v === null ? null : +v.toFixed(1));
      const input = worst ? worst.processingStart - worst.startTime : 0, work = worst ? worst.processingEnd - worst.processingStart : 0;
      return {
        domMs: n(s.dom), singleRafMs: n(s.single), visualPaintMs: n(s.double),
        // The browser is not obliged to report an event, and says nothing at all about one below 16 ms. A missing
        // report is not a fast one: it is counted, and the press is judged by the frames alone.
        event: worst ? { name: worst.name, duration: worst.duration, inputDelay: n(input), processing: n(work), presentation: n(Math.max(0, worst.duration - input - work)) } : null,
        page: s.visible, sight: sight(find(s.sel)),
        // Work that was put off until after the paint still has to be short, or the next press pays for it.
        longestFrameAfterMs: n(Math.max(0, ...frames.slice(s.loaf).filter((f) => f.startTime + f.duration > s.t0).map((f) => f.duration))),
      };
    },
    /** A plain button with one line of code behind it: what this page and this machine cost before the app does anything. */
    floor(on) { find("#perf-floor")?.remove(); if (!on) return; const b = Object.assign(document.createElement("button"), { id: "perf-floor", textContent: "0" }); b.style.cssText = "position:fixed;left:2px;top:48%;width:18px;height:18px;z-index:999;color:#fff"; b.onclick = () => { b.textContent = "1"; }; document.body.append(b); },
    mark: () => performance.now(),
    /** Every press since `from`, on the clock of the presses themselves, and the longest frame since `at`. A slow press is reported late, so the order they are reported in says nothing. */
    since: ({ from, at }) => ({
      presses: events.filter((e) => e.startTime >= from && !HOVER.test(e.name)).map((e) => ({ name: e.name, key: e.name.startsWith("key") ? heard.find((k) => Math.abs(k.at - e.startTime) < 2)?.key ?? null : undefined, startTime: e.startTime, duration: e.duration, on: e.target?.closest?.("[data-testid]")?.dataset.testid ?? null, inputDelay: +(e.processingStart - e.startTime).toFixed(1), processing: +(e.processingEnd - e.processingStart).toFixed(1) })),
      longestFrame: Math.round(Math.max(0, ...frames.filter((f) => f.startTime >= at).map((f) => f.duration))),
    }),
  };
}
