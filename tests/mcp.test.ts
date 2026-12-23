import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnoseProposal, validateProposal } from "../lib/cut/assemble.ts";
import { CutDoc } from "../lib/cut/doc.ts";
import { cutsOf } from "../lib/cut/meta.ts";
import { gunzip, gzip } from "../lib/cut/pack.ts";
import { resolve } from "../lib/cut/resolve.ts";
import { unpackCut } from "../lib/cut/share.ts";
import { MAX_BYTES, MAX_PACKED, inspectFilm, readFilm, unpackFilm } from "../lib/mcp/gate.ts";
import { INSTRUCTIONS } from "../lib/mcp/guide.ts";
import { Limiter, allowedOrigin, newLimits, siteOf } from "../lib/mcp/guard.ts";
import { FileDriver, WarmDriver, newFilmId, pack, readFilmId, type Driver } from "../lib/mcp/store.ts";
import { agent, answerFirst, request, type Answer } from "./helpers/agent.ts";
import { SQL, film as bytes, open, scratch, withFilm } from "./helpers/films.ts";

const place = scratch(), fresh = () => new FileDriver(place()), graph = await withFilm((doc) => doc.graph());

test("an agent makes a film, reads it, adds a cut, and gets links that need nothing else", async () => {
  const r = agent(fresh()), made = await r.call("create_film");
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
  await withFilm(async (doc) => { const again = await unpackCut(doc, new URL(cut.permalinkUrl).hash.slice(3)); assert.equal(+resolve(doc.graph(), again.switches).duration.toFixed(2), cut.durationSec); });
});

test("the share link can look and never write, and what it gets holds nothing that can", async () => {
  for (const store of [fresh(), new WarmDriver(fresh())]) {
    const r = agent(store), { shareId, filmId } = await r.call("create_film"), secret = filmId.split(".")[1], { owner } = readFilmId(filmId)!;
    for (const id of [shareId, `${shareId}.${newFilmId().share}`, filmId.replace(/.$/, (c: string) => (c === "A" ? "Q" : "A"))]) {
      const no = await r.call("propose_cut", { filmId: id, ...answerFirst("Nope") });
      assert.equal(no.failed, true);
      assert.ok(["read_only", "unknown_film"].includes(no.error), no.error);
    }
    await r.call("propose_cut", { filmId, ...answerFirst("Mine") });
    const res = await r.films(shareId), packed = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([res.status, res.headers.get("content-type"), res.headers.get("content-length")], [200, "application/gzip", String(packed.length)]);
    const seen = [JSON.stringify([...res.headers]), Buffer.from(packed).toString("latin1"), Buffer.from(await gunzip(packed, MAX_BYTES)).toString("latin1")];
    assert.ok(seen[2].startsWith("SQLite format 3") && seen[2].includes("Mine"), "this is the film, unpacked");
    for (const text of seen) for (const word of [secret, owner, filmId, "writeToken"]) assert.ok(!text.includes(word), word);
    await withFilm((doc) => assert.ok(!JSON.stringify(["film", "assets", "events", "nodes", "overlays", "locks", "revisions"].map((t) => doc.rows(`SELECT * FROM ${t}`))).includes(secret)), await gunzip(packed, MAX_BYTES));
    assert.ok(!JSON.stringify((await store.read(shareId))).includes(secret), "the store never had it");
    assert.equal((await r.films(filmId)).status, 404, "an address that can write is no address to look at");
    assert.equal((await r.films(`${shareId}.`)).status, 404);
  }
});

