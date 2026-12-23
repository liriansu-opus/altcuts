import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import initSqlJs from "sql.js";
import { diagnoseProposal, validateProposal } from "../lib/cut/assemble.ts";
import { codeLayers } from "../lib/cut/cards.ts";
import { CutDoc } from "../lib/cut/doc.ts";
import { cutsOf, optionsOf } from "../lib/cut/meta.ts";
import { gunzip, gzip, toBase64Url } from "../lib/cut/pack.ts";
import { resolve } from "../lib/cut/resolve.ts";
import { packCut, unpackCut } from "../lib/cut/share.ts";
import { Puller, REST, Watch, linkOf, lookOnly, openLink, pace, withoutLink } from "../lib/follow.ts";
import { MAX_BYTES, inspectFilm, unpackFilm } from "../lib/mcp/gate.ts";
import { INSTRUCTIONS, SKILL, connect as setup, llmsTxt } from "../lib/mcp/guide.ts";
import { Limiter, allowedOrigin, newLimits, siteOf } from "../lib/mcp/guard.ts";
import { makeServer } from "../lib/mcp/server.ts";
import { FileDriver, RedisDriver, WarmDriver, newFilmId, pack, pickDriver, type Driver } from "../lib/mcp/store.ts";

const SQL = await initSqlJs(), root = new URL("../", import.meta.url), read = (p: string) => readFileSync(new URL(p, root));
const bytes = new Uint8Array(read("public/samples/default/film.cut")), open = () => CutDoc.open(SQL, bytes);
const dir = mkdtempSync(join(tmpdir(), "altcuts-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => new FileDriver(join(dir, String(n++)));

type Answer = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
const request = (method: string, params: object = {}, headers: Record<string, string> = {}) => new Request("http://localhost:3000/api/mcp", {
  method: "POST", headers: { host: "localhost:3000", accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...("name" in params ? { "mcp-name": String(params.name) } : {}), ...headers },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
});
function room(store: Driver = fresh(), limits = newLimits(), env: Record<string, string | undefined> = {}) {
  const server = makeServer(() => store, limits, env);
  const call = async (name: string, args: object = {}): Promise<Answer> => {
    const res = await server.mcp(request("tools/call", { name, arguments: args })), { result } = (await res.json()) as Answer, text = result.content[0].text;
    return { failed: !!result.isError, ...(text.startsWith("{") ? JSON.parse(text) : { text }) };
  };
  const film = (id: string, tag?: string) => server.film(new Request(`http://localhost:3000/api/films/${id}`, { headers: tag ? { "if-none-match": tag } : {} }), id);
  return { ...server, call, films: film, store };
}
const answerFirst = (title: string, key = "gpt") => ({ title, bet: "The last line makes people stay.", changes: [{ switch: "sw_hook", build: { label: "Answer first", note: "Opens on the end.", lines: [{ sound: "end_slam", line: "deleted" }, { sound: "hook_cold", line: "survived" }] } }, { switch: "sw_proof", use: key }] });

test("an agent makes a film, reads it, adds a cut, and gets links that need nothing else", async () => {
  const r = room(), made = await r.call("create_film");
  assert.match(made.filmId, /^[\w-]{22}\.[\w-]{22}$/);
  assert.equal(made.version, 1);
  assert.equal(made.editorUrl, `http://localhost:3000/?film=${made.shareId}`);
  assert.ok(!made.editorUrl.includes(made.filmId));
  const film = await r.call("get_film", { filmId: made.filmId });
  assert.ok(JSON.stringify(film).length < 8000);
  assert.equal(film.cuts[0].cutId, "opus");
  const cut = await r.call("propose_cut", { filmId: made.filmId, ...answerFirst("Answer First") });
  assert.equal(cut.failed, false, JSON.stringify(cut));
  assert.equal(cut.version, 2);
  assert.deepEqual(cut.warnings, []);
  assert.ok(cut.transcript.startsWith("Nothing gets deleted. Every video"));
  assert.ok(cut.permalinkUrl.length < 700, String(cut.permalinkUrl.length));
  const check = await r.call("check_cut", { filmId: made.filmId });
  assert.deepEqual([check.cutId, check.durationSec, check.problems], [cut.cutId, cut.durationSec, []]);
  assert.equal(check.segments[0].sound, "end_slam");
  assert.equal((await r.call("get_cut_guide")).text, INSTRUCTIONS);
  const doc = open(), again = await unpackCut(doc, new URL(cut.permalinkUrl).hash.slice(3));
  assert.equal(+resolve(doc.graph(), again.switches).duration.toFixed(2), cut.durationSec);
});

test("the share link can look and never write", async () => {
  const r = room(), { shareId, filmId } = await r.call("create_film");
  for (const id of [shareId, `${shareId}.${newFilmId().share}`, filmId.replace(/.$/, (c: string) => (c === "A" ? "Q" : "A"))]) {
    const no = await r.call("propose_cut", { filmId: id, ...answerFirst("Nope") });
    assert.equal(no.failed, true);
    assert.ok(["read_only", "unknown_film"].includes(no.error), no.error);
  }
  const res = await r.films(shareId), body = Buffer.from(await res.arrayBuffer()).toString("latin1");
  assert.equal(res.status, 200);
  assert.ok(!body.includes(filmId.split(".")[1]));
  assert.ok(!readdirSync(join(dir, String(n - 1))).some((f) => readFileSync(join(dir, String(n - 1), f), "utf8").includes(filmId.split(".")[1])), "the secret half is not on disk");
  assert.equal((await r.films(filmId)).status, 200, "your own machine takes the full id too");
  assert.equal((await room(new WarmDriver(fresh())).films(filmId)).status, 404);
});

/** A stand-in for the REST interface of Upstash in front of a real Redis, when this machine has one. */
async function redis(): Promise<{ driver: RedisDriver; stop: () => void } | null> {
  const free = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });
  const port = await free(), child = spawn("redis-server", ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--dir", dir], { stdio: "ignore" });
  const up = await new Promise<boolean>((ok) => { child.on("error", () => ok(false)); const until = Date.now() + 3000, knock = () => connect(port, "127.0.0.1").on("connect", function (this: Socket) { this.end(); ok(true); }).on("error", () => (Date.now() > until ? ok(false) : setTimeout(knock, 50))); knock(); });
  if (!up) return null;
  const ask = (args: string[]) => new Promise<unknown>((ok, no) => {
    const c = connect(port, "127.0.0.1"); let buf: Buffer = Buffer.alloc(0);
    const parse = (at: number): [unknown, number] | null => {
      const end = buf.indexOf("\r\n", at); if (end < 0) return null;
      const kind = String.fromCharCode(buf[at]), head = buf.toString("latin1", at + 1, end);
      if (kind === ":" || kind === "+" || kind === "-") return [kind === ":" ? Number(head) : kind === "-" ? new Error(head) : head, end + 2];
      const size = Number(head); if (size < 0) return [null, end + 2];
      if (kind === "$") return buf.length < end + 4 + size ? null : [buf.toString("latin1", end + 2, end + 2 + size), end + 4 + size];
      const out: unknown[] = []; let p = end + 2;
      for (let i = 0; i < size; i++) { const x = parse(p); if (!x) return null; out.push(x[0]); p = x[1]; }
      return [out, p];
    };
    c.on("data", (d: Buffer) => { buf = Buffer.concat([buf, d]); const x = parse(0); if (x) { c.end(); if (x[0] instanceof Error) no(x[0]); else ok(x[0]); } }).on("error", no);
    c.write(`*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`);
  });
  const http = createServer((req, res) => {
    let body = ""; req.on("data", (d) => (body += d)).on("end", () => void ask((JSON.parse(body) as unknown[]).map(String)).then((result) => res.end(JSON.stringify({ result })), (e) => { res.statusCode = 400; res.end(JSON.stringify({ error: e.message })); }));
  });
  await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
  return { driver: new RedisDriver(`http://127.0.0.1:${(http.address() as { port: number }).port}`, "placeholder"), stop: () => { http.closeAllConnections(); http.close(); child.kill(); } };
}

/** Five agents that do not share a process: each has its own server, so only the store keeps them apart. */
async function fiveAtOnce(store: Driver, apart = true) {
  const { filmId, shareId } = await room(store).call("create_film");
  let swaps = 0;
  const seen: Driver = { name: store.name, read: (s, k) => store.read(s, k), swap: (s, e, k) => { swaps++; return store.swap(s, e, k); } };
  if (apart) Object.defineProperty(globalThis, "__altcutsTurns", { get: () => new Map(), set() {}, configurable: true }); // no queue in common
  const all = await Promise.all([0, 1, 2, 3, 4].map((i) => room(seen).call("propose_cut", { filmId, ...answerFirst(`Agent ${i}`) })));
  delete (globalThis as { __altcutsTurns?: unknown }).__altcutsTurns;
  if (apart) assert.ok(swaps > 5, `they really got in each other's way: ${swaps} attempts`); else assert.equal(swaps, 5);
  assert.deepEqual(all.map((c) => c.failed), [false, false, false, false, false], JSON.stringify(all.filter((c) => c.failed)));
  assert.deepEqual(all.map((c) => c.version).sort(), [2, 3, 4, 5, 6]);
  const doc = CutDoc.open(SQL, await unpackFilm((await store.read(shareId))!.data!)), names = cutsOf(doc.graph()).slice(3).map((c) => c.name).sort();
  assert.deepEqual(names, ["Agent 0", "Agent 1", "Agent 2", "Agent 3", "Agent 4"]);
  assert.deepEqual(inspectFilm(doc), []);
}
test("five cuts proposed at once are all kept, on every kind of store", async (t) => {
  for (let i = 0; i < 4; i++) await t.test(`files, without a shared queue, round ${i + 1}`, () => fiveAtOnce(fresh()));
  await t.test("files, from five processes", async () => {
    const store = fresh(), { filmId, shareId } = await room(store).call("create_film");
    const code = `const { FileDriver } = await import("./lib/mcp/store.ts"), { proposeCut } = await import("./lib/mcp/tools.ts"); const [at, film, ask] = process.argv.slice(1); console.log(JSON.stringify(await proposeCut({ store: new FileDriver(at), site: "http://localhost" }, film, JSON.parse(ask))));`;
    const runs = await Promise.all([0, 1, 2, 3, 4].map((i) => new Promise<string>((ok) => { let out = ""; const p = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code, join(dir, String(n - 1)), filmId, JSON.stringify(answerFirst(`Process ${i}`))], { cwd: root, stdio: ["ignore", "pipe", "inherit"] }); p.stdout.on("data", (d) => (out += d)); p.on("close", () => ok(out)); })));
    assert.deepEqual(runs.map((o) => (JSON.parse(o) as Answer).version).sort(), [2, 3, 4, 5, 6]);
    assert.equal(cutsOf(CutDoc.open(SQL, await unpackFilm((await store.read(shareId))!.data!)).graph()).length, 8);
  });
  await t.test("files, in one process", () => fiveAtOnce(fresh(), false));
  await t.test("memory and /tmp", () => fiveAtOnce(new WarmDriver(fresh())));
  const real = await redis();
  await t.test("redis", { skip: real ? false : "no redis-server on this machine" }, async () => {
    try {
      for (let i = 0; i < 4; i++) await fiveAtOnce(real!.driver);
      const { share } = newFilmId(), one = pack(1, "ab".repeat(32), new Uint8Array([1, 2, 255]));
      assert.equal(await real!.driver.read(share), null);
      assert.equal(await real!.driver.swap(share, 0, one), true);
      assert.equal(await real!.driver.swap(share, 0, one), false);
      assert.deepEqual((await real!.driver.read(share))!.data, one.data);
      assert.equal((await real!.driver.read(share, one.tag))!.data, null);
    } finally { real!.stop(); }
  });
});

