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
 * Whether the press then did what it said is a second question with its own list: the file that was saved, the cut that
 * plays, the film that is kept. The run passes when both hold, no page reported an error at any time, no request for
 * a paid model was made, and everything the run created is gone again.
 *
 * It needs ego lite (https://lite.ego.app), a browser that runs in the background and leaves yours alone.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, loadavg, cpus, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { unmeasured } from "./perf/controls.js";
import { serve } from "./perf/serve.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({ options: { url: { type: "string" }, runs: { type: "string", default: "7" }, budget: { type: "string", default: "50" }, out: { type: "string" }, only: { type: "string" }, help: { type: "boolean" } } });
if (args.help) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/?\s?\*+ ?/gm, "").trim()); process.exit(0); }
const runs = Number(args.runs), budget = Number(args.budget);
if (!Number.isInteger(runs) || runs < 1 || !(budget > 0)) { console.error("--runs takes a whole number and --budget a number of milliseconds."); process.exit(2); }

const browser = [process.env.EGO_BROWSER_BIN, ...(process.env.PATH ?? "").split(delimiter).map((d) => join(d, "ego-browser")), join(homedir(), ".local", "bin", "ego-browser")].find((p) => p && existsSync(p));
if (!browser) { console.error("ego-browser was not found. Install ego lite, or set EGO_BROWSER_BIN."); process.exit(2); }

// Everything that can stop the run before it starts is looked at here, while there is nothing to clean up yet.
if (!args.url && !existsSync(join(root, ".next", "BUILD_ID"))) { console.error("There is no build yet. Run `npm run build` first."); process.exit(2); }

/**
 * The production build, on a free port. The app has a few server routes, so this is Next's own server rather than a
 * file server. It is started without model keys, whatever this shell or an .env file says.
 */
function build() {
  return serve({ command: process.execPath, args: [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", "0"], cwd: root, env: { ...process.env, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" } });
}

const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
const spread = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? { p50: at(s, 0.5), p95: at(s, 0.95), max: s.at(-1) } : { p50: null, p95: null, max: null }; };
/** The worse of the two clocks. When the browser reported no event, the frames alone decide, and the report counts it. */
const strict = (s) => Math.max(s.event?.duration ?? 0, s.visualPaintMs ?? 0);

const dir = mkdtempSync(join(tmpdir(), "altcuts-perf-")), results = join(dir, "rows.ndjson"), space = `altcuts perf ${process.pid}`;
const inside = (code, timeout) => new Promise((done) => {
  const p = spawn(browser, ["nodejs"], { stdio: ["pipe", "pipe", "pipe"], timeout });
  let out = "";
  p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
  p.on("error", (e) => done({ status: 1, out: e.message }));
  p.on("close", (status) => done({ status: status ?? 1, out }));
  p.stdin.end(code);
});
/** Close the task space if the session could not, and look whether it is gone. */
const closed = async () => {
  const find = `(await listTaskSpaces()).find((s) => s.name === ${JSON.stringify(space)} && s.ownership !== "user")`;
  const { status, out } = await inside(`const mine = ${find}; if (mine) await (await useTaskSpace(mine.name)).finish({ keep: [] }); console.log(${find} ? "space is open" : "space is gone");`, 20_000);
  return status === 0 && out.includes("space is gone");
};
/** Whatever happened, the task space is closed, the server is stopped and the temporary files are gone. */
let server = null, tidied = null;
const tidy = () => (tidied ??= (async () => {
  const [gone] = await Promise.all([closed(), server?.stop()]);
  rmSync(dir, { recursive: true, force: true });
  return gone;
})());
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { void tidy().finally(() => process.exit(130)); });