test("every bundled cut can be checked, by name or as the newest, and its link opens that very cut", async () => {
  const r = agent(fresh()), { filmId } = await r.call("create_film");
  const see = async (cutId?: string) => {
    const c = await r.call("check_cut", { filmId, ...(cutId ? { cutId } : {}) });
    assert.deepEqual([c.failed, c.problems, c.warnings], [false, [], []], JSON.stringify(c));
    await withFilm(async (doc) => {
      const hash = new URL(c.permalinkUrl).hash.slice(3), again = await unpackCut(doc, hash), plan = resolve(doc.graph(), again.switches);
      assert.deepEqual([again.name, +plan.duration.toFixed(2), plan.lines.map((l) => l.text).join(" "), c.editorUrl.endsWith(`#p=${hash}`)], [c.name, c.durationSec, c.transcript, true]);
      if (c.cutId in { opus: 1, gpt: 1, gemini: 1 }) assert.deepEqual([again.id, cutsOf(doc.graph()).length], [c.cutId, 3], "no copy of it is made");
    });
    return c.cutId;
  };
  assert.deepEqual([await see(), await see("opus"), await see("gpt"), await see("gemini")], ["gemini", "opus", "gpt", "gemini"]);
  const mine = await r.call("propose_cut", { filmId, ...answerFirst("Mine") });
  assert.deepEqual([await see(), await see("gpt"), await see("opus")], [mine.cutId, "gpt", "opus"]);
  const none = await r.call("propose_cut", { filmId, title: "Same", bet: "Nothing.", changes: [] });
  assert.equal(none.failed, true, "a proposal still has to change something");
  assert.equal((await r.call("get_film", { filmId })).version, 2);
  assert.deepEqual((await r.call("check_cut", { filmId, cutId: "lost" })).cuts.length, 4);
});

test("a cut that no link can hold is still written and checked, and says so", async () => {
  const store = fresh(), { film: filmId, share } = newFilmId();
  await withFilm(async (doc) => {
    doc.edit("x", () => { doc.addOption(doc.graph(), "sw_hook", { key: "odd", label: "Odd", origin: "ai", slices: [{ sound: "hook_cold", picture: "hook_cold", in: [0, 1], out: [1, 1] }] }); return doc.saveCut({ name: "Odd", origin: "ai", switches: { ...cutsOf(doc.graph())[0].switches, sw_hook: "odd" } }); });
    await store.swap(share, 0, pack(1, readFilmId(filmId)!.owner, await gzip(doc.export())));
  });
  const r = agent(store), odd = (await r.call("get_film", { filmId })).cuts.at(-1).cutId, link = (c: Answer) => [c.failed, c.permalinkUrl, c.editorUrl, c.warnings.filter((w: string) => /permalink/.test(w)).length];
  const cut = await r.call("propose_cut", { filmId, title: "On top", bet: "Built on it.", base: odd, changes: [{ switch: "sw_proof", use: "gpt" }] });
  assert.deepEqual(link(cut), [false, null, `http://localhost:3000/?film=${share}`, 1]);
  assert.deepEqual([cut.version, (await store.read(share))!.version], [2, 2], "one write, reported as one");
  const check = await r.call("check_cut", { filmId, cutId: cut.cutId });
  assert.deepEqual(link(check), [false, null, `http://localhost:3000/?film=${share}`, 1]);
  assert.deepEqual([check.durationSec, check.transcript, check.segments.length > 3, check.problems], [cut.durationSec, cut.transcript, true, []], "the diagnosis is whole");
});