test("a version that was named and has passed is a conflict, and says where the film is now", async () => {
  const r = room(), { filmId } = await r.call("create_film");
  assert.equal((await r.call("propose_cut", { filmId, ...answerFirst("One"), expectedVersion: 1 })).version, 2);
  const late = await r.call("propose_cut", { filmId, ...answerFirst("Two"), expectedVersion: 1 });
  assert.deepEqual([late.failed, late.error, late.version], [true, "version_conflict", 2]);
  const race = await Promise.all(["A", "B", "C"].map((t) => r.call("propose_cut", { filmId, ...answerFirst(t), expectedVersion: 2 })));
  assert.equal(race.filter((c) => !c.failed).length, 1);
  assert.equal((await r.call("get_film", { filmId })).cuts.length, 5);
});

test("the store: a dead lock is moved away, old films expire, memory lets go of the oldest", async () => {
  const d = new FileDriver(join(dir, "locks"), 2), film = () => pack(1, "ab".repeat(32), new Uint8Array([1])), { share } = newFilmId();
  await d.swap(share, 0, film());
  const lock = join(dir, "locks", `${share}.json.lock`), old = new Date(Date.now() - 60_000);
  writeFileSync(lock, "gone"); utimesSync(lock, old, old);
  assert.equal(await d.swap(share, 1, { ...film(), version: 2 }), true);
  const week = new Date(Date.now() - 8 * 24 * 3600_000);
  utimesSync(join(dir, "locks", `${share}.json`), week, week);
  assert.equal(await d.read(share), null);
  for (let i = 0; i < 4; i++) await d.swap(newFilmId().share, 0, film());
  assert.equal(readdirSync(join(dir, "locks")).filter((f) => f.endsWith(".json")).length, 2);
  const w = new WarmDriver(new FileDriver(join(dir, "nowhere\0")), 2), ids = [0, 1, 2].map(() => newFilmId().share);
  for (const id of ids) assert.equal(await w.swap(id, 0, film()), true, "a disk that fails does not matter");
  assert.deepEqual(await Promise.all(ids.map(async (id) => !!(await w.read(id)))), [false, true, true]);
  await assert.rejects(d.read("../../etc/passwd"));
  assert.deepEqual([{}, { VERCEL: "1" }, { VERCEL: "1", UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: "placeholder" }, { VERCEL: "1", ALTCUTS_STORE: "fs" }].map((e) => pickDriver(e).name), ["fs", "warm", "redis", "fs"]);
});

