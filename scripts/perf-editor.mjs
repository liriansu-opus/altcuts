/**
 * How long does every control take to answer? Presses each one with real input, waits for a change
 * a person could see, and fails when any press takes longer than the budget.
 *
 *   npm run build && npm run perf:editor
 *   npm run perf:editor -- --url https://altcuts.example.com --runs 7 --budget 50 --out report.json
 *   npm run perf:editor -- --only "map|drawer" --runs 3
 *
 * The number that counts is the worse of two, for every single press:
 *   - Event Timing `duration`: from the input to the frame it led to being on screen (what INP uses).
 *   - `visualPaintMs`: from the same input to the second animation frame after a visible change.
 * A control passes when p95 and max are both within the budget, and every press led to its change.
 *
 * It needs ego lite (https://lite.ego.app), a browser that runs in the background and leaves yours alone.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, loadavg, cpus, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { unmeasured } from "./perf/controls.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({ options: { url: { type: "string" }, runs: { type: "string", default: "7" }, budget: { type: "string", default: "50" }, out: { type: "string" }, only: { type: "string" }, help: { type: "boolean" } } });
if (args.help) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/?\s?\*+ ?/gm, "").trim()); process.exit(0); }
const runs = Number(args.runs), budget = Number(args.budget);
if (!Number.isInteger(runs) || runs < 1 || !(budget > 0)) { console.error("--runs takes a whole number and --budget a number of milliseconds."); process.exit(2); }

const browser = [process.env.EGO_BROWSER_BIN, ...(process.env.PATH ?? "").split(delimiter).map((d) => join(d, "ego-browser")), join(homedir(), ".local", "bin", "ego-browser")].find((p) => p && existsSync(p));
if (!browser) { console.error("ego-browser was not found. Install ego lite, or set EGO_BROWSER_BIN."); process.exit(2); }

/** The production build, on a free port. The app has a few server routes, so this is Next's own server rather than a file server. */
async function serve() {
  if (!existsSync(join(root, ".next", "BUILD_ID"))) { console.error("There is no build yet. Run `npm run build` first."); process.exit(2); }
  const child = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", "0"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  const url = await new Promise((ok, no) => {
    const hear = (d) => { said += d; const m = /http:\/\/127\.0\.0\.1:\d+/.exec(said); if (m && /Ready/.test(said)) ok(m[0]); };
    child.stdout.on("data", hear); child.stderr.on("data", hear);
    child.on("exit", () => no(new Error(`The server did not start.\n${said}`)));
    setTimeout(() => no(new Error("The server took too long to start.")), 20_000).unref();
  });
  return { url, stop: () => child.kill() };
}

const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
const spread = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? { p50: at(s, 0.5), p95: at(s, 0.95), max: s.at(-1) } : { p50: null, p95: null, max: null }; };
const strict = (s) => Math.max(s.event?.duration ?? 0, s.visualPaintMs ?? 0);

const dir = mkdtempSync(join(tmpdir(), "altcuts-perf-")), results = join(dir, "rows.ndjson"), space = `altcuts perf ${process.pid}`;
const server = args.url ? null : await serve(), url = args.url ?? server.url;
const config = { url, runs, only: args.only, space, results, footage: join(root, "public/samples/default/media/hook_slow.mp4"), scratch: `.perf-${process.pid}`, width: 1440, height: 900 };
const inside = (code) => new Promise((done) => {
  const p = spawn(browser, ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
  p.on("close", (status) => done({ status, out }));
  p.stdin.end(code);
});
/** Whatever happened, the task space is closed, the server is stopped and the temporary files are gone. */
const tidy = () => {
  server?.stop();
  spawnSync(browser, ["nodejs"], { input: `const mine = (await listTaskSpaces()).find((s) => s.name === ${JSON.stringify(space)}); if (mine) await (await useTaskSpace(mine.name)).finish({ keep: [] });`, timeout: 20_000 });
  rmSync(dir, { recursive: true, force: true });
};
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { tidy(); process.exit(130); });

