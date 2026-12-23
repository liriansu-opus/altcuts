import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { at, db, happen, kept, leave, look, net, shared, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { SQL, film, open } from "./helpers/films.ts";
import { CutDoc } from "../lib/cut/doc.ts";
import { cutsOf } from "../lib/cut/meta.ts";
import { sha256 } from "../lib/cut/sha256.ts";
import type { Saved } from "../lib/persist.ts";
import type { Room } from "../lib/store.ts";

afterEach(leave);

/** A film of someone's own: the bundled takes, one more cut, and optionally more. */
function filmWith(name: string, also?: (doc: CutDoc) => void): Uint8Array<ArrayBuffer> {
  const doc = CutDoc.open(SQL, film);
  try {
    const cut = doc.edit("Save", () => doc.saveCut({ name, switches: { ...cutsOf(doc.graph())[0].switches, sw_hook: "gemini" }, bet: "Mine.", origin: "assembled" }));
    doc.setSwitches(cut.switches, cut);
    also?.(doc);
    return doc.export() as Uint8Array<ArrayBuffer>;
  } finally { doc.close(); }
}
const saved = (name: string): Saved => ({ bytes: filmWith(name), sample: true, media: {}, log: [], time: 0, room: { tab: "transcript", proposals: [], applied: {}, proposalNote: null, proposalFor: null }, at: 1 });
const dropped = (name: string, bytes = filmWith(name)) => [new File([bytes], `${name}.cut`)];
const lastCut = (bytes: Uint8Array) => { const doc = CutDoc.open(SQL, bytes); try { return cutsOf(doc.graph()).at(-1)!.name; } finally { doc.close(); } };
const settled = (room: Room) => until("the film to be saved", () => room.state.saved === "saved");

test("a film dropped while a shared one is still on its way wins, and what this browser kept stays safe", async (t) => {
  for (const early of [true, false]) await t.test(early ? "the shared film answers while the drop is being opened" : "the shared film answers after the drop is on screen", async () => {
    const far = await shared(), room = visit(`/?film=${far.id}`);
    db.films.set("current", saved("Original"));
    net.films = far.films;
    net.gate.hold();
    const booted = room.boot();
    await until("the shared film to be asked for", () => net.calls("/api/films/") === 1);
    assert.equal(room.state.status, "loading");
    const opened = room.open(dropped("Local"));
    if (early) net.gate.release();
    await opened;
    net.gate.release();
    await booted;
    assert.deepEqual([room.state.status, room.state.shared, room.state.cuts.at(-1)!.name], ["ready", false, "Local"]);
    happen("pagehide");
    await settled(room);
    await sleep(700); // longer than any save that could still be waiting
    assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["Local", "Original"]);
    assert.ok(!kept("current")!.log.some((e) => e.label.includes("Gemini Neon")));
    assert.equal(at.search, "", "the address no longer names the other film");
    const asked = net.calls("/api/films/");
    happen("focus"); await sleep(50);
    assert.equal(net.calls("/api/films/"), asked, "nobody follows the film that lost");
    assert.equal(open.size, 1);
    await leave();
  });
});

test("a drop that cannot be opened does not leave the page empty", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`);
  net.films = far.films;
  net.gate.hold();
  const booted = room.boot();
  await until("the shared film to be asked for", () => net.calls("/api/films/") === 1);
  const opened = room.open([new File(["not a film"], "broken.cut")]);
  net.gate.release();
  await Promise.all([booted, opened]);
  assert.deepEqual([room.state.status, room.state.shared], ["ready", true]);
  assert.match(room.state.notice!.text, /not a SQLite/);
  assert.equal(open.size, 1);
});

test("watching a shared film writes nothing over the person's own film, whatever happens to the page", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`), own = saved("Original");
  db.films.set("current", own);
  net.films = far.films;
  await room.boot();
  assert.equal(room.state.shared, true);
  room.playCut(room.state.cuts[1]);
  room.branch("sw_hook", "gemini");
  room.verdict("sw_hook", "gpt", "KILL"); room.renameCut("opus", "Mine now"); room.propose(""); room.keep();
  await room.reset();
  assert.match(room.state.notice!.text, /shared for watching/);
  assert.deepEqual([room.state.shared, room.state.saved, room.state.proposals.length, room.state.cuts[0].name], [true, "clean", 0, "Opus 5.6"]);
  happen("pagehide"); look(false); look(true);
  await sleep(700);
  assert.deepEqual(db.log, []);
  assert.equal(kept("current"), own);
  // Opening a film from here takes the original aside first.
  await room.open(dropped("Local"));
  await settled(room);
  assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["Local", "Original"]);
  room.state.notice!.action!.run();
  await until("the original to be back", () => room.state.cuts.at(-1)!.name === "Original");
  await settled(room);
  assert.equal(lastCut(kept("current")!.bytes), "Original");
});