test("a wrong proposal says exactly what is wrong, writes nothing, and leaves the forgiving check as it was", async () => {
  const g = open().graph(), wrong = {
    title: "Broken", bet: "x", changes: [
      { switch: "sw_nope", use: "gpt" }, { switch: "sw_body", use: "fast" }, { switch: "sw_turn" },
      { switch: "sw_hook", build: { label: "L", lines: [{ sound: "hook_slow", line: "l99" }, { sound: "nobody", line: "a" }, { sound: "body_vo", line: "quiet", picture: "fork_wide" }] } },
      { switch: "sw_hook", use: "gpt" },
    ],
  };
  const { problems } = diagnoseProposal(g, wrong, "ai", "opus");
  assert.equal(problems.length, 7, problems.join("\n"));
  assert.match(problems[0], /changes\[0\]\.switch: there is no switch "sw_nope"\. Switches: sw_hook, sw_body/);
  assert.match(problems[1], /"sw_body" has no option "fast"\. Options: opus, gpt, gemini/);
  assert.match(problems[2], /changes\[2\]: give "use"/);
  assert.match(problems[3], /lines\[0\]\.line: no line "l99" was filmed in "hook_slow"\. Its lines: survived, three_times, disappear/);
  assert.match(problems[4], /lines\[1\]\.sound: there is no sound "nobody"/);
  assert.match(problems[5], /"fork_wide" does not cover body_vo\/quiet\. Pictures: body_a, body_b, body_c/);
  assert.match(problems[6], /"sw_hook" is changed twice/);
  assert.deepEqual(diagnoseProposal(g, {}, "ai", "opus").problems.length, 3);
  assert.match(diagnoseProposal(g, answerFirst("x"), "ai", "lost").problems[0], /there is no cut "lost"\. Cuts: opus, gpt, gemini/);
  const kept = validateProposal(g, wrong, "ai", "opus")!;
  assert.deepEqual(kept.changes, [{ switch: "sw_hook", build: { label: "L", note: undefined, lines: [{ sound: "body_vo", line: "quiet", picture: undefined }] } }]);

  const r = room(), { filmId } = await r.call("create_film"), no = await r.call("propose_cut", { filmId, ...wrong, changes: wrong.changes.slice(0, 4) });
  assert.deepEqual([no.failed, no.error, no.problems.length], [true, "invalid_proposal", 6]);
  const twin = await r.call("propose_cut", { filmId, title: "Same", bet: "Same.", base: "opus", changes: ["sw_hook", "sw_body", "sw_proof", "sw_turn"].map((s) => ({ switch: s, use: "opus" })) });
  assert.match(twin.problems[0], /same film as "Opus 5\.6"/);
  assert.equal((await r.call("get_film", { filmId })).version, 1);
});

