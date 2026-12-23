import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { cutsOf } from "../lib/cut/meta.ts";
import { inspectFilm, unpackFilm } from "../lib/mcp/gate.ts";
import { FileDriver, RedisDriver, TTL, WarmDriver, newFilmId, pack, pickDriver, type Driver } from "../lib/mcp/store.ts";
import { agent, answerFirst, type Answer } from "./helpers/agent.ts";
import { root, scratch, withFilm } from "./helpers/films.ts";

const place = scratch(), film = (version = 1, byte = 1) => pack(version, "ab".repeat(32), new Uint8Array([version, byte]));
const day = 24 * 3600_000;

/** Run one piece of code in several Node processes at once. Each prints one line of JSON. `ready(dir, n)` waits until all `n` have come that far. */
const READY = `const ready = async (dir, n) => { const { mkdirSync, readdirSync, writeFileSync } = await import("node:fs"); mkdirSync(dir, { recursive: true }); writeFileSync(dir + "/" + process.pid, ""); while (readdirSync(dir).length < n) await new Promise((ok) => setTimeout(ok, 1)); };`;
const apart = (runs: string[][], code: string) => Promise.all(runs.map((args) => new Promise<Answer>((ok, no) => {
  let out = "";
  const p = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", READY + code, ...args], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
  p.stdout.on("data", (d) => (out += d)); p.on("close", () => { try { ok(JSON.parse(out) as Answer); } catch (e) { no(e); } });
})));

/** A stand-in for the REST interface of Upstash in front of a real Redis, when this machine has one. */
async function redis() {
  const free = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });
  const port = await free(), child = spawn("redis-server", ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  const up = await new Promise<boolean>((ok) => { child.on("error", () => ok(false)); const until = Date.now() + 5000, knock = () => connect(port, "127.0.0.1").on("connect", function (this: Socket) { this.end(); ok(true); }).on("error", () => (Date.now() > until ? ok(false) : setTimeout(knock, 50))); knock(); });
  if (!up) return null;
  const ask = (...args: string[]) => new Promise<unknown>((ok, no) => {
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
    let body = ""; req.on("data", (d) => (body += d)).on("end", () => void ask(...(JSON.parse(body) as unknown[]).map(String)).then((result) => res.end(JSON.stringify({ result })), (e) => { res.statusCode = 400; res.end(JSON.stringify({ error: e.message })); }));
  });
  await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
  return { ask, driver: new RedisDriver(`http://127.0.0.1:${(http.address() as { port: number }).port}`, "placeholder"), stop: () => { http.closeAllConnections(); http.close(); child.kill(); } };
}

/** Five agents that do not share a process: each has its own server and its own driver, so only the store keeps them apart. */
async function fiveAtOnce(drivers: Driver[], queue = false) {
  const { filmId, shareId } = await agent(drivers[0]).call("create_film");
  let swaps = 0;
  const seen = (store: Driver): Driver => ({ name: store.name, read: (s, k) => store.read(s, k), swap: (s, e, k) => { swaps++; return store.swap(s, e, k); } });
  if (!queue) Object.defineProperty(globalThis, "__altcutsTurns", { get: () => new Map(), set() {}, configurable: true }); // no queue in common
  const all = await Promise.all([0, 1, 2, 3, 4].map((i) => agent(seen(drivers[i % drivers.length])).call("propose_cut", { filmId, ...answerFirst(`Agent ${i}`) })));
  delete (globalThis as { __altcutsTurns?: unknown }).__altcutsTurns;
  if (queue) assert.equal(swaps, 5); else assert.ok(swaps > 5, `they really got in each other's way: ${swaps} attempts`);
  assert.deepEqual(all.map((c) => c.failed), [false, false, false, false, false], JSON.stringify(all.filter((c) => c.failed)));
  assert.deepEqual(all.map((c) => c.version).sort(), [2, 3, 4, 5, 6]);
  for (const d of drivers) await withFilm((doc) => {
    assert.deepEqual(cutsOf(doc.graph()).slice(3).map((c) => c.name).sort(), ["Agent 0", "Agent 1", "Agent 2", "Agent 3", "Agent 4"]);
    assert.deepEqual(inspectFilm(doc), []);
  }, await unpackFilm((await d.read(shareId))!.data!));
}

