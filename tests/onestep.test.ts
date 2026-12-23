import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { db, happen, kept, leave, net, shared, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { SQL, open } from "./helpers/films.ts";
import { HOW, dropped, filmWith, firstCut, held, lastCut, saved, settled } from "./helpers/own.ts";
import type { CutDoc } from "../lib/cut/doc.ts";
import { newFilmFromVideo } from "../lib/cut/upload.ts";
import { keyOf } from "../lib/persist.ts";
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
  for (const start of ["a shared film", "the same film, unchanged"]) for (const first of [true, false]) await t.test(`${start} is on screen, and the other page saves ${first ? "before" : "after"} it`, async () => {
    const far = await shared(), a = visit(), link = start === "a shared film";
    db.films.set("current", saved("Original"));
    db.films.set("previous", saved("Older"));
    await a.boot();
    const b = visit(link ? `/?film=${far.id}` : "/");
    net.films = far.films;
    await b.boot();
    assert.deepEqual([a.state.cuts.at(-1)!.name, b.state.shared, b.state.saved, open.size], ["Original", link, link ? "clean" : "saved", 2]);
    const save = async () => { a.renameCut("opus", "Last edit"); await flushed(a); assert.deepEqual([a.state.saved, firstCut(kept("current")!.bytes)], ["saved", "Last edit"]); };
    if (first) await save();
    db.log.length = db.heard.length = 0;
    await b.open(dropped("Second"));
    assert.deepEqual([db.heard, db.log], [["get current", "put previous", "put current"], ["put previous", "put current"]]);
    assert.deepEqual([b.state.saved, lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["saved", "Second", "Original"], "both are there the moment it is open");
    if (first) assert.equal(firstCut(kept("previous")!.bytes), "Last edit");
    else await save();
    const now = held();
    happen("pagehide");
    await sleep(730); // longer than any save that could still be waiting
    assert.deepEqual([b.state.saved, open.size], ["saved", 2]);
    if (!first) assert.equal(firstCut(kept("current")!.bytes), "Last edit");
    assert.deepEqual(held(), now);
    if (first) {
      b.state.notice!.action!.run();
      await until("the film to be back", () => b.state.cuts.at(-1)!.name === "Original" && !b.state.busy);
      assert.equal(b.state.cuts[0].name, "Last edit");
    }
    await leave();
  });
  await t.test("a Reset on a page that changed nothing", async () => {
    const a = visit();
    db.films.set("current", saved("Original"));
    await a.boot();
    const b = visit();
    await b.boot();
    a.renameCut("opus", "Last edit");
    await flushed(a);
    await b.reset();
    assert.deepEqual([kept("current"), firstCut(kept("previous")!.bytes)], [undefined, "Last edit"]);
    await leave();
  });
});

test("while one film is being opened another is turned down, and no kept film is lost to the two of them", async (t) => {
  for (const start of ["a shared film", "one's own", "nothing yet"]) for (const lands of [true, false]) for (const other of ["a film", "a broken file"]) await t.test(`${start} is on screen, ${other} comes second, and the write ${lands ? "lands" : "fails"}`, async () => {
    const far = await shared(), link = start === "a shared film", room = visit(link ? `/?film=${far.id}` : "/");
    db.films.set("current", saved("Original"));
    db.films.set("previous", saved("Older"));
    net.films = far.films;
    const booted = room.boot(), before = held(), asked = () => db.heard.filter((x) => x === "get current").length;
    if (start !== "nothing yet") await booted;
    const had = asked();
    db.writes.hold();
    if (!lands) db.fault = (what) => (what === "put current" ? "abort" : null);
    const second = room.open(dropped("Second"));
    await until("the write to be asked for", () => asked() > had + (start === "nothing yet" ? 1 : 0)); // a page that is loading asks once for itself
    const heard = db.heard.length;
    await room.open(other === "a film" ? dropped("Third") : [new File(["not a film"], "broken.cut")]);
    assert.match(room.state.hud!.text, /Changing films/);
    assert.equal(db.heard.length, heard, "it asked for nothing");
    db.writes.release();
    await Promise.all([booted, second]);
    await sleep(730);
    if (lands) assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["Second", "Original"]);
    else assert.deepEqual(held(), before);
    assert.deepEqual([room.state.cuts.at(-1)!.name, room.state.busy, open.size], [lands ? "Second" : link ? "Gemini Neon" : "Original", false, 1]);
    await leave();
  });
});

// ---- the takes ----
/** A film made from one video, with that video or another one of the same name next to it. */
async function shoot(name: string, inside: string, given = inside) {
  const video = (text: string) => new File([text], `${name}.mp4`, { type: "video/mp4" }), key = (await keyOf(video(inside)))!;
  const { doc } = newFilmFromVideo(SQL, { name: `${name}.mp4`, duration: 12, width: 1280, height: 720, hasSound: true, peaks: null, sha256: key, take: key });
  const bytes = doc.export() as Uint8Array<ArrayBuffer>;
  doc.close();
  return { key, bytes, files: [...dropped(name, bytes), video(given)], given: (await keyOf(video(given)))! };
}
const take = async (key: string) => (db.takes.get(key) as { blob: Blob } | undefined)?.blob.text();