test("a take that is shorter than the lines in it is caught before anything is written", () => {
  const doc = open();
  doc.db.run("UPDATE assets SET duration_num = 3, duration_den = 1 WHERE id = 'hook_slow'");
  assert.match(diagnoseProposal(doc.graph(), { title: "T", bet: "b", changes: [{ switch: "sw_ending", build: { label: "L", lines: [{ sound: "hook_slow", line: "survived" }] } }] }, "ai", "opus").problems[0], /outside "hook_slow", which is 3\.00s long/);
  assert.ok(inspectFilm(doc).some((p) => p.includes('but "hook_slow" is 3.00s long')));
});

test("a permalink carries options that earlier proposals built, and survives nothing less than the whole link", async () => {
  const r = room(), { filmId } = await r.call("create_film"), one = await r.call("propose_cut", { filmId, ...answerFirst("One") });
  const film = await r.call("get_film", { filmId }), built = film.cuts.at(-1).switches.sw_hook;
  assert.equal(built, "answer-first");
  const two = await r.call("propose_cut", { filmId, title: "Two", bet: "Builds on the first.", base: "gemini", changes: [{ switch: "sw_hook", use: built }, { switch: "sw_ending", build: { label: "Callback", lines: [{ sound: "hook_cold", line: "survived" }, { sound: "end_slam", line: "deleted" }] } }] });
  for (const cut of [one, two]) {
    const doc = open(), link = new URL(cut.permalinkUrl).hash.slice(3), again = await unpackCut(doc, link), plan = resolve(doc.graph(), again.switches);
    assert.deepEqual([again.name, +plan.duration.toFixed(2), plan.lines.map((l) => l.text).join(" ")], [cut.name, cut.durationSec, cut.transcript]);
    assert.equal(new URL(cut.editorUrl).hash, `#p=${link}`);
    const typo = `${link.slice(0, 40)}${link[40] === "A" ? "B" : "A"}${link.slice(41)}`;
    for (const bad of [link.slice(0, -6), typo, "", "%%%", "A".repeat(9000)]) await assert.rejects(unpackCut(open(), bad), /damaged/);
  }
  const forged = toBase64Url(await gzip(new TextEncoder().encode(JSON.stringify([1, "T", "b", "opus", [["sw_hook", "nowhere"]]]))));
  await assert.rejects(unpackCut(open(), forged), /cannot make/);
  await assert.rejects(unpackCut(open(), toBase64Url(await gzip(new Uint8Array(5_000_000)))), /damaged/);
  const doc = open(), odd = doc.edit("x", () => { doc.addOption(doc.graph(), "sw_hook", { key: "odd", label: "Odd", origin: "ai", slices: [{ sound: "hook_cold", picture: "hook_cold", in: [0, 1], out: [1, 1] }] }); return doc.saveCut({ name: "Odd", origin: "ai", switches: { ...cutsOf(doc.graph())[0].switches, sw_hook: "odd" } }); });
  assert.equal(await packCut(open().graph(), doc.graph(), odd), null, "no recipe, no link");
});