let rows = [], log = { status: 1, out: "" };
const loadBefore = loadavg()[0], started = Date.now();
try {
  console.log(`Pressing every control ${runs} times at ${url}\n`);
  log = await inside(`const { session } = await import(${JSON.stringify(pathToFileURL(join(root, "scripts/perf/session.js")).href)}); await session({ createTaskSpace, config: ${JSON.stringify(config)} });`);
  if (existsSync(results)) rows = readFileSync(results, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
} finally { tidy(); }

const of = (kind) => rows.filter((r) => r.kind === kind), names = [...new Set(of("sample").map((s) => s.name))];
const controls = names.map((name) => {
  const all = of("sample").filter((s) => s.name === name), seen = all.filter((s) => s.visualPaintMs != null), times = seen.map(strict), missed = all.filter((s) => s.visualPaintMs == null), { p50, p95, max } = spread(times);
  const pass = !missed.length && p95 <= budget && max <= budget;
  return {
    group: all[0].group, name, input: all[0].input, signal: all[0].signal, samples: all.length, coldMs: seen[0] === all[0] ? times[0] : null, p50, p95, max,
    eventTimingMax: Math.max(0, ...seen.map((s) => s.event?.duration ?? 0)), visualPaint: spread(seen.map((s) => s.visualPaintMs)), singleRafP50: spread(seen.map((s) => s.singleRafMs)).p50,
    processing: spread(seen.map((s) => s.event?.processing ?? 0)), presentation: spread(seen.map((s) => s.event?.presentation ?? 0)), longestFrameAfterMs: Math.max(0, ...seen.map((s) => s.longestFrameAfterMs ?? 0)),
    pass, why: missed.length ? (missed[0].error ?? "no visible change") : pass ? null : "over budget", raw: all.map(({ kind: _k, group: _g, name: _n, input: _i, signal: _s, ...s }) => s),
  };
});
const floors = of("floor").filter((f) => f.visualPaintMs != null), errors = [...new Set(of("error").map((e) => e.error))], broken = of("broken"), bursts = of("burst"), whole = of("end").length > 0;
const failed = controls.filter((c) => !c.pass), badBursts = bursts.filter((b) => !b.right || b.worstEvent > budget), pass = whole && controls.length > 0 && !failed.length && !badBursts.length && !errors.length && !broken.length;
const { kind: _kind, ...env } = of("env")[0] ?? {};
const report = {
  tool: "altcuts perf:editor", at: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), url: args.url ?? "local production build", runs, budgetMs: budget,
  rule: "pass = every press led to its visible change, and p95 and max of max(eventTiming.duration, visualPaintMs) are within the budget",
  environment: { ...env, machine: `${cpus()[0]?.model}, ${cpus().length} cores`, loadBefore: +loadBefore.toFixed(1), loadAfter: +loadavg()[0].toFixed(1), waitedForQuietMs: of("end")[0]?.waitedMs ?? null, rounds: of("round").map(({ kind: _k, ...x }) => x) },
  floor: { what: "the same measurement for a plain button with one line of code; reported, never subtracted", samples: floors.length, ...spread(floors.map(strict)) },
  emptyPage: { what: "the same button on an empty page, before and after the run: the machine and the browser alone", ...Object.fromEntries(of("bare").map((b) => [b.when, spread(b.samples)])) },
  summary: { pass, controls: controls.length, passed: controls.length - failed.length, failed: failed.length, errors: errors.length, finished: whole }, controls, bursts, errors, broken, skipped: of("skip").filter((s, i, a) => a.findIndex((x) => x.name === s.name) === i), unmeasured,
};
if (args.out) writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`);

const n = (v, w = 6) => (v == null ? "-" : v.toFixed(0)).padStart(w), cut = (s, w) => (s.length > w ? `${s.slice(0, w - 1)}…` : s.padEnd(w));
console.log(`${cut("Control", 44)} ${cut("What has to be visible", 40)}  n   cold    p50    p95    max  event`);
let group = "";
for (const c of controls) {
  if (c.group !== group) console.log(`\n${(group = c.group)}`);
  console.log(`${cut(c.name, 44)} ${cut(c.signal, 40)} ${String(c.samples).padStart(2)} ${n(c.coldMs)} ${n(c.p50)} ${n(c.p95)} ${n(c.max)} ${n(c.eventTimingMax)}  ${c.pass ? "PASS" : `FAIL  ${c.why}`}`);
}
if (bursts.length) console.log("\nIn a hurry");
for (const b of bursts) console.log(`${cut(b.name, 85)} ${"slowest".padStart(22)} ${n(b.worstEvent)}  ${b.right && b.worstEvent <= budget ? "PASS" : `FAIL  ${b.error ?? (b.right ? "over budget" : "ended in the wrong state")}`}`);
for (const s of report.skipped) console.log(`SKIP  ${s.name}: ${s.why}`);
for (const b of broken.slice(0, 8)) console.log(`BROKEN  ${b.group}, run ${b.run + 1}: ${b.error}`);
for (const e of errors.slice(0, 8)) console.log(`ERROR  ${e}`);
if (!whole) console.log(`\nThe run stopped early.\n${log.out.trim().slice(-1500)}`);
console.log(`\nFloor of this page and machine: p50 ${n(report.floor.p50, 0)}, max ${n(report.floor.max, 0)} ms for a button that does nothing. On an empty page: ${of("bare").map((b) => `${n(spread(b.samples).p50, 0)} ms ${b.when}`).join(", ")}. Load ${report.environment.loadBefore} to ${report.environment.loadAfter}, one frame is ${env.frameMs} ms.`);
console.log(`${pass ? "PASS" : "FAIL"}  ${controls.length - failed.length} of ${controls.length} controls within ${budget} ms, ${bursts.length - badBursts.length} of ${bursts.length} bursts, ${errors.length} page errors, ${report.seconds} s.${args.out ? `  ${args.out}` : ""}`);
process.exit(pass ? 0 : 1);
