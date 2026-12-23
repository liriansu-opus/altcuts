import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { inspect } from "node:util";
import { cutsOf } from "../lib/cut/meta.ts";
import { MAX_PACKED, inspectFilm, unpackFilm } from "../lib/mcp/gate.ts";
import { MAX_REQUEST, RedisDriver, TTL, newFilmId, pack, pickDriver } from "../lib/mcp/store.ts";
import { agent, answerFirst } from "./helpers/agent.ts";
import { withFilm } from "./helpers/films.ts";
import { TOKEN, redisServer, standIn, type Upstash } from "./helpers/redis.ts";

const real = await redisServer(), fake = await standIn();
after(() => { real?.stop(); fake.stop(); });
/** The same promises, kept by the stand-in on every machine and by a real Redis where there is one. */
const onBoth = (name: string, job: (db: Upstash) => Promise<void>) => test(name, async (t) => {
  await t.test("stand-in", () => job(fake));
  await t.test("redis-server", { skip: real ? false : "no redis-server on this machine" }, () => job(real!));
});
const OWNER = "ab".repeat(32), film = (version = 1, byte = 1) => pack(version, OWNER, new Uint8Array([version, byte]));
/** Run a job and collect what it writes to the console. */
async function heard<T>(job: () => T | Promise<T>): Promise<{ out: T; lines: string[] }> {
  const { warn, error } = console, lines: string[] = [];
  console.warn = console.error = (...a: unknown[]) => void lines.push(a.map((x) => (typeof x === "string" ? x : inspect(x))).join(" "));
  try { return { out: await job(), lines }; } finally { Object.assign(console, { warn, error }); }
}

onBoth("a film made on one instance is there on the next, and so is every change", async (db) => {
  const a = agent(db.driver()), b = agent(db.driver()), { filmId, shareId } = await a.call("create_film");
  assert.equal((await b.films(shareId)).status, 200, "no 404 on an instance that never saw it");
  assert.equal((await b.call("get_film", { filmId })).version, 1);
  // Edits take turns between the two, and after each one both have it, however often they have read before.
  for (let i = 0; i < 4; i++) {
    const cut = await [a, b][i % 2].call("propose_cut", { filmId, expectedVersion: i + 1, ...answerFirst(`Edit ${i}`) });
    assert.deepEqual([cut.failed, cut.version], [false, i + 2], JSON.stringify(cut));
    for (const at of [a, b]) {
      const res = await at.films(shareId), tag = res.headers.get("etag")!;
      assert.deepEqual([res.status, res.headers.get("x-cut-version")], [200, String(i + 2)]);
      await withFilm((doc) => assert.deepEqual(cutsOf(doc.graph()).slice(3).map((c) => c.name), Array.from({ length: i + 1 }, (_, n) => `Edit ${n}`)), await unpackFilm(new Uint8Array(await res.arrayBuffer())));
      assert.equal((await at.films(shareId, tag)).status, 304);
    }
  }
  await db.ask("DEL", `altcuts:film:${shareId}`);
  for (const at of [a, b]) {
    assert.equal((await at.films(shareId)).status, 404, "a film that is gone is not served from memory");
    assert.equal((await at.call("propose_cut", { filmId, ...answerFirst("Late") })).error, "unknown_film");
  }
});

onBoth("of two instances that write over the same version one wins, and the other is told or tries again", async (db) => {
  const [a, b] = [db.driver(), db.driver()], { share } = newFilmId();
  assert.deepEqual((await Promise.all([a.swap(share, 0, film(1, 7)), b.swap(share, 0, film(1, 8))])).filter(Boolean).length, 1);
  for (let v = 1; v < 20; v++) {
    const won = await Promise.all([a, b, a, b].map((d, i) => d.swap(share, v, film(v + 1, i))));
    assert.equal(won.filter(Boolean).length, 1, `version ${v + 1} was written once`);
    for (const d of [a, b]) assert.deepEqual([...(await d.read(share))!.data!], [v + 1, won.indexOf(true)]);
  }
  assert.equal(await b.swap(share, 3, film(4)), false, "an old version is never written over a new one");

  // The same through the tools. Without a queue in common, only the store keeps the writers apart.
  Object.defineProperty(globalThis, "__altcutsTurns", { get: () => new Map(), set() {}, configurable: true });
  try {
    const desks = [0, 1, 2, 3].map(() => agent(db.driver())), { filmId, shareId } = await desks[0].call("create_film");
    const strict = await Promise.all(desks.map((d, i) => d.call("propose_cut", { filmId, expectedVersion: 1, ...answerFirst(`Strict ${i}`) })));
    assert.deepEqual(strict.map((c) => c.error ?? "written").sort(), ["version_conflict", "version_conflict", "version_conflict", "written"]);
    const free = await Promise.all(desks.map((d, i) => d.call("propose_cut", { filmId, ...answerFirst(`Free ${i}`) })));
    assert.deepEqual(free.map((c) => c.version).sort(), [3, 4, 5, 6], JSON.stringify(free.filter((c) => c.failed)));
    await withFilm((doc) => {
      assert.deepEqual(cutsOf(doc.graph()).slice(4).map((c) => c.name).sort(), ["Free 0", "Free 1", "Free 2", "Free 3"]);
      assert.deepEqual(inspectFilm(doc), []);
    }, await unpackFilm((await db.driver().read(shareId))!.data!));
  } finally { delete (globalThis as { __altcutsTurns?: unknown }).__altcutsTurns; }
});