test("films that are too large, not SQLite, not a .cut, or do not add up are refused", async () => {
  await assert.rejects(unpackFilm(new Uint8Array(MAX_BYTES + 1)), /8 MB/);
  await assert.rejects(unpackFilm(await gzip(new Uint8Array(MAX_BYTES + 1))), /unpacks to more/);
  await assert.rejects(unpackFilm(new Uint8Array(1024 * 1024 + 1).fill(0x1f).fill(0x8b, 1, 2)), /1 MB/);
  await assert.rejects(unpackFilm(new Uint8Array(4096).fill(65)), /not a SQLite/);
  await assert.rejects(unpackFilm(bytes.slice(0, 100)), /not a SQLite/);
  assert.deepEqual(await gunzip(await gzip(bytes), MAX_BYTES), bytes);
  const other = new SQL.Database(); other.run("CREATE TABLE a (b)");
  assert.throws(() => CutDoc.open(SQL, other.export()), /not a \.cut/);
  assert.deepEqual(inspectFilm(open()), []);
  const break_ = (sql: string) => { const d = open(); d.db.run("PRAGMA foreign_keys = OFF"); d.db.run(sql); return inspectFilm(d).join("\n"); };
  assert.match(break_("UPDATE nodes SET asset_id = 'ghost' WHERE asset_id = 'hook_cold'"), /missing row of assets/);
  assert.match(break_("UPDATE nodes SET option_key = 'other' WHERE parent_id = 'sw_hook' AND option_key = 'gpt'"), /option "gpt" of "sw_hook", which does not exist/);
  assert.match(break_("UPDATE nodes SET out_num = 900, out_den = 1 WHERE asset_id = 'hook_cold'"), /ends at 900\.00s/);
  assert.match(break_("CREATE TRIGGER t AFTER INSERT ON film BEGIN SELECT 1; END"), /triggers/);
});