test("no film stays open on the server, whichever way a call ends", async () => {
  const none = (what: string) => assert.equal(open.size, 0, what), store = fresh(), r = agent(store), { filmId, shareId } = await r.call("create_film");
  none("create_film");
  for (const cutId of [undefined, "gpt", "lost"]) await r.call("check_cut", { filmId, cutId });
  await r.call("get_film", { filmId }); await r.films(shareId);
  none("reading");
  await r.call("propose_cut", { filmId, ...answerFirst("One") });
  none("a cut that was written");
  await r.call("propose_cut", { filmId, title: "x", bet: "y", changes: [{ switch: "sw_nope", use: "gpt" }] });
  await r.call("propose_cut", { filmId, ...answerFirst("Late"), expectedVersion: 1 });
  none("a cut that was refused");
  // Two writers keep getting there first.
  let lost = 0;
  const slow: Driver = { name: "fs", read: (s, k) => store.read(s, k), swap: async (s, e, k) => (lost++ < 2 ? false : store.swap(s, e, k)) };
  assert.equal((await agent(slow).call("propose_cut", { filmId, ...answerFirst("Again") })).version, 3);
  assert.equal(lost, 3);
  none("a write that had to be tried again");
  const { error } = console; console.error = () => {};
  try { assert.equal((await agent({ ...slow, swap: async () => { throw new Error("no space"); } }).call("propose_cut", { filmId, ...answerFirst("Fails") })).error, "server_error"); } finally { console.error = error; }
  none("a store that failed");
  // A stored film that cannot be read: not SQLite at all, not a .cut, and one from another version, found out halfway into opening.
  const { film, share } = newFilmId(), other = new SQL.Database(); other.run("CREATE TABLE a (b)");
  const halfway = await withFilm((doc) => { doc.db.run("UPDATE film SET schema_version = 'cutfile/v9'"); return doc.export(); }), all = [new Uint8Array(4096).fill(65), other.export(), halfway];
  other.close();
  console.error = () => {};
  try { for (let i = 0; i < all.length; i++) { await store.swap(share, i, pack(i + 1, readFilmId(film)!.owner, await gzip(all[i]))); assert.equal((await r.call("get_film", { filmId: film })).failed, true, `film ${i}`); none(`a stored film that cannot be opened: ${i}`); } } finally { console.error = error; }
});

test("a version that was named and has passed is a conflict, and says where the film is now", async () => {
  const r = agent(fresh()), { filmId } = await r.call("create_film");
  assert.equal((await r.call("propose_cut", { filmId, ...answerFirst("One"), expectedVersion: 1 })).version, 2);
  const late = await r.call("propose_cut", { filmId, ...answerFirst("Two"), expectedVersion: 1 });
  assert.deepEqual([late.failed, late.error, late.version], [true, "version_conflict", 2]);
  const race = await Promise.all(["A", "B", "C"].map((t) => r.call("propose_cut", { filmId, ...answerFirst(t), expectedVersion: 2 })));
  assert.equal(race.filter((c) => !c.failed).length, 1);
  assert.equal((await r.call("get_film", { filmId })).cuts.length, 5);
});

