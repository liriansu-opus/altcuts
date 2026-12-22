import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import initSqlJs from "sql.js";
import { diffPlans, findSame } from "../lib/cut/align.ts";
import { applyProposal, previewProposal } from "../lib/cut/assemble.ts";
import { composeLocally } from "../lib/cut/composer.ts";
import { CutDoc } from "../lib/cut/doc.ts";
import { toFcpxml } from "../lib/cut/fcpxml.ts";
import { commentsOf, cutsOf, optionLabel, optionsOf } from "../lib/cut/meta.ts";
import { resolve } from "../lib/cut/resolve.ts";
import { TABLES } from "../lib/cut/schema.ts";
import { findPhrases, newFilmFromVideo } from "../lib/cut/upload.ts";

const SQL = await initSqlJs();
const bytes = readFileSync(new URL("../public/samples/default/film.cut", import.meta.url));
const open = () => CutDoc.open(SQL, bytes);
const plans = (doc: CutDoc) => { const g = doc.graph(), [opus, gpt, gemini] = cutsOf(g).map((c) => resolve(g, c.switches)); return { g, opus, gpt, gemini }; };

test("the bundled film is a real cutfile/v1 database", () => {
  assert.equal(bytes.readUInt32BE(68), 0x43555431);
  const doc = open();
  assert.deepEqual(doc.counts().map((c) => c.table), [...TABLES]);
  assert.ok(doc.counts().every((c) => c.rows > 0));
  assert.equal(doc.rows("PRAGMA foreign_key_check").length, 0);
});