test("only our own pages may call from a browser", async () => {
  const from = (origin: string | null, env: Record<string, string> = {}, host = "localhost:3000") => allowedOrigin(new Request("http://localhost:3000/api/mcp", { headers: { host, ...(origin === null ? {} : { origin }) } }), env);
  for (const ok of [null, "https://altcuts.vercel.app", "http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:8080"]) assert.equal(from(ok), true, String(ok));
  for (const no of ["https://evil.example", "null", "http://altcuts.vercel.app", "https://altcuts.vercel.app.evil.example", "http://localhost.evil.example", "http://localhost@evil.example", "https://altcuts.vercel.app/x", ""]) assert.equal(from(no), false, no);
  assert.equal(from("http://evil.example:3000", {}, "evil.example:3000"), false, "a name pointed at this machine is not this machine");
  assert.equal(from("http://192.168.1.9:3000", {}, "192.168.1.9:3000"), true);
  assert.equal(from("https://preview.vercel.app", { VERCEL: "1" }, "preview.vercel.app"), true);
  assert.equal(from("https://my.example", { NEXT_PUBLIC_SITE_URL: "https://my.example" }), true);

  const r = room(), evil = await r.mcp(request("tools/call", { name: "create_film", arguments: {} }, { origin: "https://evil.example" }));
  assert.equal(evil.status, 403);
  assert.equal((await r.films("x".repeat(22))).status, 404);
  const site = (host: string, env = {}) => siteOf(new Request("http://localhost:3000/", { headers: { host } }), env);
  assert.deepEqual([site("localhost:4000"), site("preview.vercel.app", { VERCEL: "1" }), site("evil/..", { VERCEL: "1" }), site("a.example", { NEXT_PUBLIC_SITE_URL: "https://my.example/x" })], ["http://localhost:4000", "https://preview.vercel.app", "https://altcuts.vercel.app", "https://my.example"]);
});

test("too many requests get a 429 that says when to come back, and one caller cannot use up another's share", async () => {
  const one = new Limiter(2, 1000);
  assert.deepEqual([one.hit("a", 1, 0), one.hit("a", 1, 400), one.hit("a", 1, 500), one.hit("b", 1, 500), one.hit("a", 1, 1001), one.hit("a", 1, 1002)], [0, 0, 1, 0, 0, 1]);
  const r = room(fresh(), { calls: new Limiter(100), writes: new Limiter(2), reads: new Limiter(1) }, { VERCEL: "1" }), make = (ip: string) => r.mcp(request("tools/call", { name: "create_film", arguments: {} }, { "x-forwarded-for": ip }));
  assert.deepEqual([(await make("1.1.1.1")).status, (await make("1.1.1.1")).status], [200, 200]);
  const no = await make("1.1.1.1");
  assert.equal(no.status, 429);
  assert.ok(Number(no.headers.get("retry-after")) >= 1 && Number(no.headers.get("retry-after")) <= 60);
  assert.equal((await make("2.2.2.2")).status, 200);
  assert.equal((await r.mcp(request("tools/list", {}, { "x-forwarded-for": "1.1.1.1" }))).status, 200, "reading is still allowed");
  assert.deepEqual([(await r.films("x".repeat(22))).status, (await r.films("x".repeat(22))).status], [404, 429]);
  const calls = room(fresh(), { calls: new Limiter(1), writes: new Limiter(9), reads: new Limiter(9) });
  assert.deepEqual([(await calls.mcp(request("tools/list"))).status, (await calls.mcp(request("tools/list"))).status], [200, 429]);
  assert.equal((await room().mcp(request("tools/call", { name: "propose_cut", arguments: { title: "x".repeat(70_000) } }))).status, 413);
});

test("both generations of clients connect, and nothing holds a connection open", async () => {
  const r = room(), now = (await (await r.mcp(request("server/discover"))).json()) as Answer;
  assert.deepEqual(now.result.supportedVersions, ["2026-07-28"]);
  assert.equal(now.result.instructions, INSTRUCTIONS);
  const old = await r.mcp(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "old", version: "1" } } }) }));
  const text = await old.text();
  assert.equal(old.status, 200);
  assert.ok(text.includes('"protocolVersion":"2025-11-25"') && text.includes("altcuts keeps every version"));
  const tools = ((await (await r.mcp(request("tools/list"))).json()) as Answer).result.tools.map((t: Answer) => t.name);
  assert.deepEqual(tools, ["create_film", "get_film", "propose_cut", "check_cut", "get_cut_guide"]);
  const listen = await r.mcp(request("subscriptions/listen", { notifications: {} }));
  assert.ok(((await listen.json()) as Answer).error);
  assert.equal((await r.mcp(new Request("http://localhost:3000/api/mcp"))).status, 405);
});

