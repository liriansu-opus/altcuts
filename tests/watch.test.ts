import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { happen, leave, look, net, shared, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { cutsOf } from "../lib/cut/meta.ts";
import { gzip } from "../lib/cut/pack.ts";
import { Puller, REST, Watch, linkOf, lookOnly, pace, waitOf, withoutLink } from "../lib/follow.ts";
import { open, withFilm } from "./helpers/films.ts";

afterEach(leave);

test("links, and how often a page asks", async (t) => {
  assert.equal(linkOf({ search: "", hash: "" }), null);
  assert.deepEqual(linkOf({ search: "?film=abc", hash: "#p=xyz" }), { film: "abc", cut: "xyz" });
  assert.deepEqual(linkOf({ search: "?sample=1", hash: "#p=xyz" }), { film: null, cut: "xyz" });
  assert.equal(withoutLink("https://a.example/?film=1&x=2#p=3"), "/?x=2");
  assert.deepEqual([0, 119_999, 120_000, 1_799_999, 1_800_000].map(pace), [2000, 2000, 5000, 5000, null]);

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
  // A time the server named is kept, whoever comes back in the meantime.
  asked = 0; let wait = 30_000;
  const told = new Watch(async () => { asked++; const w = wait; wait = 0; return { changed: false, wait: w }; }, () => true);
  told.wake(); await run(1000);
  for (let i = 0; i < 25; i++) { told.sleep(); told.wake(); await run(1000); }
  assert.equal(asked, 1, "not before the half minute is over");
  await run(6000);
  assert.ok(asked >= 2, "and then it goes on");
  told.stop();
});

test("a version counts as seen once it is on screen, and not before", async () => {
  const far = await shared(), p = new Puller(far.id, (url, init) => far.films(url, init));
  const first = (await p.pull()).next!;
  assert.equal(first.version, 1);
  assert.equal((await p.pull()).next!.version, 1, "showing it failed, so it is asked for again");
  p.shown(first);
  assert.deepEqual(await p.pull(), { status: 304, next: null, wait: 0 });
  await far.cut("New");
  const next = (await p.pull()).next!;
  await withFilm((doc) => assert.equal(cutsOf(doc.graph()).at(-1)!.name, "New"), next.bytes);
});

test("a request that hangs is given up, and one nobody waits for is stopped", async () => {
  const hang = (_: string, init: RequestInit) => new Promise<Response>((__, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));
  await assert.rejects(new Puller("x", hang, 30).pull(), { name: "TimeoutError" });
  const left = new AbortController(), asked = new Puller("x", hang).pull(left.signal);
  left.abort();
  await assert.rejects(asked, { name: "AbortError" });
  // A body that stops halfway is given up as well.
  const half = async (_: string, init: RequestInit) => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([0x1f, 0x8b])); init.signal!.addEventListener("abort", () => c.error(init.signal!.reason)); } }), { headers: { "x-cut-version": "1" } });
  await assert.rejects(new Puller("x", half, 30).pull(), { name: "TimeoutError" });
  const at = Date.parse("Wed, 23 Dec 2026 10:00:00 GMT");
  assert.deepEqual([null, "", "7", "0", "-3", "soon", "Wed, 23 Dec 2026 10:00:09 GMT", "Wed, 23 Dec 2026 09:00:00 GMT", "99999999999"].map((h) => waitOf(h, at)), [0, 0, 7000, 0, 0, 0, 9000, 0, 24 * 3600_000]);
});