onBoth("a film is kept as long as was asked, counted from its last change", async (db) => {
  const { share } = newFilmId(), d = db.driver(100), left = async () => Number(await db.ask("TTL", `altcuts:film:${share}`));
  await d.swap(share, 0, film());
  assert.ok((await left()) > 90 && (await left()) <= 100);
  await db.driver(5000).read(share);
  assert.equal(await db.driver(5000).swap(share, 9, film(10)), false);
  assert.ok((await left()) <= 100, "neither reading nor a refused write buys time");
  await db.driver(5000).swap(share, 1, film(2));
  assert.ok((await left()) > 4990, "a change does");
  await db.driver().swap(share, 2, film(3));
  assert.ok((await left()) > TTL - 10 && (await left()) <= TTL, "a week by default");
});

onBoth("a full film fits, and one that is too large is never sent", async (db) => {
  const { share } = newFilmId(), d = db.driver(), full = pack(1, OWNER, new Uint8Array(randomBytes(MAX_PACKED)));
  assert.equal(await d.swap(share, 0, full), true);
  assert.ok(db.seen.at(-1)!.bytes < MAX_REQUEST && MAX_REQUEST < 10_000_000 / 2, "far below what Upstash takes");
  assert.deepEqual((await db.driver().read(share))!.data, full.data);
  const sent = db.seen.length;
  await assert.rejects(d.swap(share, 1, pack(2, OWNER, new Uint8Array(MAX_REQUEST))), /too large/);
  assert.equal(db.seen.length, sent);
  assert.equal((await d.read(share))!.version, 1, "what was there is still there");
});

test("every read and write is one EVAL, never a plain read or EVAL_RO, which a replica that is behind may answer", async () => {
  const { share } = newFilmId(), d = fake.driver(), from = fake.seen.length;
  await d.read(share); await d.swap(share, 0, film()); await d.read(share, film().tag);
  const sent = fake.seen.slice(from).map((s) => s.command);
  assert.deepEqual(sent.map((c) => [c[0], c[2], c[3]]), Array.from({ length: 3 }, () => ["EVAL", "1", `altcuts:film:${share}`]));
  // Upstash bills one command for the script and one for each call in it. The README and the free plan count on these.
  assert.deepEqual(sent.map((c) => 1 + c[1].split("redis.call(").length - 1), [2, 4, 2]);
  assert.ok(!sent.some((c) => c[1].includes("no-writes")));
});