test("five cuts proposed at once are all kept, on every kind of store", async (t) => {
  for (let i = 0; i < 3; i++) await t.test(`files, without a shared queue, round ${i + 1}`, () => fiveAtOnce([new FileDriver(place())]));
  await t.test("files, in one process", () => fiveAtOnce([new FileDriver(place())], true));
  await t.test("two warm instances over the same disk", async () => { const at = place(); await fiveAtOnce([new WarmDriver(new FileDriver(at)), new WarmDriver(new FileDriver(at))]); });
  await t.test("files, from five processes", async () => {
    const at = place(), store = new FileDriver(at), { filmId, shareId } = await agent(store).call("create_film");
    const runs = await apart([0, 1, 2, 3, 4].map((i) => [at, filmId, JSON.stringify(answerFirst(`Process ${i}`))]), `const { FileDriver } = await import("./lib/mcp/store.ts"), { proposeCut } = await import("./lib/mcp/tools.ts"); const [at, film, ask] = process.argv.slice(1); console.log(JSON.stringify(await proposeCut({ store: new FileDriver(at), site: "http://localhost" }, film, JSON.parse(ask))));`);
    assert.deepEqual(runs.map((o) => o.version).sort(), [2, 3, 4, 5, 6]);
    await withFilm((doc) => assert.equal(cutsOf(doc.graph()).length, 8), await unpackFilm((await store.read(shareId))!.data!));
  });
  const real = await redis();
  await t.test("redis", { skip: real ? false : "no redis-server on this machine" }, async () => {
    try {
      for (let i = 0; i < 3; i++) await fiveAtOnce([real!.driver]);
      const { share } = newFilmId(), one = pack(1, "ab".repeat(32), new Uint8Array([1, 2, 255])), key = `altcuts:film:${share}`, left = async () => Number(await real!.ask("TTL", key));
      assert.equal(await real!.driver.read(share), null);
      assert.equal(await real!.driver.swap(share, 0, one), true);
      assert.ok((await left()) > TTL - 10 && (await left()) <= TTL, "a week");
      assert.equal(await real!.driver.swap(share, 0, one), false);
      assert.deepEqual((await real!.driver.read(share))!.data, one.data);
      assert.equal((await real!.driver.read(share, one.tag))!.data, null);
      await real!.ask("EXPIRE", key, "100");
      await real!.driver.read(share); await real!.driver.swap(share, 0, one);
      assert.ok((await left()) <= 100, "neither reading nor a refused write buys time");
      assert.equal(await real!.driver.swap(share, 1, film(2)), true);
      assert.ok((await left()) > TTL - 10, "a new version does");
    } finally { real!.stop(); }
  });
});

test("one version, many writers: exactly one gets it, whether they share a process or not", async () => {
  const at = place(), gate = place(), { share } = newFilmId();
  await new FileDriver(at).swap(share, 0, film());
  const wins = await apart([1, 2, 3, 4, 5, 6].map((i) => [at, share, String(i), gate]), `const { FileDriver, pack } = await import("./lib/mcp/store.ts"); const [at, share, i, gate] = process.argv.slice(1), d = new FileDriver(at); let won = [];
    await ready(gate, 6);
    for (let v = 1; v <= 40; v++) { while (((await d.read(share))?.version ?? 0) < v) await new Promise((ok) => setTimeout(ok, 1)); if (await d.swap(share, v, pack(v + 1, "ab".repeat(32), new Uint8Array([v + 1, +i])))) { won.push(v); await new Promise((ok) => setTimeout(ok, 5)); } } console.log(JSON.stringify(won));`);
  assert.deepEqual((wins as unknown as number[][]).flat().sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i + 1), "no version was written twice, and none was lost");
  assert.ok((wins as unknown as number[][]).filter((w) => w.length).length > 1, "they really took turns");
  assert.equal((await new FileDriver(at).read(share))!.version, 41);
});

test("clearing out while others write: the bound holds, the newest stay, and no write is lost on the way", async () => {
  const at = place(), gate = place(), made = (await apart([1, 2, 3, 4].map(() => [at, gate]), `const { FileDriver, newFilmId, pack } = await import("./lib/mcp/store.ts"); const d = new FileDriver(process.argv[1], 5), out = [];
    await ready(process.argv[2], 4);
    for (let i = 0; i < 25; i++) { const { share } = newFilmId(); if (!(await d.swap(share, 0, pack(1, "ab".repeat(32), new Uint8Array(2000))))) throw new Error("refused"); out.push(share); } console.log(JSON.stringify(out));`)) as unknown as string[][];
  const d = new FileDriver(at, 5), kept = (await Promise.all(made.flat().map(async (s) => ((await d.read(s)) ? s : null)))).filter(Boolean);
  assert.equal(kept.length, 5);
  const db = new DatabaseSync(join(at, "films.db"));
  assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
  assert.equal(db.prepare("SELECT count(*) AS n FROM films").get()!.n, 5);
  db.close();
  assert.ok(kept.some((s) => made.some((m) => m.at(-1) === s)));
});