test("a link opens on its newest cut, and falls back to the cut in the link when the server cannot help", async () => {
  const far = await shared(), cut = await far.cut("Newest"), hash = new URL(cut.editorUrl).hash;
  const see = async (to: string, films = far.films) => {
    const room = visit(to);
    net.films = films;
    await room.boot();
    const { cut, notice, shared: away } = room.state, shown = [cut?.name, away, notice?.text ?? null];
    room.unfollow(); room.doc.close();
    return shown;
  };
  const gone = async () => new Response(null, { status: 404 }), junk = async () => new Response(await gzip(new Uint8Array(9000)) as Uint8Array<ArrayBuffer>, { headers: { "x-cut-version": "4", etag: '"x"' } });
  assert.deepEqual(await see(`/?film=${far.id}`), ["Newest", true, null]);
  assert.deepEqual(await see(`/?film=${far.id}${hash}`, gone), ["Newest", true, null]);
  assert.deepEqual(await see(`/?film=${far.id}${hash}`, junk), ["Newest", true, null]);
  assert.deepEqual(await see(`/?sample=1${hash}`), ["Newest", true, null]);
  for (const [to, films, why] of [[`/?film=${far.id}`, gone, /no longer on the server/], [`/?film=${far.id}`, async () => { throw new TypeError("offline"); }, /cannot be reached right now/], ["/#p=broken", far.films, /damaged/]] as const) {
    const [name, , told] = await see(to, films as typeof far.films);
    assert.equal(name, "Opus 5.6"); assert.match(String(told), why);
  }
  assert.equal(open.size, 0);
});

test("a new version that cannot be shown is tried again, and the page never loses the one it has", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`);
  let bad = 0;
  net.films = async (url, init) => { const res = await far.films(url, init); return res.status === 200 && bad-- > 0 ? new Response(await gzip(new Uint8Array(9000).fill(1)) as Uint8Array<ArrayBuffer>, { headers: res.headers }) : res; };
  await room.boot();
  bad = 1;
  await far.cut("Second try");
  const asked = net.calls("/api/films/");
  await until("the good copy", () => room.state.cuts.at(-1)!.name === "Second try", 8000);
  assert.ok(net.calls("/api/films/") >= asked + 2 && bad < 1);
  assert.equal(open.size, 1);
});

test("a shared film turns edits away in one place, and everything else goes through", async () => {
  const done: string[] = [], room = { shared: true, base: 1, rename(to: string) { done.push(`${to} ${this.base}`); return to; }, async propose() { this.rename("inside"); return "sent"; }, play() { return "playing"; } };
  lookOnly(room, ["rename", "propose"], (name, args) => room.shared && args[0] !== "allowed" && name !== "play");
  assert.deepEqual([room.rename("no"), await room.propose(), room.play(), room.rename("allowed")], [undefined, undefined, "playing", "allowed"]);
  assert.deepEqual(done, ["allowed 1"]);
  room.shared = false;
  assert.equal(await room.propose(), "sent");
  assert.deepEqual(done, ["allowed 1", "inside 1"]);
});

test("the server says when to come back, and neither returning to the page nor waking it gets past that", async () => {
  const far = await shared(), cut = await far.cut("Linked"), room = visit(`/?film=${far.id}${new URL(cut.editorUrl).hash}`);
  let no = true;
  net.films = (url, init) => (no ? new Response(null, { status: 503, headers: { "retry-after": "3" } }) : far.films(url, init));
  await room.boot();
  const since = performance.now();
  assert.deepEqual([room.state.shared, room.state.cut!.name, room.state.notice], [true, "Linked", null], "the link itself holds the cut");
  no = false;
  for (let i = 0; i < 4; i++) { happen("focus"); look(false); look(true); await sleep(600); }
  assert.equal(net.calls("/api/films/"), 1);
  await until("the film to be asked for again", () => net.calls("/api/films/") === 2);
  assert.ok(performance.now() - since > 2900, String(performance.now() - since));
});

test("leaving while the first answer is on its way stops everything, and coming back starts over", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`), before = open.size;
  net.films = far.films;
  net.gate.hold();
  const booted = room.boot();
  await until("the first request", () => net.calls("/api/films/") === 1);
  room.unfollow();
  await booted;
  assert.deepEqual([room.state.status, open.size], ["loading", before]);
  net.gate.release();
  void room.boot();
  await until("the film", () => room.state.status === "ready");
  assert.deepEqual([room.state.shared, open.size], [true, before + 1]);
});