test("the environment picks Redis only with an address and a token that belong together", async () => {
  const up = { UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: TOKEN }, kv = { KV_REST_API_URL: fake.url, KV_REST_API_TOKEN: TOKEN }, dead = "http://127.0.0.1:9", { share } = newFilmId();
  /** Which store it is, whether it really answers, and what was said about it. */
  const pick = async (env: Record<string, string>) => {
    const { out, lines } = await heard(() => pickDriver(env));
    assert.ok(!lines.join().includes("127.0.0.1") && !lines.join().includes(TOKEN) && !lines.join().includes("half-a-secret"), "names only");
    return [out.name, out.name === "redis" ? await out.read(share).then(() => "answers", () => "fails") : "", lines.map((l) => /altcuts store: (\w+)/.exec(l)![1]).join()];
  };
  assert.deepEqual(await pick(up), ["redis", "answers", ""]);
  assert.deepEqual(await pick(kv), ["redis", "answers", ""], "the names the Vercel Marketplace sets");
  assert.deepEqual(await pick({ ...up, KV_REST_API_URL: dead, KV_REST_API_TOKEN: "other" }), ["redis", "answers", ""], "the first pair goes first");
  assert.deepEqual(await pick({ ...kv, UPSTASH_REDIS_REST_URL: dead }), ["redis", "answers", ""], "half a pair is passed over, not mixed with the other");
  assert.deepEqual(await pick({ ...kv, UPSTASH_REDIS_REST_TOKEN: "half-a-secret" }), ["redis", "answers", ""]);
  assert.deepEqual(await pick({ UPSTASH_REDIS_REST_URL: ` ${fake.url}\n`, UPSTASH_REDIS_REST_TOKEN: `${TOKEN}\n` }), ["redis", "answers", ""], "pasted with a line break");
  assert.deepEqual(await pick({}), ["fs", "", ""]);
  assert.deepEqual(await pick({ VERCEL: "1", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: " " }), ["warm", "", ""]);
  assert.deepEqual(await pick({ UPSTASH_REDIS_REST_URL: fake.url }), ["fs", "", "UPSTASH_REDIS_REST_TOKEN"]);
  assert.deepEqual(await pick({ VERCEL: "1", KV_REST_API_TOKEN: "half-a-secret" }), ["warm", "", "KV_REST_API_URL"]);
  assert.deepEqual(await pick({ UPSTASH_REDIS_REST_URL: fake.url, KV_REST_API_TOKEN: "half-a-secret" }), ["fs", "", "UPSTASH_REDIS_REST_TOKEN,KV_REST_API_URL"]);
  assert.deepEqual(await pick({ ...up, ALTCUTS_STORE: "fs" }), ["fs", "", ""]);
});

test("the time a film is kept can be set, within reason, and the agent is told the real one", async () => {
  const env = { UPSTASH_REDIS_REST_URL: fake.url, UPSTASH_REDIS_REST_TOKEN: TOKEN };
  for (const [said, ttl, told] of [["", TTL, "7 days"], ["86400", 86400, "1 day"], ["129600", 129600, "36 hours"], ["90", 90, "90 seconds"], ["2592000", 2592000, "30 days"]] as const) {
    const { out, lines } = await heard(() => pickDriver({ ...env, ALTCUTS_REDIS_TTL_SECONDS: said }));
    assert.deepEqual([out.ttl, lines], [ttl, []]);
    const { kept, shareId } = await agent(out).call("create_film");
    assert.equal(kept, `${told} after the last change, on every instance of this server.`);
    assert.ok(Math.abs(Number(await fake.ask("TTL", `altcuts:film:${shareId}`)) - ttl) <= 2);
  }
  for (const said of ["0", "-1", "59", "2592001", "7d", "1e5", "3600.5", "Infinity"]) {
    const { out, lines } = await heard(() => pickDriver({ ...env, ALTCUTS_REDIS_TTL_SECONDS: said }));
    assert.deepEqual([out.ttl, lines.length], [TTL, 1], said);
  }
});

test("whatever goes wrong, neither the address nor the token gets out", async () => {
  const host = "private-db.invalid", token = "very-secret-value", { share, film: filmId } = newFilmId();
  const echo = await standIn();
  try {
    echo.fail({ status: 401, body: JSON.stringify({ error: `WRONGPASS ${token} at https://${host}` }) });
    const cases: Record<string, RedisDriver> = {
      "no such host": new RedisDriver(`https://${host}`, token),
      "not an address": new RedisDriver(`${host}/${token}`, token),
      "a name and password in the address": new RedisDriver(`https://user:${token}@${host}`, token),
      "a token that cannot be a header": new RedisDriver(`https://${host}`, `${token}\n${token}`),
      "an answer that quotes it": new RedisDriver(echo.url, token),
    };
    for (const [what, d] of Object.entries(cases)) {
      const { out, lines } = await heard(async () => {
        const failed = await d.read(share).then(() => assert.fail("it answered"), (e: Error) => e), a = agent(d), res = await a.films(share);
        assert.equal(res.status, 503, "a store that is down is not a film that is gone");
        const calls = [await a.call("create_film"), await a.call("propose_cut", { filmId, ...answerFirst("Any") })];
        assert.deepEqual(calls.map((c) => c.error), ["server_error", "server_error"]);
        return [inspect(failed, { depth: 9 }), inspect(d, { depth: 9, showHidden: true }), JSON.stringify(d), await res.text(), JSON.stringify([...res.headers]), JSON.stringify(calls)];
      });
      assert.equal(lines.length, 3, "it is logged");
      for (const text of [...out, ...lines]) assert.ok(!text.includes(token) && !text.includes(host) && !text.includes(new URL(echo.url).host), `${what}: ${text}`);
    }
    echo.fail({ status: 200, body: "<html>" });
    await assert.rejects(echo.driver().read(share), /^Error: The film store answered 200\.$/);
  } finally { echo.stop(); }
});