test("a save that was waiting for the last film never lands on the next one", async () => {
  const room = visit();
  await room.boot();
  await room.open(dropped("First"));
  await settled(room);
  room.renameCut(room.state.cuts.at(-1)!.id, "First, renamed");
  db.writes.hold();
  happen("pagehide"); // its write is in the queue and cannot finish
  const next = room.open(dropped("Second"));
  await sleep(50);
  db.writes.release();
  await next;
  await settled(room);
  await sleep(700);
  assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["Second", "First, renamed"]);
  // Two films at once: the last one asked for is the one that opens.
  await Promise.all([room.open(dropped("Third")), room.open(dropped("Fourth"))]);
  await settled(room);
  assert.deepEqual([room.state.cuts.at(-1)!.name, lastCut(kept("current")!.bytes), open.size], ["Fourth", "Fourth", 1]);
});

test("only code that ships with the app runs, however a film got here", async (t) => {
  const evil = new TextEncoder().encode("<script>parent.stolen = 1</script>"), cards = (room: Room) => room.state.cards.length;
  const swap = (doc: CutDoc, bytes: Uint8Array) => doc.db.run("UPDATE blobs SET data = ?, byte_length = ?", [bytes, bytes.length]); // the hash in the file still claims to be ours
  const own = (() => { const doc = CutDoc.open(SQL, film); try { return doc.blob([...doc.graph().assets.values()].find((a) => a.kind === "code")!.blob!)!; } finally { doc.close(); } })();
  const near = new Uint8Array(own); near[near.length - 20] ^= 1; // the right size, one bit off
  for (const [what, bytes] of [["another script", evil], ["a changed copy of ours", near]] as const) await t.test(what, async () => {
    const room = visit();
    await room.boot();
    assert.equal(cards(room), 1, "the bundled film keeps its live graphic");
    await room.open(dropped("Foreign", filmWith("Foreign", (doc) => swap(doc, bytes))));
    assert.deepEqual([room.state.shared, cards(room)], [false, 0], "dropped");
    assert.match(room.state.notice!.text, /switched off/);
    await settled(room);
    const again = visit();
    await again.boot();
    assert.deepEqual([again.state.cuts.at(-1)!.name, cards(again)], ["Foreign", 0], "brought back");
  });
  const room = visit();
  await room.boot();
  await room.open(dropped("Mine"));
  assert.equal(cards(room), 1, "a film with our graphic in it keeps it");
  const far = await shared(), watching = visit(`/?film=${far.id}`);
  net.films = far.films;
  await watching.boot();
  assert.deepEqual([watching.state.shared, cards(watching)], [true, 0], "a shared film has none at all");
  // A rebuilt film has to bring its list along, or its own graphics would go dark.
  assert.deepEqual(JSON.parse(readFileSync(new URL("../public/samples/default/code.json", import.meta.url), "utf8")), { [sha256(own)]: own.length });
});

test("a page that holds a model key from an earlier version forgets it, and proposals never touch the network", async () => {
  const room = visit();
  localStorage.setItem("altcuts.ai", "{}"); sessionStorage.setItem("altcuts.ai", "{}");
  await room.boot();
  assert.deepEqual([localStorage.getItem("altcuts.ai"), sessionStorage.getItem("altcuts.ai")], [null, null]);
  room.propose("shorter");
  assert.equal(room.state.proposals.length, 3);
  room.accept(room.state.proposals[0]);
  await until("the cut to be made", () => room.state.cuts.length > 3);
  assert.equal(room.state.cuts.length, 4);
  await settled(room);
  assert.equal(net.calls("/api/propose") + net.calls("/api/transcribe"), 0);
});

// ---- the film that leaves is put away first, or it does not leave ----
const firstCut = (bytes: Uint8Array) => { const doc = CutDoc.open(SQL, bytes); try { return cutsOf(doc.graph())[0].name; } finally { doc.close(); } };
/** What this browser holds, down to the byte. */
const held = () => (["current", "previous"] as const).map((slot) => { const f = kept(slot); return f ? `${sha256(f.bytes)} ${f.at}` : null; });
const HOW = [["throws on the spot", "throw"], ["is taken back at the end", "abort"]] as const;

test("a kept film that cannot be put aside is never written over: dropping a film on a shared page", async (t) => {
  for (const [what, how] of HOW) for (const op of ["put previous", "get current"]) await t.test(`${op} ${what}`, async () => {
    const far = await shared(), room = visit(`/?film=${far.id}`);
    db.films.set("current", saved("Original"));
    net.films = far.films;
    await room.boot();
    const before = held(), { doc } = room, films = open.size;
    db.fault = (asked) => (asked === op ? how : null);
    await room.open(dropped("Local"));
    happen("pagehide");
    await sleep(700); // longer than any save that could still be waiting
    assert.deepEqual(held(), before);
    assert.deepEqual(db.log, [], "nothing was written at all");
    assert.ok(room.doc === doc, "the film on screen stays");
    assert.deepEqual([room.state.shared, room.state.busy, room.state.saved, open.size], [true, false, "clean", films]);
    assert.match(room.state.notice!.text, /could not be put aside.*not opened/);
    // With room again, the same button does it.
    db.fault = null;
    room.state.notice!.action!.run();
    await until("the film to open", () => room.state.cuts.at(-1)!.name === "Local");
    await settled(room);
    assert.deepEqual([lastCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes), open.size], ["Local", "Original", films]);
    await leave();
  });
});

