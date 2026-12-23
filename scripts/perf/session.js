/** Runs inside `ego-browser nodejs`: one background task space, real mouse and key input, one page. */
import { appendFileSync } from "node:fs";
import { cpus } from "node:os";
import { split } from "./burst.js";
import { bursts, groups, unscreened } from "./controls.js";
import { probe } from "./probe.js";

/** Requests that somebody pays for. */
const MODEL = /\/api\/(propose|transcribe)\b|\/\/api\.(anthropic|openai)\.com\//;
/** What the browser itself says went wrong, in one line. It hears about pages the script has already left. */
function fault({ method, params: p }) {
  if (method === "Runtime.exceptionThrown") return `page: ${(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).split("\n")[0]}`;
  if (method === "Runtime.consoleAPICalled" && /^(error|assert)$/.test(p.type)) return `console: ${p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`;
  if (method === "Log.entryAdded" && p.entry.level === "error") return `log: ${p.entry.text} ${p.entry.url ?? ""}`;
  return null;
}

export async function session({ createTaskSpace, config }) {
  const { url, runs, only, space, results, footage, scratch, width, height } = config;
  const task = await createTaskSpace(space), page = task.page("p1");
  const tell = (row) => appendFileSync(results, `${JSON.stringify(row)}\n`);
  let where = "start", whole = null;
  /** Everything that went wrong since the last look, and every request for a model, from the page and from the browser. */
  const listen = async () => {
    const seen = await page.evaluate(() => window.__perf?.take() ?? null).catch((e) => ({ errors: [`the page did not answer: ${e.message}`], asked: [], reached: [] }));
    for (const error of seen?.errors ?? []) tell({ kind: "error", where, error });
    for (const what of seen?.asked ?? []) tell({ kind: "model", where, what, sent: false });
    for (const what of seen?.reached ?? []) tell({ kind: "model", where, what, sent: true });
    for (const e of await page.events()) {
      const error = fault(e), req = e.method === "Network.requestWillBeSent" && e.params.request;
      if (error) tell({ kind: "error", where, error });
      if (req && MODEL.test(req.url)) tell({ kind: "model", where, what: `${req.method} ${req.url}`, sent: true });
    }
  };
  /** The only way from one page to another. A page takes its list of errors with it, so it is read first. */
  const visit = async (to) => { await listen(); await page.goto(to); };
  /** Only what this run made: its own database and its own keys. Tells what is left, which has to be nothing. */
  const erase = async () => {
    await visit(new URL("/icon.svg", url).href);
    return page.evaluate(() => window.__perf.wipe());
  };
  try {
    await page.cdp("egoAutomated.disable"); // or the browser keeps console messages to itself
    await page.cdp("Runtime.enable");
    await page.cdp("Log.enable");
    // A second lock on the way to a paid model. The first is in the page, see `probe`.
    await page.cdp("Network.enable");
    await page.cdp("Network.setBlockedURLs", { urls: ["*/api/propose*", "*/api/transcribe*", "*://api.anthropic.com/*", "*://api.openai.com/*"] });
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
    await page.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${probe})(${JSON.stringify(scratch)})` });
    const evaluate = (fn, arg) => page.evaluate(`(${fn})(window.__perf, ${JSON.stringify(arg) ?? "undefined"})`);
    let waited = 0;
    const chosen = groups.filter((g) => !only || new RegExp(only, "i").test(g.name));
    let film = "", expected = 0;
    const open = async () => {
      await visit(url);
      expected = 0;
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
      await visit("about:blank");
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
    /**
     * The same idea before every press: not while the browser itself is drawing fewer than 55 frames a second.
     * Every sample says how long it was held back. Presses marked `now` are judged without it, `unscreened` ones are only reported.
     */
    const steady = async () => {
      await page.waitForTimeout(30);
      let pace = await evaluate((p) => p.pace()), heldMs = 0;
      while (pace > 18 && waited < 120_000) { waited += 500; heldMs += 500; await page.waitForTimeout(500); pace = await evaluate((p) => p.pace()); }
      return { frameBeforeMs: +pace.toFixed(1), heldMs };
    };
    let count = 0;
    const aim = async (sel, at) => {
      let last;
      for (let i = 0; i < 25; i++) { last = await evaluate((p, a) => p.aim(a.sel, a.at), { sel, at }); if (!last.error) return last; if (i === 4) await page.mouse.move(8, 300); /* a card opened over it */ await page.waitForTimeout(60); }
      throw new Error(last.error);
    };
    const wait = (sel, there = true) => page.waitForFunction((a) => { const el = document.querySelector(a.sel); return a.there ? !!el : !el || el.inert; }, { sel, there }, { timeout: 5000 });
    const sample = async (group, name, input, signal, opts, act) => {
      const on = input === "key" ? "keydown" : input === "hover" ? "pointerover" : "pointerdown", { what, look, ok, arg, fresh } = signal;
      let out, before = {};
      try {
        // `now` is judged like any other press and does not wait, so a page that has slowed down shows it.
        if (opts.now) before = { frameBeforeMs: +(await evaluate((p) => p.pace())).toFixed(1), heldMs: 0, waits: false };
        else if (!opts.loose) before = await steady();
        const point = input === "click" ? await aim(opts.target, opts.at) : null;
        if (point) await page.mouse.move(point.x, point.y);
        const ready = await evaluate((p, a) => p.arm(a), { look, ok: String(ok), arg, fresh: !!fresh, on });
        if (ready.error) throw new Error(ready.error);
        await act(point);
        out = await evaluate((p) => p.collect());
        if (opts.settle) await page.waitForTimeout(opts.settle);
      } catch (e) { out = { error: String(e.message ?? e).split("\n")[0] }; }
      tell({ kind: opts.loose ? "loose" : "sample", group, name, input, signal: what, ...before, ...out });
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
    /**
     * The second half of a press: not how soon it answered, but whether it did what it said. `fn` runs in the page
     * until it returns true. Anything else it returns is what was seen instead.
     */
    const check = async (group, name, fn, arg, ms = 8000) => {
      const end = Date.now() + ms;
      let saw;
      do { try { saw = await evaluate(fn, arg); } catch (e) { saw = String(e.message ?? e).split("\n")[0]; } if (saw === true) break; await page.waitForTimeout(50); } while (Date.now() < end);
      tell({ kind: "check", group, name, ok: saw === true, ...(saw === true ? {} : { saw: JSON.stringify(saw) ?? "nothing" }) });
      return saw === true;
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
        check: (name, fn, arg, ms) => check(group, name, fn, arg, ms),
        /** One more file was handed over, with this name and these first bytes, and the note says so. A note that went away with an error is no success. */
        got: async (name, file, head, ms = 30_000) => {
          expected++;
          return check(group, name, (p, a) => {
            const job = p.tools.find("[data-testid=job]"), notice = p.tools.find("[data-testid=notice]")?.textContent ?? "", last = p.saved.at(-1);
            if (/was not made/.test(notice)) return notice;
            const seen = { files: p.saved.length, last: last && { name: last.name, size: last.size, head: last.head.slice(0, 24) }, note: job?.textContent ?? null, done: job?.dataset.done ?? null };
            return (p.saved.length === a.expected && new RegExp(a.file).test(last.name) && last.size > 500 && new RegExp(a.head).test(last.head) && job?.dataset.done === "true" && job.textContent.includes(last.name)) || seen;
          }, { expected, file, head }, ms);
        },
        /** Nothing came of it: no file, no note, no complaint. Looks again after a while, since a late file is the one to fear. */
        nothing: async (name, ms = 700) => {
          await page.waitForTimeout(ms);
          return check(group, name, (p, n) => (p.saved.length === n && !p.tools.find("[data-testid=job]") && !p.tools.find("[data-testid=notice]")) || { files: p.saved.map((x) => x.name), note: p.tools.find("[data-testid=job]")?.textContent ?? null, notice: p.tools.find("[data-testid=notice]")?.textContent ?? null }, expected, 300);
        },
        /** For files that are checked elsewhere. */
        expect: (n) => { expected += n; },
        until: async (what, fn) => { for (let i = 0; i < 150; i++) { if (await evaluate(fn)) return; await page.waitForTimeout(60); } throw new Error(`waited too long: ${what}`); },
        pause: (ms) => page.waitForTimeout(ms),
        skip: (name, why) => tell({ kind: "skip", group, name, why }),
        upload: async () => { await page.setInputFiles("[data-testid=upload]", [footage]); await page.waitForFunction(() => /^Opened|3 cuts ready/.test(document.querySelector("[data-testid=notice], [data-testid=hud]")?.textContent ?? "") || !!document.querySelector(".pill") && document.querySelectorAll(".lane").length === 0, undefined, { timeout: 30_000 }); await page.waitForTimeout(1200); },
      };
    };
    const broke = async (group, run, e) => {
      tell({ kind: "broken", group, run, error: String(e.message ?? e).split("\n")[0] });
      await open();
    };
    for (const g of chosen) {
      const t = toolsFor(g.name);
      where = g.name;
      if (g.once) try { await g.once(t); } catch (e) { await broke(g.name, 0, e); }
      for (let i = 0; i < runs; i++) {
        const free = await quiet(), began = Date.now();
        try { count = 0; await g.round(t, i); for (let k = 0; k < Math.ceil(count / 10); k++) await floor(); tell({ kind: "round", group: g.name, run: i, freeCpu: free, ms: Date.now() - began }); }
        catch (e) { await broke(g.name, i, e); }
        await listen();
      }
      await check(g.name, "No file that nobody asked for", (p, n) => p.saved.length === n || p.saved.map((x) => x.name), expected, 300);
    }
    // All of them once, or the ones asked for by name as often as everything else.
    const all = !only || new RegExp(only, "i").test("bursts"), hurry = all ? bursts : Array.from({ length: runs }, () => bursts.filter((b) => new RegExp(only, "i").test(b.name))).flat();
    if (hurry.length) {
      where = "Bursts";
      if (chosen.length) { await page.keyboard.press("Escape"); await erase(); await open(); }
      const t = toolsFor("Bursts");
      let again = 0;
      for (const b of hurry) {
        try {
          if (!all && b === hurry[0] && again++) { await erase(); await open(); } // each time from the same start
          // Every one of them starts on the stage, standing still, whatever the one before it left behind.
          const from = await evaluate((p) => p.mark());
          await t.do.key("s"); await t.play(false); await t.do.key("1");
          await steady();
          const { at, saved } = await evaluate((p) => ({ at: p.mark(), saved: p.saved.length }));
          await b.run(t);
          await page.waitForTimeout(700);
          const { presses, ...rest } = await evaluate((p, m) => ({ ...p.since(m), saved: p.saved.length - m.saved }), { from, at, saved }), seen = { ...split(presses, at), ...rest }, right = await evaluate(b.holds, b.count ? seen[b.count] : null);
          tell({ kind: "burst", name: b.name, right, ...seen });
        } catch (e) { tell({ kind: "burst", name: b.name, right: false, error: String(e.message ?? e).split("\n")[0] }); }
        await listen();
      }
      where = "Unscreened";
      if (all) try { for (let i = 0; i < runs; i++) await unscreened(toolsFor("Unscreened")); } catch (e) { tell({ kind: "broken", group: "Unscreened", run: 0, error: String(e.message ?? e).split("\n")[0] }); }
    }
    where = "end";
    tell({ kind: "bare", when: "after", samples: await bare(7) });
    whole = { kind: "end", waitedMs: waited };
  } finally {
    let left;
    try { left = await erase(); await listen(); } catch (e) { left = [`unknown, ${e.message}`]; }
    tell({ kind: "clean", left });
    await task.finish({ keep: [] });
    // Only now is the run over. If closing the space fails, this line is missing and the run does not count.
    if (whole) tell(whole);
  }
}