test("a film that has not changed costs an empty 304", async () => {
  const r = room(), { shareId, filmId } = await r.call("create_film"), first = await r.films(shareId), tag = first.headers.get("etag")!;
  assert.deepEqual([first.status, first.headers.get("cache-control"), first.headers.get("x-cut-version")], [200, "no-store", "1"]);
  for (const known of [tag, `W/${tag}`]) { const same = await r.films(shareId, known); assert.deepEqual([same.status, (await same.arrayBuffer()).byteLength], [304, 0]); }
  await r.call("propose_cut", { filmId, ...answerFirst("New") });
  const next = await r.films(shareId, tag);
  assert.equal(next.status, 200);
  assert.notEqual(next.headers.get("etag"), tag);
});

test("a film from a link runs none of the code it carries", () => {
  const doc = open(), g = doc.graph();
  doc.db.run("UPDATE blobs SET data = ?", [new TextEncoder().encode("<script>parent.stolen = 1</script>")]);
  assert.equal(codeLayers(doc, g, false).length, 1);
  assert.deepEqual(codeLayers(doc, g, true), []);
  assert.ok(read("components/Viewport.tsx").toString().includes("codeLayers(room.doc, g, shared)"));
});

test("following: links, pace, and only newer versions", async (t) => {
  assert.equal(linkOf({ search: "", hash: "" }), null);
  assert.deepEqual(linkOf({ search: "?film=abc", hash: "#p=xyz" }), { film: "abc", cut: "xyz" });
  assert.deepEqual(linkOf({ search: "?sample=1", hash: "#p=xyz" }), { film: null, cut: "xyz" });
  assert.equal(withoutLink("https://a.example/?film=1&x=2#p=3"), "/?x=2");
  assert.deepEqual([0, 119_999, 120_000, 1_799_999, 1_800_000].map(pace), [2000, 2000, 5000, 5000, null]);

  const r = room(), { shareId, filmId } = await r.call("create_film"), p = new Puller(shareId, (_, init) => r.films(shareId, (init.headers as Record<string, string>)["if-none-match"]));
  assert.equal((await p.pull()).next!.version, 1);
  assert.deepEqual(await p.pull(), { status: 304, next: null, wait: 0 });
  await r.call("propose_cut", { filmId, ...answerFirst("New") });
  assert.equal(cutsOf(CutDoc.open(SQL, (await p.pull()).next!.bytes).graph()).at(-1)!.name, "New");

  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let asked = 0, visible = true, changed = false;
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }, run = async (ms: number) => { for (let at = 0; at < ms; at += 500) { t.mock.timers.tick(500); await settle(); } };
  const w = new Watch(async () => { asked++; const c = changed; changed = false; return { changed: c, wait: 0 }; }, () => visible);
  w.wake();
  await run(120_000);
  assert.ok(asked >= 58 && asked <= 62, `every 2 s: ${asked}`);
  asked = 0; await run(60_000);
  assert.ok(asked >= 11 && asked <= 13, `every 5 s: ${asked}`);
  changed = true; await run(5000); asked = 0; await run(20_000);
  assert.ok(asked >= 9, `a change brings the fast pace back: ${asked}`);
  visible = false; w.sleep(); asked = 0; await run(60_000);
  assert.equal(asked, 0, "a hidden page asks for nothing");
  visible = true; w.wake(); await run(31 * 60_000); asked = 0; await run(10 * 60_000);
  assert.equal(asked, 0, "after half an hour of nothing it rests");
  w.wake(); await run(1000);
  assert.equal(asked, 1, "coming back wakes it");
  w.stop(); asked = 0; w.wake(); await run(10_000);
  assert.equal(asked, 0);
  let misses = 0;
  const gone = new Watch(async () => ({ changed: false, wait: ++misses >= 3 ? REST : 0 }), () => true);
  gone.wake(); await run(60_000);
  assert.equal(misses, 3, "a film that is gone is not asked for all day");
  gone.wake(); await run(60_000);
  assert.equal(misses, 4);
  gone.stop();
});

