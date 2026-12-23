import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { db, happen, kept, leave, net, shared, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { SQL, open } from "./helpers/films.ts";
import { HOW, dropped, filmWith, firstCut, held, lastCut, saved, settled } from "./helpers/own.ts";
import { newFilmFromVideo } from "../lib/cut/upload.ts";
import type { Room } from "../lib/store.ts";

afterEach(leave);

// ---- the film that arrives is written in the same step ----
/** Write down what this page owes, and no other page: `pagehide` would reach every room there is. */
const flushed = (room: Room) => (room as unknown as { flush(): Promise<void> }).flush();

test("a film that cannot be written down does not open over one's own", async (t) => {
  for (const op of ["put previous", "put current"]) for (const [what, how] of HOW) await t.test(`${op} ${what}`, async () => {
    const room = visit();
    await room.boot();
    await room.open(dropped("Mine"));
    await settled(room);
    room.renameCut("opus", "Edited");
    await settled(room);
    const before = held(), { doc } = room;
    db.log.length = 0;
    db.fault = (asked) => (asked === op ? how : null);
    await room.open(dropped("Second"));
    await sleep(700);
    assert.deepEqual([held(), db.log], [before, []]);
    assert.ok(room.doc === doc);
    assert.deepEqual([room.state.cuts[0].name, room.state.saved, room.state.busy, open.size], ["Edited", "saved", false, 1]);
    assert.match(room.state.notice!.text, /could not be put aside.*Second\.cut was not opened/);
    db.fault = null;
    room.state.notice!.action!.run();
    await until("the film to open", () => room.state.cuts.at(-1)!.name === "Second" && !room.state.busy);
    assert.deepEqual([lastCut(kept("current")!.bytes), firstCut(kept("previous")!.bytes), room.state.saved, open.size], ["Second", "Edited", "saved", 1]);
    await leave();
  });
});

test("two pages: opening a film is one write, so what the other page saves is never lost to a second one", async (t) => {
  for (const first of [true, false]) await t.test(first ? "the other page saves before it" : "the other page saves after it", async () => {
    const far = await shared(), a = visit();
    db.films.set("current", saved("Original"));
    await a.boot();
    const b = visit(`/?film=${far.id}`);
    net.films = far.films;
    await b.boot();
    assert.deepEqual([a.state.cuts.at(-1)!.name, b.state.shared, open.size], ["Original", true, 2]);
    const save = async () => { a.renameCut("opus", "Last edit"); await flushed(a); assert.equal(a.state.saved, "saved"); };
    if (first) await save();
    db.log.length = 0;
    await b.open(dropped("Second"));
    assert.deepEqual(db.log, ["put previous", "put current"]);
    assert.deepEqual([b.state.saved, lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["saved", "Second", "Original"], "both are there the moment it is open");
    if (first) assert.equal(firstCut(kept("previous")!.bytes), "Last edit");
    else await save();
    const now = held();
    happen("pagehide");
    await sleep(730); // longer than any save that could still be waiting
    assert.deepEqual([b.state.saved, open.size], ["saved", 2]);
    if (!first) assert.equal(firstCut(kept("current")!.bytes), "Last edit");
    assert.deepEqual(held(), now);
    await leave();
  });
});

test("a film that was written down but overtaken by the next one leaves no trace", async (t) => {
  for (const link of [true, false]) for (const third of ["opens", "is broken"]) await t.test(`${link ? "a shared film" : "one's own"} is on screen, and the next one ${third}`, async () => {
    const far = await shared(), room = visit(link ? `/?film=${far.id}` : "/");
    db.films.set("current", saved("Original"));
    net.films = far.films;
    await room.boot();
    db.writes.hold();
    const second = room.open(dropped("Second"));
    await until("the storage to be asked", () => db.heard.includes(link ? "get current" : "put current"));
    const next = room.open(third === "opens" ? dropped("Third") : [new File(["not a film"], "broken.cut")]);
    db.writes.release();
    await Promise.all([second, next]);
    await sleep(730);
    assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], [third === "opens" ? "Third" : "Original", "Original"]);
    assert.deepEqual([room.state.cuts.at(-1)!.name, room.state.shared, room.state.saved, open.size], third === "opens" ? ["Third", false, "saved", 1] : link ? ["Gemini Neon", true, "clean", 1] : ["Original", false, "saved", 1]);
    await leave();
  });
});