test("the three cuts are named after three models, and so is every option", () => {
  const { g, opus, gpt, gemini } = plans(open()), names = ["Opus 5.6", "GPT 6.3 Astra", "Gemini Neon"];
  assert.deepEqual(cutsOf(g).map((c) => c.name), names);
  assert.deepEqual([opus, gpt, gemini].map((p) => p.duration.toFixed(1)), ["34.0", "21.4", "28.2"]);
  for (const [i, c] of cutsOf(g).entries()) {
    assert.ok(existsSync(new URL(`../public/samples/default/${c.render}`, import.meta.url)), c.render);
    for (const [sw, key] of Object.entries(c.switches)) assert.ok(optionLabel(g, sw, key).split(" + ").includes(names[i]), `${sw}/${key}`);
  }
});
test("the same word stays under the playhead when the source moment exists in both cuts", () => {
  const { opus, gpt } = plans(open());
  const w = opus.lines.find((l) => l.id === "quiet")!.words[4], hit = findSame(opus, w.start + 0.05, gpt);
  assert.equal(hit.kind, "same");
  const same = gpt.lines.find((l) => l.id === "quiet")!.words[4];
  assert.ok(Math.abs(hit.time - same.start - 0.05) < 1e-6);
});
test("another take of the same line lands on the same word", () => {
  const { opus, gpt } = plans(open());
  const w = opus.lines[0].words[6], hit = findSame(opus, w.start + 0.01, gpt);
  assert.equal(hit.kind, "take");
  const twin = gpt.lines[0].words[6];
  assert.ok(hit.time >= twin.start && hit.time < twin.end);
});
test("a missing line lands on the nearest kept one and never replays what was heard", () => {
  const { opus, gpt, gemini } = plans(open());
  const hit = findSame(opus, opus.lines.find((l) => l.id === "disappear")!.start + 0.4, gpt);
  assert.equal(hit.kind, "moved");
  assert.equal(hit.lost?.id, "disappear");
  assert.equal(hit.line?.id, "decision");
  assert.equal(findSame(opus, 1, gemini).line?.id, "three_times");
});
test("B-roll moves with its word and disappears with it", () => {
  const { opus, gpt, gemini } = plans(open());
  for (const p of [opus, gemini]) {
    const o = p.overlays.find((x) => x.id.startsWith("broll_quiet"))!, w = p.lines.find((l) => l.id === "quiet")!.words[1];
    assert.ok(Math.abs(o.start - w.start) < 1e-6);
  }
  assert.equal(gpt.overlays.length, 0);
});
test("diffs read like an editor's note", () => {
  const { g, opus, gpt } = plans(open()), d = diffPlans(g, opus, gpt);
  assert.ok(d.delta < -10);
  assert.ok(d.dropped.some((l) => l.id === "disappear"));
  assert.ok(d.pictures.some((p) => p.slot === "Hook" && p.to === "GPT 6.3 Astra"));
});
test("proposals only add, survive a round trip and measure what they promised", () => {
  const doc = open(), before = doc.graph(), nodesBefore = JSON.stringify([...before.nodes.values()]);
  for (const c of [null, ...commentsOf(before)]) {
    const list = composeLocally(before, "opus", "", c);
    assert.equal(list.length, 3, "three proposals");
    for (const p of list) assert.ok(previewProposal(before, p).duration > 1);
  }
  const p = composeLocally(before, "opus", "shorter", null)[0], promised = previewProposal(before, p).duration, cut = applyProposal(doc, p);
  const again = CutDoc.open(SQL, doc.export()), g = again.graph();
  const old = [...g.nodes.values()].filter((n) => before.nodes.has(n.id));
  assert.equal(JSON.stringify(old.sort((a, b) => (a.id < b.id ? -1 : 1))), JSON.stringify((JSON.parse(nodesBefore) as { id: string }[]).sort((a, b) => (a.id < b.id ? -1 : 1))));
  assert.equal(cutsOf(g).length, 4);
  assert.ok(Math.abs(resolve(g, cut.switches).duration - promised) < 0.05);
  assert.deepEqual(resolve(g, cut.switches).warnings, []);
  assert.equal(again.rows("PRAGMA foreign_key_check").length, 0);
});
test("verdicts and comments are stored where other cutfile tools look", () => {
  const doc = open();
  doc.setVerdict("sw_hook", "opus", "KILL", "Too slow");
  const id = doc.addComment({ text: "Here", at: 2, switches: { sw_hook: "opus" }, x: 0.2, y: 0.3 });
  const g = CutDoc.open(SQL, doc.export()).graph();
  assert.deepEqual(optionsOf(g, "sw_hook")[0].meta.human_signal, { tag: "KILL", note: "Too slow" });
  const c = commentsOf(g).find((x) => x.id === id)!;
  assert.deepEqual([c.x, c.y, c.at], [0.2, 0.3, 2]);
  assert.ok(JSON.parse(String(doc.rows("SELECT snapshot_json s FROM revisions WHERE id = ?", [id])[0].s)).nodes.length > 10);
});
test("FCPXML is frame aligned and holds no absolute paths", () => {
  const { g, opus } = plans(open()), xml = toFcpxml(g, opus, "Opus 5.6");
  assert.equal(xml.match(/<asset-clip [^>]*offset="[^"]*" name="[^"]*" start="[^"]*" duration="[^"]*" format/g)?.length, opus.segments.length);
  for (const [, n, d] of xml.matchAll(/="(\d+)\/(\d+)s"/g)) assert.equal((Number(n) * 24) % Number(d), 0, `${n}/${d}`);
  assert.ok(!xml.includes("file:///"));
});
test("an uploaded video becomes three playable cuts", () => {
  const peaks = new Float32Array(50 * 20).map((_, i) => (i % 150 < 100 ? 0.6 + (i > 600 ? 0.3 : 0) : 0.01));
  assert.ok(findPhrases(peaks).length >= 5);
  const { doc } = newFilmFromVideo(SQL, { name: "talk.mp4", duration: 20, width: 1920, height: 1080, hasSound: true, peaks });
  const g = CutDoc.open(SQL, doc.export()).graph(), [a, b, c] = cutsOf(g).map((x) => resolve(g, x.switches));
  assert.ok(Math.abs(a.duration - 20) < 0.05);
  assert.ok(b.duration < a.duration && c.duration < a.duration);
  assert.equal(composeLocally(g, "full", "", null).length, 3);
});