test("a link opens on its newest cut, and falls back to the cut in the link when the server forgot the film", async () => {
  const r = room(), { shareId, filmId } = await r.call("create_film"), cut = await r.call("propose_cut", { filmId, ...answerFirst("Newest") }), link = new URL(cut.editorUrl).hash.slice(3);
  const quiet = { addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { ...quiet, document: { ...quiet, visibilityState: "hidden" }, location: { reload() {} } });
  const real = globalThis.fetch;
  const see = async (to: { film: string | null; cut: string | null }, gone = false) => {
    const shown: string[] = [], told: string[] = [];
    globalThis.fetch = (async () => (gone ? new Response(null, { status: 404 }) : r.films(shareId))) as typeof fetch;
    (await openLink(to, { sql: SQL, sample: async () => bytes, tell: (x) => told.push(x), show: (doc) => { const g = doc.graph(), live = Object.fromEntries([...g.nodes.values()].filter((x) => x.kind === "switch").map((x) => [x.id, x.active!])); shown.push(`${cutsOf(g).find((c) => Object.entries(live).every(([k, v]) => c.switches[k] === v))?.name} ${resolve(g, live).duration.toFixed(2)}`); } }))();
    return [...shown, ...told];
  };
  try {
    const newest = `Newest ${cut.durationSec.toFixed(2)}`;
    assert.deepEqual(await see({ film: shareId, cut: null }), [newest]);
    assert.deepEqual(await see({ film: shareId, cut: link }, true), [newest]);
    assert.deepEqual(await see({ film: null, cut: link }), [newest]);
    assert.match((await see({ film: shareId, cut: null }, true))[1], /no longer on the server/);
    assert.match((await see({ film: null, cut: "broken" }))[1], /damaged/);
  } finally { globalThis.fetch = real; }
});

test("a shared film turns edits away in one place, and everything else goes through", async () => {
  const done: string[] = [], room = { shared: true, base: 1, rename(to: string) { done.push(`${to} ${this.base}`); return to; }, async propose() { this.rename("inside"); return "sent"; }, play() { return "playing"; } };
  lookOnly(room, ["rename", "propose"], (name, args) => room.shared && args[0] !== "allowed" && name !== "play");
  assert.deepEqual([room.rename("no"), await room.propose(), room.play(), room.rename("allowed")], [undefined, undefined, "playing", "allowed"]);
  assert.deepEqual(done, ["allowed 1"]);
  room.shared = false;
  assert.equal(await room.propose(), "sent");
  assert.deepEqual(done, ["allowed 1", "inside 1"]);
  const edits = /lookOnly\(room, \[([^\]]+)\]/.exec(read("lib/store.ts").toString())![1];
  for (const name of ["renameCut", "removeCut", "verdict", "resolveComment", "propose", "accept", "renameLine", "transcribe", "startComment", "keepMix"]) assert.ok(edits.includes(`"${name}"`), name);
});

test("a shared film is never written over the person's own film", () => {
  const store = read("lib/store.ts").toString();
  assert.match(store, /keep\(\) \{\s*if \(this\.state\.shared\) return;/);
  assert.equal(store.match(/saveFilm\("current"/g)!.length, 1);
});

test("the skill is written once: file, module, instructions and pages agree", () => {
  const file = read("skills/altcuts/SKILL.md").toString();
  assert.equal(SKILL, file, "run `npm run skill`");
  assert.ok(file.endsWith(`${INSTRUCTIONS}\n`));
  assert.ok(INSTRUCTIONS.length <= 4096, String(INSTRUCTIONS.length));
  assert.match(file, /^---\nname: altcuts\ndescription: .{40,1000}\n---\n/);
  const example = JSON.parse(/`(\{"switch": "sw_hook", "build".*\})`/.exec(INSTRUCTIONS)![1]);
  assert.deepEqual(diagnoseProposal(open().graph(), { title: "T", bet: "b", changes: [example, { switch: "sw_proof", use: "gpt" }] }, "ai", "opus").problems, []);
  assert.ok(optionsOf(open().graph(), "sw_proof").some((o) => o.optionKey === "gpt"));
  const guide = llmsTxt("https://altcuts.vercel.app"), mcp = JSON.parse(read(".mcp.json").toString()), plugin = JSON.parse(read(".claude-plugin/plugin.json").toString()), market = JSON.parse(read(".claude-plugin/marketplace.json").toString());
  for (const tool of ["create_film", "get_film", "propose_cut", "check_cut", "get_cut_guide"]) assert.ok(guide.includes(tool), tool);
  assert.ok(guide.includes(`claude mcp add --transport http altcuts ${mcp.mcpServers.altcuts.url}`));
  const readme = read("README.md").toString();
  for (const line of Object.values(setup("https://altcuts.vercel.app")).slice(0, 3)) assert.ok(readme.includes(line) && guide.includes(line), line);
  assert.deepEqual([plugin.name, market.plugins[0].name, market.plugins[0].source], ["altcuts", "altcuts", "./"]);
});

test("no model key is asked for anywhere a person sets this up", () => {
  const env = read(".env.example").toString();
  assert.ok(!/ANTHROPIC|OPENAI|_API_KEY/.test(env));
  for (const line of env.split("\n").filter((l) => /^[A-Z]/.test(l))) assert.match(line, /^\w+=$/);
});