let rows = [], log = { status: 1, out: "" }, spaceClosed = false, url = args.url;
const loadBefore = loadavg()[0], started = Date.now();
try {
  if (!url) { server = build(); url = await server.ready; }
  const config = { url, runs, only: args.only, space, results, footage: join(root, "public/samples/default/media/hook_slow.mp4"), scratch: `.perf-${process.pid}`, width: 1440, height: 900 };
  console.log(`Pressing every control ${runs} times at ${url}\n`);
  log = await inside(`const { session } = await import(${JSON.stringify(pathToFileURL(join(root, "scripts/perf/session.js")).href)}); await session({ createTaskSpace, config: ${JSON.stringify(config)} });`);
  if (existsSync(results)) rows = readFileSync(results, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
} catch (e) { log = { status: 1, out: e.message }; } finally { spaceClosed = await tidy(); }

const of = (kind) => rows.filter((r) => r.kind === kind), names = [...new Set(of("sample").map((s) => s.name))];
const controls = names.map((name) => {
  const all = of("sample").filter((s) => s.name === name), seen = all.filter((s) => s.visualPaintMs != null), times = seen.map(strict), missed = all.filter((s) => s.visualPaintMs == null), { p50, p95, max } = spread(times);
  const hidden = all.filter((s) => s.page && s.page !== "visible"), reports = seen.flatMap((s) => (s.event ? [s.event] : [])), clock = (what) => spread(reports.map((e) => e[what]));
  const pass = !missed.length && !hidden.length && p95 <= budget && max <= budget;
  return {
    group: all[0].group, name, input: all[0].input, signal: all[0].signal, samples: all.length, coldMs: seen[0] === all[0] ? times[0] : null, p50, p95, max,
    eventTiming: { reported: reports.length, missing: seen.length - reports.length }, eventTimingMax: clock("duration").max, visualPaint: spread(seen.map((s) => s.visualPaintMs)), singleRafP50: spread(seen.map((s) => s.singleRafMs)).p50,
    processing: clock("processing"), presentation: clock("presentation"), longestFrameAfterMs: Math.max(0, ...seen.map((s) => s.longestFrameAfterMs ?? 0)),
    pass, why: missed.length ? (missed[0].error ?? "no visible change") : hidden.length ? "the page was hidden" : pass ? null : "over budget", raw: all.map(({ kind: _k, group: _g, name: _n, input: _i, signal: _s, ...s }) => s),
  };
});
const floors = of("floor").filter((f) => f.visualPaintMs != null), errors = [...new Set(of("error").map((e) => `${e.where}: ${e.error}`))], broken = of("broken"), bursts = of("burst"), whole = of("end").length > 0 && log.status === 0;
const failed = controls.filter((c) => !c.pass), badBursts = bursts.filter((b) => !b.right || b.worstEvent > budget);
const checks = [...Map.groupBy(of("check"), (c) => `${c.group}: ${c.name}`)].map(([name, all]) => ({ name, times: all.length, right: all.filter((c) => c.ok).length, saw: all.find((c) => !c.ok)?.saw ?? null })), wrong = checks.filter((c) => c.right < c.times);
const models = of("model"), left = of("clean").length ? of("clean").flatMap((c) => c.left) : ["unknown, the run ended before it could look"];
/** What came before a burst and was slow. It is not the burst's doing, and it is not kept quiet either. */
const slowPrep = bursts.filter((b) => b.prepSlowest?.duration > budget);
/** What the numbers rest on: how many presses the browser reported itself, and in what state the page was. */
const samples = of("sample").filter((s) => s.visualPaintMs != null), reported = samples.filter((s) => s.event).length, held = samples.filter((s) => s.heldMs > 0);
const observed = {
  eventTiming: { samples: samples.length, reported, missing: samples.length - reported, coverage: samples.length ? +(reported / samples.length).toFixed(4) : 0, missingIn: controls.filter((c) => c.eventTiming.missing).map((c) => ({ name: c.name, missing: c.eventTiming.missing })) },
  page: { visible: samples.filter((s) => s.page === "visible").length, hidden: samples.filter((s) => s.page !== "visible").length, answerPartlyOutOfView: samples.filter((s) => s.sight && s.sight.inView < 1).length, answerCovered: samples.filter((s) => s.sight?.covered).length },
  fullRate: { what: "presses that waited until the browser drew at full rate again, and for how long", heldBack: held.length, neverWait: controls.filter((c) => c.raw.some((s) => s.waits === false)).map((c) => c.name), ofSamples: samples.length, longestMs: Math.max(0, ...held.map((s) => s.heldMs)), frameBeforeMs: spread(samples.map((s) => s.frameBeforeMs)) },
};
const loose = [...Map.groupBy(of("loose"), (s) => s.name)].map(([name, all]) => { const times = all.filter((s) => s.visualPaintMs != null).map(strict); return { name, samples: all.length, noChange: all.length - times.length, ...spread(times), overBudget: times.filter((t) => t > budget).length }; });
const pass = whole && spaceClosed && controls.length + bursts.length > 0 && !failed.length && !badBursts.length && !wrong.length && !errors.length && !broken.length && !models.length && !left.length;
const { kind: _kind, ...env } = of("env")[0] ?? {};
const report = {
  tool: "altcuts perf:editor", at: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), url: args.url ?? "local production build", runs, budgetMs: budget,
  rule: "pass = every press led to its visible change, p95 and max of max(eventTiming.duration, visualPaintMs) are within the budget, every check of what came of it holds, no page error, no request for a paid model, nothing left behind",
  environment: { ...env, machine: `${cpus()[0]?.model}, ${cpus().length} cores`, loadBefore: +loadBefore.toFixed(1), loadAfter: +loadavg()[0].toFixed(1), waitedForQuietMs: of("end")[0]?.waitedMs ?? null, rounds: of("round").map(({ kind: _k, ...x }) => x) },
  floor: { what: "the same measurement for a plain button with one line of code; reported, never subtracted", samples: floors.length, ...spread(floors.map(strict)) },
  emptyPage: { what: "the same button on an empty page, before and after the run: the machine and the browser alone", ...Object.fromEntries(of("bare").map((b) => [b.when, spread(b.samples)])) },
  summary: { pass, controls: controls.length, passed: controls.length - failed.length, failed: failed.length, checks: checks.length, checksWrong: wrong.length, eventTimingCoverage: observed.eventTiming.coverage, errors: errors.length, modelRequests: models.length, finished: whole, browserExit: log.status, spaceClosed, leftBehind: left },
  observed, controls, checks, bursts, unscreened: { what: "the same presses without waiting for full rate; reported, never judged", presses: loose }, errors, modelRequests: models, broken, skipped: of("skip").filter((s, i, a) => a.findIndex((x) => x.name === s.name) === i), unmeasured,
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
for (const b of slowPrep) console.log(`NOTE  Getting ready for "${b.name}", ${-b.prepSlowest.atMs} ms before it began: ${b.prepSlowest.name} ${b.prepSlowest.key ?? b.prepSlowest.on ?? ""} took ${b.prepSlowest.duration} ms. Not counted against it.`);
if (checks.length) console.log(`\nWhat came of it: ${checks.length - wrong.length} of ${checks.length} checks hold, looked at ${checks.reduce((n, c) => n + c.times, 0)} times`);
for (const c of wrong) console.log(`WRONG  ${c.name}, ${c.times - c.right} of ${c.times} times. Seen: ${c.saw?.slice(0, 400)}`);
if (loose.length) console.log("\nWithout waiting for full rate (reported, not judged)");
for (const l of loose) console.log(`${cut(l.name, 85)} ${String(l.samples).padStart(2)} ${n(l.p50)} ${n(l.p95)} ${n(l.max)}  ${l.overBudget} over budget${l.noChange ? `, ${l.noChange} without a change` : ""}`);
for (const s of report.skipped) console.log(`SKIP  ${s.name}: ${s.why}`);
for (const b of broken.slice(0, 8)) console.log(`BROKEN  ${b.group}, run ${b.run + 1}: ${b.error}`);
for (const e of errors.slice(0, 8)) console.log(`ERROR  ${e}`);
for (const m of models.slice(0, 8)) console.log(`PAID  ${m.where}: ${m.what}, ${m.sent ? "got past the page" : "refused in the page"}`);
if (left.length) console.log(`LEFT BEHIND  ${left.join(", ")}`);
if (!spaceClosed) console.log("LEFT BEHIND  the task space in ego lite could not be closed");
if (!whole) console.log(`\nThe run stopped early.\n${log.out.trim().slice(-1500)}`);
console.log(`\nFloor of this page and machine: p50 ${n(report.floor.p50, 0)}, max ${n(report.floor.max, 0)} ms for a button that does nothing. On an empty page: ${of("bare").map((b) => `${n(spread(b.samples).p50, 0)} ms ${b.when}`).join(", ")}. Load ${report.environment.loadBefore} to ${report.environment.loadAfter}, one frame is ${env.frameMs ?? "-"} ms.`);
const { eventTiming: et, page: pg, fullRate: fr } = observed;
console.log(`Event Timing reported ${et.reported} of ${et.samples} presses (${(et.coverage * 100).toFixed(1)}%)${et.missing ? `, the other ${et.missing} are judged by frames alone` : ""}. Page visible in ${pg.visible} of ${et.samples}. ${fr.heldBack} waited for full rate, up to ${fr.longestMs} ms.`);
console.log(`${pass ? "PASS" : "FAIL"}  ${controls.length - failed.length} of ${controls.length} controls within ${budget} ms, ${bursts.length - badBursts.length} of ${bursts.length} bursts, ${checks.length - wrong.length} of ${checks.length} checks, ${errors.length} page errors, ${models.length} model requests, ${report.seconds} s.${args.out ? `  ${args.out}` : ""}`);
process.exit(pass ? 0 : log.status > 0 ? log.status : 1);