test("a kept film that cannot be put aside is never written over: dropping a film before anything is on screen", async (t) => {
  for (const [what, how] of HOW) for (const link of [true, false]) await t.test(`${link ? "a shared film" : "the kept film"} is on its way, and the write ${what}`, async () => {
    const far = await shared(), room = visit(link ? `/?film=${far.id}` : "/");
    db.films.set("current", saved("Original"));
    net.films = far.films;
    const before = held();
    db.fault = (asked) => (asked === "put previous" ? how : null);
    const booted = room.boot(), opened = room.open(dropped("Local"));
    await Promise.all([booted, opened]);
    happen("pagehide");
    await sleep(700);
    assert.deepEqual(held(), before);
    assert.deepEqual(db.log, []);
    assert.match(room.state.notice!.text, /could not be put aside.*not opened/);
    assert.deepEqual([room.state.status, room.state.busy, room.state.shared, room.state.cuts.at(-1)!.name], ["ready", false, link, link ? "Gemini Neon" : "Original"], "the page opens what it was going to open");
    assert.equal(open.size, 1);
    await leave();
  });
});

test("a Reset puts the film away and clears its place in one step, or does neither", async (t) => {
  for (const op of ["put previous", "delete current"]) for (const [what, how] of HOW) await t.test(`${op} ${what}`, async () => {
    const room = visit();
    await room.boot();
    await room.open(dropped("Mine"));
    await settled(room);
    room.renameCut("opus", "Edited");
    await settled(room);
    const before = held(), { doc } = room, films = open.size;
    db.log.length = 0;
    db.fault = (asked) => (asked === op ? how : null);
    await room.reset();
    await sleep(700);
    assert.deepEqual(held(), before);
    assert.deepEqual(db.log, []);
    assert.equal(localStorage.getItem("altcuts.session"), "1", "the page still knows there is a film");
    assert.ok(room.doc === doc);
    assert.deepEqual([room.state.cuts[0].name, room.state.saved, room.state.busy, open.size], ["Edited", "saved", false, films]);
    assert.match(room.state.notice!.text, /could not be put aside.*Download the \.cut/);
    db.fault = null;
    room.renameCut("opus", "Edited again"); // and it is open for edits
    await settled(room);
    assert.equal(firstCut(kept("current")!.bytes), "Edited again");
    await room.reset();
    assert.deepEqual([kept("current"), firstCut(kept("previous")!.bytes), localStorage.getItem("altcuts.session"), open.size], [undefined, "Edited again", null, films]);
    await leave();
  });
});

test("an edit made while the last film is being put away is turned down, and going back finds everything that was not", async (t) => {
  for (const [what, leaveFor] of [["another film", (r: Room) => r.open(dropped("Second"))], ["a Reset", (r: Room) => r.reset()]] as const) await t.test(what, async () => {
    const room = visit();
    await room.boot();
    await room.open(dropped("Local"));
    await settled(room);
    room.renameCut("opus", "Before");
    await settled(room);
    room.set({ notice: null });
    db.writes.hold();
    db.heard.length = 0;
    const left = leaveFor(room);
    await until("the storage to be handed the film that leaves", () => db.heard.includes("put previous"));
    room.renameCut("opus", "Last edit");
    assert.deepEqual([room.state.cuts[0].name, room.state.saved], ["Before", "saved"], "nothing on screen says that it was taken");
    assert.match(room.state.hud!.text, /Changing films/, "and the person is told");
    db.writes.release();
    await left;
    await sleep(730);
    assert.equal(firstCut(kept("previous")!.bytes), "Before");
    room.state.notice!.action!.run();
    await until("the film to be back", () => room.state.cuts.at(-1)!.name === "Local" && !room.state.busy);
    assert.equal(room.state.cuts[0].name, "Before");
    room.renameCut("opus", "Last edit"); // now it is taken
    await settled(room);
    assert.deepEqual([room.state.cuts[0].name, firstCut(kept("current")!.bytes), open.size], ["Last edit", "Last edit", 1]);
    await leave();
  });
});

test("a kept film that could not be read when the page opened is not lost to the first edit", async () => {
  const room = visit();
  db.films.set("current", saved("Original"));
  db.fault = (asked) => (asked === "get current" ? "abort" : null);
  await room.boot();
  assert.deepEqual([room.state.cuts.length, room.state.sample], [3, true], "the bundled film stands in");
  const before = held();
  room.renameCut("opus", "Mine");
  await until("the save to fail", () => room.state.saved === "failed");
  assert.deepEqual(held(), before, "as long as it cannot be read, nothing is written over it");
  db.fault = null;
  room.renameCut("opus", "Mine too"); room.renameCut("gpt", "And this");
  await settled(room);
  room.renameCut("opus", "Mine three");
  await until("the next save", () => firstCut(kept("current")!.bytes) === "Mine three");
  assert.equal(lastCut(kept("previous")!.bytes), "Original");
  room.state.notice!.action!.run();
  await until("the original to be back", () => room.state.cuts.at(-1)!.name === "Original");
});