test("a film that was overtaken and could not be taken back at once never pushes out the kept one", async (t) => {
  const broken = () => [new File(["not a film"], "broken.cut")];
  /** `Second` is written, `broken.cut` overtakes it, and taking `Second` back fails. */
  const overtaken = async (room: Room, ...first: Promise<void>[]) => {
    const asked = () => db.heard.filter((x) => x === "get current").length, before = asked();
    db.fault = (what) => (what === "get previous" ? "abort" : null);
    db.writes.hold();
    const second = room.open(dropped("Second"));
    await until("the storage to be asked", () => asked() > before + first.length); // a page that is loading asks once for itself
    const next = room.open(broken());
    return { done: async () => { db.writes.release(); await Promise.all([...first, second, next]); } };
  };
  await t.test("the first save of the stand-in", async () => {
    const room = visit();
    db.films.set("current", saved("Original"));
    db.fault = (asked) => (asked === "get current" ? "abort" : null);
    await room.boot();
    await (await overtaken(room)).done();
    assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes), room.state.saved], ["Second", "Original", "clean"], "it is still in the way");
    const before = held();
    room.renameCut("opus", "Mine");
    await until("the save to fail", () => room.state.saved === "failed");
    assert.deepEqual(held(), before);
    db.fault = null;
    room.renameCut("gpt", "And this");
    await settled(room);
    assert.deepEqual([firstCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes), open.size], ["Mine", "Original", 1]);
    await leave();
  });
  await t.test("a page that had nothing on screen yet", async () => {
    const room = visit();
    db.films.set("current", saved("Original"));
    const { done } = await overtaken(room, room.boot());
    await done();
    assert.equal(room.state.cuts.length, 3, "the bundled film stands in, and not the one that was overtaken");
    db.fault = null;
    await room.open(dropped("Third"));
    assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes), open.size], ["Third", "Original", 1]);
    await leave();
  });
});

test("a film whose video found no room is not called saved", async () => {
  const room = visit();
  await room.boot();
  const { doc } = newFilmFromVideo(SQL, { name: "one.mp4", duration: 12, width: 1280, height: 720, hasSound: true, peaks: null, sha256: "one", take: "one" }), bytes = doc.export() as Uint8Array<ArrayBuffer>;
  doc.close();
  db.fault = (asked) => (asked === "put one" ? "throw" : null);
  await room.open([...dropped("one", bytes), new File(["a video"], "one.mp4", { type: "video/mp4" })]);
  assert.deepEqual([room.state.sample, room.state.saved], [false, "failed"]);
  assert.match(room.state.notice!.text, /Download the \.cut/);
});

test("a file that cannot be shown is turned down before anything is given up for it", async (t) => {
  const bent = { "a cut without switches": `UPDATE film SET meta = replace(meta, '"switches":{', '"switched":{')`, "graphics that cannot be read": "ALTER TABLE blobs RENAME COLUMN data TO other" };
  for (const [what, sql] of Object.entries(bent)) await t.test(what, async () => {
    const room = visit();
    db.films.set("current", saved("Original"));
    await room.boot();
    const before = held(), { doc } = room;
    await room.open(dropped("Bent", filmWith("Bent", (d) => d.db.run(sql))));
    await sleep(700);
    assert.deepEqual(held(), before);
    assert.ok(room.doc === doc);
    assert.deepEqual([room.state.status, room.state.busy, room.state.cuts.at(-1)!.name, open.size], ["ready", false, "Original", 1]);
    await leave();
  });
});