test("a wrong proposal says exactly what is wrong, writes nothing, and leaves the forgiving check as it was", async () => {
  const g = graph, wrong = {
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

  const r = agent(fresh()), { filmId } = await r.call("create_film"), no = await r.call("propose_cut", { filmId, ...wrong, changes: wrong.changes.slice(0, 4) });
  assert.deepEqual([no.failed, no.error, no.problems.length], [true, "invalid_proposal", 6]);
  const twin = await r.call("propose_cut", { filmId, title: "Same", bet: "Same.", base: "opus", changes: ["sw_hook", "sw_body", "sw_proof", "sw_turn"].map((s) => ({ switch: s, use: "opus" })) });
  assert.match(twin.problems[0], /same film as "Opus 5\.6"/);
  assert.equal((await r.call("get_film", { filmId })).version, 1);
});

/** The bundled film after somebody else's tool has been at it. */
const made = (sql: string) => { const db = new SQL.Database(new Uint8Array(bytes)); try { db.run("PRAGMA foreign_keys = OFF"); db.exec(sql); return db.export(); } finally { db.close(); } };

test("a take that is shorter than the lines in it is caught before anything is written", () => withFilm((doc) => {
  assert.match(diagnoseProposal(doc.graph(), { title: "T", bet: "b", changes: [{ switch: "sw_ending", build: { label: "L", lines: [{ sound: "hook_slow", line: "survived" }] } }] }, "ai", "opus").problems[0], /outside "hook_slow", which is 3\.00s long/);
  assert.ok(inspectFilm(doc).some((p) => p.includes('but "hook_slow" is 3.00s long')));
}, made("UPDATE assets SET duration_num = 3, duration_den = 1 WHERE id = 'hook_slow'")));

test("films that are too large, not SQLite, not a .cut, or do not add up are refused", async () => {
  await assert.rejects(unpackFilm(new Uint8Array(MAX_BYTES + 1)), /8 MB/);
  await assert.rejects(unpackFilm(await gzip(new Uint8Array(MAX_BYTES + 1))), /unpacked, is more than/);
  await assert.rejects(unpackFilm(new Uint8Array(1024 * 1024 + 1).fill(0x1f).fill(0x8b, 1, 2)), /1 MB/);
  await assert.rejects(unpackFilm(new Uint8Array(4096).fill(65)), /not a SQLite/);
  await assert.rejects(unpackFilm(bytes.slice(0, 100)), /not a SQLite/);
  assert.deepEqual(await gunzip(await gzip(bytes), MAX_BYTES), bytes);
  const other = new SQL.Database(); other.run("CREATE TABLE a (b)");
  assert.throws(() => CutDoc.open(SQL, other.export()), /not a \.cut/);
  other.close();
  assert.deepEqual(await withFilm(inspectFilm), []);
  const break_ = (sql: string) => withFilm((d) => inspectFilm(d).join("\n"), made(sql));
  assert.match(await break_("UPDATE nodes SET asset_id = 'ghost' WHERE asset_id = 'hook_cold'"), /missing row of assets/);
  assert.match(await break_("UPDATE nodes SET option_key = 'other' WHERE parent_id = 'sw_hook' AND option_key = 'gpt'"), /option "gpt" of "sw_hook", which does not exist/);
  // The end of a clip is its out point, or what its length makes of it. Both are held against the take.
  assert.match(await break_("UPDATE nodes SET out_num = 900, out_den = 1 WHERE asset_id = 'hook_cold'"), /ends at 900\.00s/);
  assert.match(await break_("UPDATE nodes SET out_num = NULL, out_den = NULL, duration_num = 900, duration_den = 1 WHERE asset_id = 'hook_cold'"), /ends at 9\d\d\.\d\ds, but "hook_cold" is/);
  assert.match(await break_("UPDATE nodes SET out_num = NULL, out_den = NULL, duration_num = NULL, duration_den = NULL WHERE asset_id = 'hook_cold'"), /neither an out point nor a length/);
  assert.match(await break_("UPDATE nodes SET in_num = NULL, in_den = NULL WHERE asset_id = 'hook_cold'"), /no in point/);
  assert.match(await break_("UPDATE events SET out_num = 900, out_den = 1 WHERE asset_id = 'hook_cold'"), /Event ".+" ends at 900\.00s, but "hook_cold" is/);
  assert.match(await break_("UPDATE events SET in_num = -1 WHERE asset_id = 'hook_cold'"), /Event ".+" ends before it starts/);
  assert.equal(open.size, 0);
});

test("a file is looked at before it is changed: anything a .cut never has keeps it shut", async () => {
  for (const [sql, why] of [
    ["CREATE TRIGGER t AFTER UPDATE ON film BEGIN DELETE FROM nodes; END", /triggers, views or virtual/], ["CREATE VIEW v AS SELECT 1", /triggers, views or virtual/],
    ["ALTER TABLE film RENAME TO f; CREATE VIEW film AS SELECT * FROM f", /triggers, views or virtual/], ["DROP TABLE locks", /no locks table/], ["PRAGMA application_id = 7", /not a \.cut/],
    ["UPDATE film SET schema_version = 'cutfile/v9'", /Unsupported \.cut version/],
    ["WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100001) INSERT INTO blobs (sha256, mime, byte_length, data) SELECT i, '', 0, x'' FROM n", /more than 100000 rows in blobs/],
  ] as const) { const file = made(sql); assert.throws(() => CutDoc.open(SQL, file), why, sql); assert.equal(open.size, 0, sql); }
});

test("a download is cut off at the limit, before it is unpacked", async () => {
  const flood = (head: number[]) => {
    const seen = { sent: 0, cancelled: false };
    return { seen, res: new Response(new ReadableStream({ pull(c) { const part = new Uint8Array(65_536); if (!seen.sent) part.set(head); seen.sent += part.length; c.enqueue(part); }, cancel() { seen.cancelled = true; } })) };
  };
  for (const [head, most] of [[[0x1f, 0x8b], MAX_PACKED], [[0x53], MAX_BYTES]] as const) {
    const { seen, res } = flood([...head]);
    await assert.rejects(readFilm(res), /is more than/);
    assert.ok(seen.cancelled && seen.sent <= most + 4 * 65_536, `${seen.sent} of ${most}`);
  }
  assert.deepEqual(await readFilm(new Response(await gzip(bytes) as Uint8Array<ArrayBuffer>)), bytes);
});

test("only our own pages may call from a browser", async () => {
  const from = (origin: string | null, env: Record<string, string | undefined> = {}, host = "localhost:3000") => allowedOrigin(new Request("http://localhost:3000/api/mcp", { headers: { host, ...(origin === null ? {} : { origin }) } }), env);
  for (const ok of [null, "https://altcuts.vercel.app", "http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:8080"]) assert.equal(from(ok), true, String(ok));
  for (const no of ["https://evil.example", "null", "http://altcuts.vercel.app", "https://altcuts.vercel.app.evil.example", "http://localhost.evil.example", "http://localhost@evil.example", "https://altcuts.vercel.app/x", ""]) assert.equal(from(no), false, no);
  assert.equal(from("http://evil.example:3000", {}, "evil.example:3000"), false, "a name pointed at this machine is not this machine");
  assert.equal(from("http://192.168.1.9:3000", {}, "192.168.1.9:3000"), true);
  assert.equal(from("https://preview.vercel.app", { VERCEL: "1" }, "preview.vercel.app"), true);
  assert.equal(from("https://my.example", { NEXT_PUBLIC_SITE_URL: "https://my.example" }), true);
  // In production a page on localhost is someone else's page, unless that is where the app itself runs.
  for (const env of [{ VERCEL: "1" }, { NODE_ENV: "production" }, { VERCEL: "1", NODE_ENV: "production" }]) for (const no of ["http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:8080", "http://[::1]:3000", "https://evil.example"]) assert.equal(from(no, env, "altcuts.vercel.app"), false, `${no} in ${JSON.stringify(env)}`);
  assert.equal(from("https://altcuts.vercel.app", { VERCEL: "1", NODE_ENV: "production" }, "altcuts.vercel.app"), true);
  assert.equal(from("http://localhost:3000", { NODE_ENV: "production" }), true, "`npm start` on your own machine");
  assert.equal(from("http://localhost:5173", { NODE_ENV: "production" }), false, "another page there");

  const r = agent(fresh()), evil = await r.mcp(request("tools/call", { name: "create_film", arguments: {} }, { origin: "https://evil.example" }));
  assert.equal(evil.status, 403);
  assert.equal((await r.films("x".repeat(22))).status, 404);
  const site = (host: string, env = {}) => siteOf(new Request("http://localhost:3000/", { headers: { host } }), env);
  assert.deepEqual([site("localhost:4000"), site("preview.vercel.app", { VERCEL: "1" }), site("evil/..", { VERCEL: "1" }), site("a.example", { NEXT_PUBLIC_SITE_URL: "https://my.example/x" })], ["http://localhost:4000", "https://preview.vercel.app", "https://altcuts.vercel.app", "https://my.example"]);
});

test("too many requests get a 429 that says when to come back, and one caller cannot use up another's share", async () => {
  const one = new Limiter(2, 1000);
  assert.deepEqual([one.hit("a", 1, 0), one.hit("a", 1, 400), one.hit("a", 1, 500), one.hit("b", 1, 500), one.hit("a", 1, 1001), one.hit("a", 1, 1002)], [0, 0, 1, 0, 0, 1]);
  const r = agent(fresh(), { calls: new Limiter(100), writes: new Limiter(2), reads: new Limiter(1) }, { VERCEL: "1" }), make = (ip: string) => r.mcp(request("tools/call", { name: "create_film", arguments: {} }, { "x-forwarded-for": ip }));
  assert.deepEqual([(await make("1.1.1.1")).status, (await make("1.1.1.1")).status], [200, 200]);
  const no = await make("1.1.1.1");
  assert.equal(no.status, 429);
  assert.ok(Number(no.headers.get("retry-after")) >= 1 && Number(no.headers.get("retry-after")) <= 60);
  assert.equal((await make("2.2.2.2")).status, 200);
  assert.equal((await r.mcp(request("tools/list", {}, { "x-forwarded-for": "1.1.1.1" }))).status, 200, "reading is still allowed");
  assert.deepEqual([(await r.films("x".repeat(22))).status, (await r.films("x".repeat(22))).status], [404, 429]);
  const calls = agent(fresh(), { calls: new Limiter(1), writes: new Limiter(9), reads: new Limiter(9) });
  assert.deepEqual([(await calls.mcp(request("tools/list"))).status, (await calls.mcp(request("tools/list"))).status], [200, 429]);
  assert.equal((await agent(fresh()).mcp(request("tools/call", { name: "propose_cut", arguments: { title: "x".repeat(70_000) } }))).status, 413);
});

test("the limiter stays small, however many callers there are and whatever they ask", () => {
  const paths: [string, (l: Limiter, who: string, i: number) => number][] = [
    ["one call each", (l, who) => l.hit(who, 1, 0)], ["more than fits, in one go", (l, who) => l.hit(who, 3, 0)], ["up to the limit and over it", (l, who) => { l.hit(who, 2, 0); return l.hit(who, 1, 0); }], ["nothing", (l, who) => l.hit(who, 0, 0)],
    ["a crowd that comes back after the window", (l, who, i) => { l.hit(who, 1, 0); return l.hit(`x${i % 7}`, 1, 5000); }],
  ];
  for (const [what, ask] of paths) {
    const l = new Limiter(2, 1000);
    let top = 0;
    for (let i = 0; i < 5002; i++) { ask(l, `c${i}`, i); top = Math.max(top, l.size); }
    assert.ok(top <= 5000, `${what}: ${top}`);
    if (/fits|nothing/.test(what)) assert.equal(l.size, 0, what);
  }
  const l = new Limiter(2, 1000, 2);
  assert.deepEqual([l.hit("a", 3, 0), l.size], [1, 0], "never fits, never kept");
  l.hit("a", 1, 0); l.hit("b", 1, 1); l.hit("a", 1, 2); l.hit("c", 1, 3);
  assert.deepEqual([l.size, l.hit("a", 1, 4)], [2, 1], "whoever was quiet longest is forgotten, not whoever came first");
  assert.equal(l.hit("a", 0, 2000), 0);
  assert.equal(l.size, 1, "an empty queue is let go");
});

test("a batch is counted by what is in it", async () => {
  const limits = { calls: new Limiter(5), writes: new Limiter(3), reads: new Limiter(9) }, r = agent(fresh(), limits);
  const batch = (n: number) => r.mcp(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify(Array.from({ length: n }, (_, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "create_film", arguments: {} } }))) }));
  assert.equal((await batch(4)).status, 429, "more writes than fit");
  assert.equal(limits.writes.size, 0);
  assert.equal((await batch(9)).status, 429, "more calls than fit");
});

test("both generations of clients connect, and nothing holds a connection open", async () => {
  const r = agent(fresh()), now = (await (await r.mcp(request("server/discover"))).json()) as Answer;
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
  const r = agent(fresh()), { shareId, filmId } = await r.call("create_film"), first = await r.films(shareId), tag = first.headers.get("etag")!;
  assert.deepEqual([first.status, first.headers.get("cache-control"), first.headers.get("x-cut-version")], [200, "no-store", "1"]);
  for (const known of [tag, `W/${tag}`]) { const same = await r.films(shareId, known); assert.deepEqual([same.status, (await same.arrayBuffer()).byteLength], [304, 0]); }
  await r.call("propose_cut", { filmId, ...answerFirst("New") });
  const next = await r.films(shareId, tag);
  assert.equal(next.status, 200);
  assert.notEqual(next.headers.get("etag"), tag);
});