test("a video that only shares its name with a kept one never takes its place", async (t) => {
  const start = async () => {
    const one = await shoot("shoot", "camera one", "camera two"), room = visit();
    db.films.set("current", { ...saved("Original"), bytes: one.bytes, sample: false, media: { source: one.key } });
    db.takes.set(one.key, { blob: new Blob(["camera one"]), name: "shoot.mp4", at: 1 });
    return { ...one, room };
  };
  await t.test("when the film that brings it is turned down", async () => {
    const { room, key, files } = await start();
    db.fault = (asked) => (asked === "get current" ? "abort" : null);
    await room.boot();
    room.renameCut("opus", "Mine");
    await until("the save to fail", () => room.state.saved === "failed");
    db.fault = null;
    const before = held(), { doc } = room;
    db.log.length = 0;
    await room.open(files);
    assert.match(room.state.notice!.text, /shoot\.cut was not opened/);
    assert.deepEqual([db.log, held(), [...db.takes.keys()], await take(key)], [[], before, [key], "camera one"]);
    assert.ok(room.doc === doc);
    assert.deepEqual([room.state.cuts[0].name, room.state.saved, room.state.notice!.action!.label, open.size], ["Mine", "failed", "Save again", 1]);
    await leave();
  });
  await t.test("when it opens", async () => {
    const { room, key, given, files } = await start();
    await room.boot();
    await room.open(files);
    assert.deepEqual([kept("previous")!.media, kept("current")!.media], [{ source: key }, { source: given }]);
    assert.deepEqual([await take(key), await take(given)], ["camera one", "camera two"]);
    await leave();
  });
});

test("a film whose video found no room is not called saved, and the next one is not blamed for it", async () => {
  const room = visit(), { key, files } = await shoot("one", "a video");
  await room.boot();
  db.fault = (asked) => (asked === `put ${key}` ? "throw" : null);
  await room.open(files);
  assert.deepEqual([room.state.sample, room.state.saved], [false, "failed"]);
  assert.match(room.state.notice!.text, /Download the \.cut/);
  db.fault = null;
  await room.open(dropped("Good"));
  assert.deepEqual([lastCut(kept("current")!.bytes), room.state.saved, room.state.notice!.action?.label], ["Good", "saved", "Go back"]);
  room.renameCut("opus", "Edited");
  await settled(room);
  assert.doesNotMatch(room.state.notice!.text, /no room/);
});

/** Films that open as a file and cannot be shown. */
const bent: Record<string, (doc: CutDoc) => unknown> = {
  "a cut without switches": (d) => d.db.run(`UPDATE film SET meta = replace(meta, '"switches":{', '"switched":{')`),
  "graphics that cannot be read": (d) => d.db.run("ALTER TABLE blobs RENAME COLUMN data TO other"),
  "a title that is no text": (d) => d.db.run(`UPDATE film SET meta = json_set(meta, '$.title', json('{"toString":null}'))`),
};
test("a file that cannot be shown is turned down before anything is given up for it", async (t) => {
  for (const [what, bend] of Object.entries(bent)) await t.test(what, async () => {
    const room = visit();
    db.films.set("current", saved("Original"));
    db.films.set("previous", saved("Older"));
    await room.boot();
    const before = held(), { doc } = room;
    await room.open(dropped("Bent", filmWith("Bent", bend)));
    await sleep(700);
    assert.deepEqual([held(), db.log], [before, []]);
    assert.ok(room.doc === doc);
    assert.equal(lastCut(room.doc.export()), "Original", "it is still open");
    assert.deepEqual([room.state.status, room.state.busy, room.state.cuts.at(-1)!.name, open.size], ["ready", false, "Original", 1]);
    const again = visit();
    await again.boot();
    assert.deepEqual([again.state.status, again.state.cuts.at(-1)!.name], ["ready", "Original"]);
    await leave();
    assert.equal(open.size, 0);
  });
});

test("a kept film that cannot be shown is closed again, and stays kept", async (t) => {
  for (const [what, bend] of Object.entries(bent)) await t.test(what, async () => {
    const room = visit(), film = { ...saved("Bent"), bytes: filmWith("Bent", bend) };
    db.films.set("current", film);
    await room.boot();
    assert.deepEqual([room.state.status, room.state.cuts.length, room.state.saved, open.size], ["ready", 3, "clean", 1], "the bundled film stands in");
    room.renameCut("opus", "Mine");
    await settled(room);
    assert.deepEqual([firstCut(kept("current")!.bytes), kept("previous")!.bytes], ["Mine", film.bytes]);
    await leave();
    assert.equal(open.size, 0);
  });
});
