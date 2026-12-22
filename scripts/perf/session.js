/** Runs inside `ego-browser nodejs`: one background task space, real mouse and key input, one page. */
import { appendFileSync } from "node:fs";
import { cpus } from "node:os";
import { bursts, groups } from "./controls.js";
import { probe } from "./probe.js";

export async function session({ createTaskSpace, config }) {
  const { url, runs, only, space, results, footage, scratch, width, height } = config;
  const task = await createTaskSpace(space), page = task.page("p1");
  const tell = (row) => appendFileSync(results, `${JSON.stringify(row)}\n`);
  try {
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
    await page.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${probe})(${JSON.stringify(scratch)})` });
    const evaluate = (fn, arg) => page.evaluate(`(${fn})(window.__perf, ${JSON.stringify(arg) ?? "undefined"})`);
    let waited = 0;
    const chosen = groups.filter((g) => !only || new RegExp(only, "i").test(g.name));
    let film = "";
    const open = async () => {
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector(".app[data-started=true]"), undefined, { timeout: 30_000 });
      // Takes arrive while the film plays. Measure the room once everything is in it.
      await page.waitForFunction(() => performance.getEntriesByName("altcuts:all-takes").length > 0, undefined, { timeout: 60_000 });
      await page.waitForTimeout(700);
      await page.mouse.click(8, 300); // the first press anywhere turns the sound on
      await page.waitForFunction(() => document.querySelector("[data-testid=sound]").ariaLabel === "Mute", undefined, { timeout: 5000 });
      film = await page.title();
    };
    /** The same button on an empty page: what the machine and the browser cost with no app at all. */
    const bare = async (samples) => {
      await page.goto(new URL("/icon.svg", url).href);
      await page.goto(new URL("/perf-empty-page", url).href);
      await page.evaluate(() => { document.body.innerHTML = '<button id="perf-bare" style="position:fixed;inset:20px auto auto 20px;width:60px;height:60px">0</button>'; const b = document.getElementById("perf-bare"); b.onclick = () => { b.textContent = Number(b.textContent) + 1; }; });
      const list = [];
      for (let i = 0; i < samples; i++) {
        await page.mouse.move(50, 50);
        await evaluate((p, a) => p.arm(a), { look: "#perf-bare", ok: "(el, was) => el.textContent !== was.text", on: "pointerdown" });
        await page.mouse.click(50, 50);
        const s = await evaluate((p) => p.collect());
        if (s.visualPaintMs != null) list.push(Math.max(s.visualPaintMs, s.event?.duration ?? 0));
      }
      return list.sort((a, b) => a - b);
    };
    // Another tab or another program may be keeping the graphics processor busy. Give it two minutes to finish.
    let empty = await bare(7);
    for (let i = 0; i < 24 && empty[3] > 34; i++) { waited += 5000; await page.waitForTimeout(5000); empty = await bare(7); }
    tell({ kind: "bare", when: "before", samples: empty });
    waited = 0;
    await open();
    tell({ kind: "env", ...(await page.evaluate(async () => {
      const gaps = []; let last = performance.now();
      await new Promise((ok) => { const f = () => { const t = performance.now(); gaps.push(t - last); last = t; if (gaps.length < 40) requestAnimationFrame(f); else ok(); }; requestAnimationFrame(f); });
      return { userAgent: navigator.userAgent, viewport: `${innerWidth}x${innerHeight}`, devicePixelRatio, frameMs: +gaps.sort((a, b) => a - b)[20].toFixed(1), visibility: document.visibilityState };
    })), title: film });

    /**
     * Wait for the machine, not for the app: start a round only when a quarter of the processor is free.
     * This decides when to measure. Nothing that was measured is ever thrown away.
     */
    const quiet = async () => {
      const busy = () => cpus().reduce((n, c) => { const t = c.times; return [n[0] + t.idle, n[1] + t.idle + t.user + t.sys + t.nice + t.irq]; }, [0, 0]);
      for (;;) {
        const a = busy(); await page.waitForTimeout(250); const b = busy(), free = (b[0] - a[0]) / (b[1] - a[1]);
        if (free >= 0.25 || waited > 120_000) return +free.toFixed(2);
        waited += 1250; await page.waitForTimeout(1000);
      }
    };
    /** The same idea before every press: not while the browser itself is drawing fewer than 55 frames a second. See `unmeasured` for what that leaves out. */
    const steady = async () => { await page.waitForTimeout(30); while ((await evaluate((p) => p.pace())) > 18 && waited < 120_000) { waited += 500; await page.waitForTimeout(500); } };
    let count = 0;
    const aim = async (sel, at) => {
      let last;
      for (let i = 0; i < 25; i++) { last = await evaluate((p, a) => p.aim(a.sel, a.at), { sel, at }); if (!last.error) return last; if (i === 4) await page.mouse.move(8, 300); /* a card opened over it */ await page.waitForTimeout(60); }
      throw new Error(last.error);
    };
    const wait = (sel, there = true) => page.waitForFunction((a) => { const el = document.querySelector(a.sel); return a.there ? !!el : !el || el.inert; }, { sel, there }, { timeout: 5000 });
    const sample = async (group, name, input, signal, opts, act) => {
      const on = input === "key" ? "keydown" : input === "hover" ? "pointerover" : "pointerdown", { what, look, ok, arg, fresh } = signal;
      let out;
      try {
        await steady();
        const point = input === "click" ? await aim(opts.target, opts.at) : null;
        if (point) await page.mouse.move(point.x, point.y);
        const ready = await evaluate((p, a) => p.arm(a), { look, ok: String(ok), arg, fresh: !!fresh, on });
        if (ready.error) throw new Error(ready.error);
        await act(point);
        out = await evaluate((p) => p.collect());
        if (opts.settle) await page.waitForTimeout(opts.settle);
      } catch (e) { out = { error: String(e.message ?? e).split("\n")[0] }; }
      tell({ kind: "sample", group, name, input, signal: what, ...out });
      count++;
      return out;
    };
    const floor = async () => {
      await evaluate((p) => p.floor(true));
      const spot = await aim("#perf-floor");
      await page.mouse.move(spot.x, spot.y);
      await evaluate((p, a) => p.arm(a), { look: "#perf-floor", ok: '(el) => el?.textContent === "1"', on: "pointerdown" });
      await page.mouse.click(spot.x, spot.y);
      const out = await evaluate((p) => p.collect());
      await evaluate((p) => p.floor(false));
      tell({ kind: "floor", ...out });
    };
    const toolsFor = (group) => {
      const press = async (sel, at, clicks = 1) => { const p = await aim(sel, at); for (let i = 0; i < clicks; i++) await page.mouse.click(p.x, p.y); };
      return {
        click: (name, target, signal, opts = {}) => sample(group, name, "click", signal, { ...opts, target }, (p) => page.mouse.click(p.x, p.y)),
        key: (name, key, signal, opts = {}) => sample(group, name, "key", signal, opts, () => page.keyboard.press(key)),
        hover: async (name, target, signal, opts = {}) => { await page.mouse.move(8, 300); const p = await aim(target); return sample(group, name, "hover", signal, opts, () => page.mouse.move(p.x, p.y)); },
        do: {
          click: async (sel, at, then) => { await press(sel, at); await page.waitForTimeout(45); if (then) await wait(then); },
          key: async (key, then, there) => { await page.keyboard.press(key); await page.waitForTimeout(45); if (then) await wait(then, there); },
          hover: async (sel, then) => { await page.mouse.move(8, 300); await page.waitForTimeout(220); const p = await aim(sel); await page.mouse.move(p.x, p.y); if (then) await wait(then); },
        },
        raw: { click: (sel, clicks) => press(sel, undefined, clicks), key: (key) => page.keyboard.press(key) },
        play: async (on, box = ".controls") => {
          const now = await page.evaluate((b) => document.querySelector(`${b} .round`)?.ariaLabel, box);
          if (now !== (on ? "Pause" : "Play")) { await page.keyboard.press("Space"); await page.waitForTimeout(120); }
        },
        read: (fn) => evaluate(fn), has: (sel) => page.evaluate((s) => !!document.querySelector(s), sel),
        idle: () => page.waitForFunction(() => document.querySelector("[data-testid=job]")?.dataset.done !== "false", undefined, { timeout: 30_000 }),
        until: async (what, fn) => { for (let i = 0; i < 150; i++) { if (await evaluate(fn)) return; await page.waitForTimeout(60); } throw new Error(`waited too long: ${what}`); },
        pause: (ms) => page.waitForTimeout(ms),
        skip: (name, why) => tell({ kind: "skip", group, name, why }),
        upload: async () => { await page.setInputFiles("[data-testid=upload]", [footage]); await page.waitForFunction(() => /^Opened|3 cuts ready/.test(document.querySelector("[data-testid=notice], [data-testid=hud]")?.textContent ?? "") || !!document.querySelector(".pill") && document.querySelectorAll(".lane").length === 0, undefined, { timeout: 30_000 }); await page.waitForTimeout(1200); },
      };
    };
    for (const g of chosen) {
      const t = toolsFor(g.name);
      if (g.once) await g.once(t);
      for (let i = 0; i < runs; i++) {
        const free = await quiet(), began = Date.now();
        try { count = 0; await g.round(t, i); for (let k = 0; k < Math.ceil(count / 10); k++) await floor(); tell({ kind: "round", group: g.name, run: i, freeCpu: free, ms: Date.now() - began }); }
        catch (e) {
          tell({ kind: "broken", group: g.name, run: i, error: String(e.message ?? e).split("\n")[0] });
          const errors = await page.evaluate(() => window.__perf.errors);
          for (const error of errors) tell({ kind: "error", error });
          await open();
        }
      }
    }
    if (!only || new RegExp(only, "i").test("bursts")) {
      if (chosen.length) { await page.keyboard.press("Escape"); await erase(page, url, scratch); await open(); }
      const t = toolsFor("Bursts");
      for (const b of bursts) {
        try {
          await steady();
          const from = await evaluate((p) => ({ ...p.mark(), saved: p.saved.length }));
          await b.run(t);
          await page.waitForTimeout(700);
          const seen = await evaluate((p, m) => ({ ...p.since(m), saved: p.saved.length - m.saved }), from), right = await evaluate(b.holds, b.count ? seen[b.count] : null);
          tell({ kind: "burst", name: b.name, right, ...seen });
        } catch (e) { tell({ kind: "burst", name: b.name, right: false, error: String(e.message ?? e).split("\n")[0] }); }
      }
    }
    for (const error of await page.evaluate(() => window.__perf.errors)) tell({ kind: "error", error });
    tell({ kind: "bare", when: "after", samples: await bare(7) });
    tell({ kind: "end", waitedMs: waited });
  } finally {
    try { await erase(page, url, scratch); } catch (e) { tell({ kind: "note", text: `The scratch database was left behind: ${e.message}` }); }
    await task.finish({ keep: [] });
  }
}

/** Only what this run made: its own database and its own two keys. */
async function erase(page, url, scratch) {
  await page.goto(new URL("/icon.svg", url).href);
  await page.evaluate((s) => new Promise((ok) => {
    for (const k of Object.keys(localStorage)) if (k.endsWith(s)) localStorage.removeItem(k);
    const r = indexedDB.deleteDatabase(`altcuts${s}`);
    r.onsuccess = r.onerror = r.onblocked = () => ok();
  }), scratch);
}
