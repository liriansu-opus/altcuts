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
  const room = visit();
  await room.boot();
  assert.equal(cards(room), 1, "the bundled film keeps its live graphic");
  for (const [what, bytes] of [["another script", evil], ["a changed copy of ours", near]] as const) await t.test(what, async () => {
    await room.open(dropped("Foreign", filmWith("Foreign", (doc) => swap(doc, bytes))));
    assert.deepEqual([room.state.shared, cards(room)], [false, 0], "dropped");
    assert.match(room.state.notice!.text, /switched off/);
    await settled(room);
    const again = visit();
    await again.boot();
    assert.deepEqual([again.state.cuts.at(-1)!.name, cards(again)], ["Foreign", 0], "brought back");
  });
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
