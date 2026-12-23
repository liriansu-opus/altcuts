import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { db, kept, leave, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { open } from "./helpers/films.ts";
import { HOW, dropped, firstCut, held, lastCut, saved, settled } from "./helpers/own.ts";
import type { Room } from "../lib/store.ts";

afterEach(leave);

const drop = { "a Reset": (r: Room) => r.reset(), "another film": (r: Room) => r.open(dropped("Second")) };

// ---- a kept film that nobody has read yet ----
test("a kept film that could not be read is not given up for the stand-in's edits", async (t) => {
  const boot = async (how: "throw" | "abort", then: typeof db.fault) => {
    const room = visit();
    db.films.set("current", saved("Original"));
    db.films.set("previous", saved("Older"));
    db.fault = (asked) => (asked === "get current" ? how : null);
    await room.boot();
    assert.deepEqual([room.state.cuts.length, room.state.saved], [3, "clean"], "the bundled film stands in");
    db.fault = then;
    return room;
  };
  /** The edit, both kept films and the open file are as they were, and it says so. */
  const refused = async (room: Room, leaveFor: (r: Room) => Promise<void>) => {
    const before = held(), { doc } = room;
    db.log.length = db.heard.length = 0;
    await leaveFor(room);
    await sleep(700);
    assert.deepEqual([held(), db.log], [before, []]);
    assert.ok(room.doc === doc);
    assert.deepEqual([room.state.cuts[0].name, room.state.saved, room.state.busy, open.size], ["Mine", "failed", false, 1]);
    assert.match(room.state.notice!.text, /could not be opened.*Download the \.cut/);
  };
  /** With storage back, the button in the notice keeps both, and then the film can leave. */
  const resolved = async (room: Room) => {
    room.state.notice!.action!.run();
    await settled(room);
    assert.deepEqual([firstCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes)], ["Mine", "Original"]);
    await room.open(dropped("Second"));
    assert.deepEqual([lastCut(kept("current")!.bytes), firstCut(kept("previous")!.bytes), open.size], ["Second", "Mine", 1]);
  };
  for (const [what, leaveFor] of Object.entries(drop)) for (const [says, how] of HOW) {
    await t.test(`${what}, and reading ${says} all the time`, async () => {
      const room = await boot(how, (asked) => (asked === "get current" ? how : null));
      room.renameCut("opus", "Mine");
      await until("the save to fail", () => room.state.saved === "failed");
      await refused(room, leaveFor);
      db.fault = null;
      await refused(room, leaveFor); // storage alone does not make it safe to throw either one away
      assert.equal(lastCut(kept("current")!.bytes), "Original");
      await resolved(room);
      await leave();
    });
    await t.test(`${what}, right after a first save that ${says}, with storage back`, async () => {
      const room = await boot("abort", (asked) => (asked === "put previous" ? how : null));
      room.renameCut("opus", "Mine");
      await until("the save to fail", () => room.state.saved === "failed");
      db.fault = null;
      await refused(room, leaveFor);
      assert.equal(lastCut(kept("current")!.bytes), "Original");
      await resolved(room);
      await leave();
    });
    await t.test(`${what}, with nothing changed, and reading ${says}`, async () => {
      const room = await boot(how, (asked) => (asked === "get current" ? how : null)), before = held();
      await leaveFor(room);
      assert.deepEqual([held(), room.state.saved, open.size], [before, "clean", 1]);
      db.fault = null;
      db.heard.length = 0;
      room.state.notice!.action!.run();
      await until("it to be done", () => lastCut(kept("previous")!.bytes) === "Original" && !room.state.busy);
      assert.equal(db.heard[0], "get current", "the real one is read, not the stand-in");
      assert.equal(kept("current") && lastCut(kept("current")!.bytes), what === "a Reset" ? undefined : "Second");
      await leave();
    });
  }
  for (const [what, leaveFor] of Object.entries(drop)) await t.test(`${what}, before the first save had its turn`, async () => {
    const room = await boot("abort", null);
    room.renameCut("opus", "Mine");
    await leaveFor(room);
    assert.deepEqual([firstCut(kept("current")!.bytes), lastCut(kept("previous")!.bytes), room.state.cuts[0].name, open.size], ["Mine", "Original", "Mine", 1], "both are kept, and neither is given up unasked");
    assert.match(room.state.notice!.text, /kept here before/);
    room.state.notice!.action!.run();
    await until("the original to be back", () => room.state.cuts.at(-1)!.name === "Original");
    await leave();
  });
});

test("a page that could not look, and holds no other film after all, lets its own one leave", async () => {
  const room = visit();
  db.fault = (asked) => (asked === "get current" ? "abort" : null);
  await room.boot();
  db.fault = null;
  room.renameCut("opus", "Mine");
  await room.open(dropped("Second"));
  assert.deepEqual([lastCut(kept("current")!.bytes), firstCut(kept("previous")!.bytes), room.state.saved, open.size], ["Second", "Mine", "saved", 1]);
});
