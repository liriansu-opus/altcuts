/** What keeps a press quick: the film is read once per change, and bookkeeping waits without ever being lost. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import initSqlJs from "sql.js";
import { Later, afterPaint } from "../lib/after-paint.ts";
import { CutDoc } from "../lib/cut/doc.ts";
import { activeCutOf, commentsOf, cutsOf, optionsOf, slotsOf, verdictOf } from "../lib/cut/meta.ts";

const SQL = await initSqlJs(), film = readFileSync("public/samples/default/film.cut"), open = () => CutDoc.open(SQL, film);

test("the graph is read once, and again after every kind of change", () => {
  const doc = open(), first = doc.graph(), cuts = cutsOf(first), slot = slotsOf(first)[0].switch, key = optionsOf(first, slot)[0].optionKey!;
  assert.equal(doc.graph(), first);
  let last = first;
  const changes: [string, () => unknown][] = [
    ["switch", () => doc.setSwitches(cuts[1].switches, cuts[1].id)], ["verdict", () => doc.setVerdict(slot, key, "FIRE")],
    ["comment", () => doc.addComment({ text: "Here", at: 1, switches: cuts[0].switches, x: 0.5, y: 0.5 })], ["name", () => doc.renameCut(cuts[0].id, "Mine")],
  ];
  for (const [what, change] of changes) { change(); const now = doc.graph(); assert.notEqual(now, last, what); assert.equal(doc.graph(), now, what); last = now; }
  // What is remembered is what is in the file.
  const again = CutDoc.open(SQL, doc.export()).graph();
  assert.equal(activeCutOf(last), cuts[1].id);
  for (const read of [activeCutOf, cutsOf, commentsOf, (g: typeof last) => verdictOf(optionsOf(g, slot)[0].meta)?.tag]) assert.deepEqual(read(last), read(again));
});

test("an edit that fails leaves nothing behind in memory", () => {
  const doc = open(), before = cutsOf(doc.graph()).length;
  assert.throws(() => doc.edit("Broken", () => { doc.saveCut({ name: "Half", switches: {}, origin: "assembled" }); assert.equal(cutsOf(doc.graph()).length, before + 1); throw new Error("no"); }));
  assert.equal(cutsOf(doc.graph()).length, before);
});

test("later: work waits, keeps its order, and is done at once for whoever needs it", () => {
  const waiting: (() => void)[] = [], did: number[] = [], later = new Later((fn) => { waiting.push(fn); });
  for (const n of [1, 2, 3]) later.add(() => did.push(n));
  assert.equal(did.length, 0);
  assert.equal(waiting.length, 1, "one wait for the whole list");
  later.settle();
  assert.deepEqual(did, [1, 2, 3]);
  waiting.shift()!();
  assert.deepEqual(did, [1, 2, 3], "nothing runs twice");
  later.add(() => { later.add(() => did.push(5)); did.push(4); });
  waiting.shift()!();
  assert.deepEqual(did, [1, 2, 3, 4, 5]);
});

test("hammering 1 2 3 leaves the file on the last cut, with every switch in the log", () => {
  const doc = open(), cuts = cutsOf(doc.graph()), waiting: (() => void)[] = [], later = new Later((fn) => { waiting.push(fn); });
  for (let i = 0; i < 30; i++) later.add(() => doc.setSwitches(cuts[i % 3].switches, cuts[i % 3].id));
  assert.equal(doc.log.length, 0);
  later.settle();
  const g = CutDoc.open(SQL, doc.export()).graph();
  assert.equal(activeCutOf(g), cuts[2].id);
  assert.equal(doc.log.length, 30);
  for (const [sw, option] of Object.entries(cuts[2].switches)) assert.equal(g.nodes.get(sw)!.active, option);
});

test("work put off until after the paint also runs in a tab that draws no frames", async () => {
  const was = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 0;
  try { let n = 0; await new Promise<void>((ok) => afterPaint(() => { n++; ok(); })); assert.equal(n, 1); } finally { globalThis.requestAnimationFrame = was; }
});