test("a writer that dies frees its turn, and one that stalls is waited for, then reported, never overruled", async () => {
  const at = place(), d = new FileDriver(at, 500, Date.now, 150), { share } = newFilmId();
  await d.swap(share, 0, film());
  const holder = spawn(process.execPath, ["--no-warnings", "-e", `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("BEGIN IMMEDIATE"); db.exec("UPDATE films SET version = 99"); console.log("holding"); setInterval(() => {}, 1000);`, join(at, "films.db")], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => holder.stdout.once("data", ok));
  await assert.rejects(d.swap(share, 1, film(2)), /busy/);
  assert.equal((await d.read(share))!.version, 1, "reading goes on, and sees nothing half done");
  await new Promise((ok) => { holder.on("exit", ok); holder.kill("SIGKILL"); });
  assert.equal(await d.swap(share, 1, film(2)), true);
  assert.equal((await d.read(share))!.version, 2);
});

test("a film lasts seven days from its last change, and reading it buys no time", async () => {
  for (const kind of ["fs", "warm"]) {
    let now = 1_000_000;
    const disk = new FileDriver(place(), 500, () => now), d: Driver = kind === "fs" ? disk : new WarmDriver(disk), { share } = newFilmId();
    await d.swap(share, 0, film());
    now += 6 * day; assert.equal((await d.read(share))!.version, 1);
    now += day; assert.equal(await d.read(share), null, `${kind}: gone, although it was read yesterday`);
    if (d instanceof WarmDriver) assert.equal(d.size, 0, "memory lets go as well");
    assert.equal(await d.swap(share, 1, film(2)), false, "and cannot be written to");
    assert.equal(await d.swap(share, 0, film()), true);
    now += 6 * day; await d.swap(share, 1, film(2)); now += 6 * day;
    assert.equal((await d.read(share))!.version, 2, "a change starts the week again");
  }
});

test("a warm instance believes the disk and not its memory", async () => {
  const at = place(), a = new WarmDriver(new FileDriver(at), 1), b = new WarmDriver(new FileDriver(at), 1), { share } = newFilmId(), other = newFilmId().share;
  assert.equal(await a.swap(share, 0, film()), true);
  assert.equal((await b.read(share))!.version, 1);
  const race = await Promise.all([a.swap(share, 1, film(2, 7)), b.swap(share, 1, film(2, 8))]);
  assert.equal(race.filter(Boolean).length, 1);
  const won = race[0] ? 7 : 8;
  for (const d of [a, b]) assert.deepEqual([...(await d.read(share))!.data!], [2, won], "both see the one that was written");
  await a.swap(share, 2, film(3));
  assert.equal((await b.read(share))!.version, 3, "a version that was in memory is not served once it has passed");
  assert.equal((await b.read(share, film(3).tag))!.data, null);
  await a.swap(other, 0, film());
  assert.equal(a.size, 1);
  assert.deepEqual([...(await a.read(share))!.data!], [3, 1], "pushed out of memory, still on disk");
  assert.equal(await a.swap(share, 3, film(4)), true, "and its version is still checked");
  // A disk that refuses or fails is not talked over.
  const full: Driver = { name: "fs", read: async () => null, swap: async () => { throw new Error("no space"); } }, w = new WarmDriver(full);
  await assert.rejects(w.swap(share, 0, film()), /no space/);
  assert.deepEqual([await w.read(share), w.size], [null, 0]);
  const no = new WarmDriver({ ...full, swap: async () => false });
  assert.deepEqual([await no.swap(share, 0, film()), no.size], [false, 0]);
});

test("ids are checked, and the environment picks the store", async () => {
  await assert.rejects(new FileDriver(place()).read("../../etc/passwd"));
  assert.deepEqual([{}, { VERCEL: "1" }, { VERCEL: "1", UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: "placeholder" }, { VERCEL: "1", ALTCUTS_STORE: "fs" }].map((e) => pickDriver(e).name), ["fs", "warm", "redis", "fs"]);
});

test("the time is read once the lock is held: a film that expired during the wait takes no more changes", async () => {
  const dir = place(), { share } = newFilmId(), go = join(dir, "go"), over = join(dir, "over"), start = Date.now();
  const store = new FileDriver(dir, 500, () => (existsSync(over) ? start + 8 * day : start));
  assert.equal(await store.swap(share, 0, film(1)), true);
  const holder = apart([[join(dir, "films.db"), go, over]], `const [file, go, over] = process.argv.slice(1), { DatabaseSync } = await import("node:sqlite"), { existsSync, writeFileSync } = await import("node:fs"), db = new DatabaseSync(file);
    db.exec("BEGIN IMMEDIATE"); writeFileSync(file + ".held", "");
    while (!existsSync(go)) await new Promise((ok) => setTimeout(ok, 2));
    await new Promise((ok) => setTimeout(ok, 200)); writeFileSync(over, ""); db.exec("COMMIT"); console.log("true");`);
  while (!existsSync(join(dir, "films.db.held"))) await new Promise((ok) => setTimeout(ok, 2));
  writeFileSync(go, "");
  assert.equal(await store.swap(share, 1, film(2)), false);
  await holder;
  assert.equal(await store.read(share), null);
});
