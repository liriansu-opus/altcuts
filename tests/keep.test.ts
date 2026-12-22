import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import initSqlJs from "sql.js";
import { composeLocally } from "../lib/cut/composer.ts";
import { CutDoc } from "../lib/cut/doc.ts";
import { NS, commentsOf, cutsOf, optionsOf, slotsOf, verdictOf } from "../lib/cut/meta.ts";
import { resolve } from "../lib/cut/resolve.ts";
import { TABLES } from "../lib/cut/schema.ts";
import { chunksOf, linesFromWords, settle, withPunctuation, wordsFrom } from "../lib/cut/transcript.ts";
import { newFilmFromVideo } from "../lib/cut/upload.ts";
import { access, isPrivate } from "../lib/server/model.ts";

const SQL = await initSqlJs();
const bytes = readFileSync(new URL("../public/samples/default/film.cut", import.meta.url));
const raw = () => new SQL.Database(new Uint8Array(bytes)); // the database writes into the array it is given
const reopen = (doc: CutDoc) => CutDoc.open(SQL, doc.export());
const words = (...w: [string, number, number][]) => w.map(([text, start, end]) => ({ text, start, end }));
const talk = () => {
  const peaks = new Float32Array(50 * 20).map((_, i) => (i % 150 < 100 ? 0.6 : 0.01));
  return newFilmFromVideo(SQL, { name: "talk.mov", duration: 20, width: 1081, height: 1920, hasSound: true, peaks }).doc;
};

test("a round trip keeps the live cut, new cuts, comments and every verdict with its reason", () => {
  const doc = CutDoc.open(SQL, bytes), before = doc.graph(), live = { ...cutsOf(before)[0].switches, sw_hook: "gpt" };
  const cut = doc.edit("Save", () => doc.saveCut({ name: "Mine", switches: live, bet: "Mine to test.", origin: "assembled" }), { author: "you" });
  doc.setSwitches(live, cut.id);
  doc.setVerdict("sw_body", "opus", "FIRE", "Closest lens");
  doc.setVerdict("sw_body", "gpt", "KEEP", "Good spare");
  doc.setVerdict("sw_hook", "gemini", "KILL", "Explains too much");
  doc.addComment({ text: "Hold here", at: 1, switches: live, x: 0.4, y: 0.6 });
  const g = reopen(doc).graph(), verdicts = (sw: string) => Object.fromEntries(optionsOf(g, sw).flatMap((o) => { const v = verdictOf(o.meta); return v ? [[o.optionKey, { tag: v.tag, reason: v.reason }]] : []; }));
  assert.equal(cutsOf(g).at(-1)!.name, "Mine");
  assert.deepEqual(Object.fromEntries([...g.nodes.values()].filter((n) => n.kind === "switch").map((n) => [n.id, n.active])), live);
  assert.deepEqual(verdicts("sw_body"), { opus: { tag: "FIRE", reason: "Closest lens" }, gpt: { tag: "KEEP", reason: "Good spare" } });
  assert.deepEqual(verdicts("sw_hook"), { gemini: { tag: "KILL", reason: "Explains too much" } });
  assert.equal(commentsOf(g).length, commentsOf(before).length + 1);
});

test("a file written under an earlier name of this app opens as if nothing happened", () => {
  const db = raw(), old = "io.earliername.";
  for (const table of TABLES) for (const [, column] of db.exec(`PRAGMA table_info(${table})`)[0].values) if (["meta", "snapshot_json"].includes(String(column)))
    db.run(`UPDATE ${table} SET ${column} = replace(${column}, '${NS}', '${old}')`);
  const doc = CutDoc.open(SQL, db.export()), g = doc.graph(), now = CutDoc.open(SQL, bytes).graph();
  assert.deepEqual(cutsOf(g), cutsOf(now));
  assert.deepEqual(slotsOf(g), slotsOf(now));
  assert.deepEqual(commentsOf(g), commentsOf(now));
  assert.ok(!Buffer.from(doc.export()).includes(old));
});

test("a copy of the bundled film from before the models opens under the new names, edits and all", () => {
  // Turn today's file back into the old one: the ids, keys and names it had then.
  const db = raw(), swap = (table: string, column: string, from: string, to: string) => db.run(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?)`, [from, to]);
  db.run("PRAGMA foreign_keys = OFF");
  db.run("UPDATE film SET id = 'alternate_cuts'");
  for (const [now, id, name] of [["opus", "full", "Full Story"], ["gpt", "punchy", "Punchy"], ["gemini", "visual", "Visual Proof"]]) { swap("film", "meta", `"id":"${now}"`, `"id":"${id}"`); swap("film", "meta", `"name":"${{ opus: "Opus 5.6", gpt: "GPT 6.3 Astra", gemini: "Gemini Neon" }[now]}"`, `"name":"${name}"`); }
  swap("film", "meta", '"altcuts"', '"Alternate Cuts"'); swap("film", "meta", '"End"', '"Ending"'); swap("film", "meta", "renders/opus-5-6.mp4", "renders/full.mp4");
  for (const [id, label] of [["sw_hook__gpt", "Cold open"], ["sw_ending__gpt_gemini", "Lights out"], ["sw_proof__gemini", "Macro"]]) db.run("UPDATE nodes SET meta = json_set(meta, ?, ?) WHERE id = ?", [`$."${NS}label"`, label, id]);
  const g0 = cutsOf(CutDoc.open(SQL, bytes).graph()), mine = { id: "mine", name: "Punchy", origin: "assembled", bet: "Hook: Cold open, Ending: Lights out", switches: g0[1].switches };
  db.run(`UPDATE film SET meta = json_insert(meta, '$."${NS}cuts"[#]', json(?))`, [JSON.stringify(mine)]);
  const doc = CutDoc.open(SQL, db.export()), g = doc.graph(), now = CutDoc.open(SQL, bytes).graph();
  assert.deepEqual(cutsOf(g).map((c) => c.name), ["Opus 5.6", "GPT 6.3 Astra", "Gemini Neon", "Punchy"]); // the last is someone's own
  assert.equal(cutsOf(g)[3].bet, "Hook: GPT 6.3 Astra, End: GPT 6.3 Astra + Gemini Neon");
  assert.equal(cutsOf(g)[0].render, cutsOf(now)[0].render);
  assert.deepEqual(slotsOf(g), slotsOf(now));
  assert.equal(g.film.meta.title, "altcuts");
  for (const s of slotsOf(now)) assert.deepEqual(optionsOf(g, s.switch).map((o) => o.meta[`${NS}label`]), optionsOf(now, s.switch).map((o) => o.meta[`${NS}label`]));
  assert.equal(commentsOf(g).length, commentsOf(now).length);
  assert.equal(doc.log.length, 0);
  assert.deepEqual(cutsOf(reopen(doc).graph()), cutsOf(g));
});

test("a .cut from another tool, with no slots or cuts of ours, still opens and plays", () => {
  const db = raw();
  const meta = JSON.parse(String(db.exec("SELECT meta FROM film")[0].values[0][0])) as Record<string, unknown>;
  db.run("UPDATE film SET meta = ?", [JSON.stringify(Object.fromEntries(Object.entries(meta).filter(([k]) => !k.startsWith(NS))))]);
  const g = CutDoc.open(SQL, db.export()).graph();
  assert.equal(slotsOf(g).length, 5);
  assert.equal(cutsOf(g).length, 1);
  assert.ok(resolve(g, cutsOf(g)[0].switches).duration > 10);
});

test("a phrase takes the title it is given, and a transcript moves comments onto the word", () => {
  const doc = talk();
  assert.equal(doc.graph().film.width % 2, 0);
  const plan = () => { const g = doc.graph(); return resolve(g, cutsOf(g)[0].switches); };
  const [first, second] = plan().lines;
  doc.renameLine("source", second.id, "Why we started");
  assert.equal(reopen(doc).graph().events.get("phrase_002")!.label, "Why we started");
  doc.addComment({ text: "This word", at: second.start + 0.9, switches: cutsOf(doc.graph())[0].switches, x: 0.5, y: 0.5, line: second.id });
  // The service lets the second sentence begin half a second too early, inside the pause.
  doc.applyTranscript("source", linesFromWords(words(["Hello", 0.1, 0.8], ["there.", 0.8, 1.9], ["We", 2.5, 3.2], ["started", 3.2, 4.2], ["small.", 4.2, 5])));
  const lines = plan().lines, comment = commentsOf(reopen(doc).graph())[0];
  assert.deepEqual(lines.map((l) => l.text), ["Hello there.", "We started small."]);
  assert.ok(Math.abs(lines[1].start - second.start) < 0.05 && first.start < 0.1);
  assert.equal(comment.quote, "started");
  assert.equal(composeLocally(doc.graph(), "full", "", comment).length, 3);
});

test("transcripts: full stops, pauses, pieces and drifting times", () => {
  const w = withPunctuation(words(["one", 0, 1], ["two", 1, 2], ["three", 4, 5]), "One two. Three!");
  assert.deepEqual(w.map((x) => x.text), ["One", "two.", "Three!"]);
  assert.deepEqual(linesFromWords(w).map((l) => l.text), ["One two.", "Three!"]);
  const zh = wordsFrom({ text: "\u6211\u4eec\u5f00\u59cb\uff0c\u5427\u3002\u597d", words: ["\u6211\u4eec", "\u5f00\u59cb", "\u5427", "\u597d"].map((word, i) => ({ word, start: i, end: i + 1 })) })!;
  assert.deepEqual(linesFromWords(zh).map((l) => l.text), ["\u6211\u4eec\u5f00\u59cb\uff0c\u5427\u3002", "\u597d"]);
  const at = (text: string, i: number) => ({ text, offsets: { from: i * 100, to: i * 100 + 100 } });
  assert.deepEqual(wordsFrom({ transcription: [{ ...at("", 0), tokens: [at("[_BEG_]", 0), at(" Keep", 0), at("ing", 1), at(" it", 2), at(".", 3), at("\u597d", 4), at("\u7684", 5), at("\u3002", 6)] }] })!.map((x) => x.text), ["Keeping", "it.", "\u597d", "\u7684\u3002"]);
  const parts = chunksOf(new Float32Array(50 * 300).map((_, i) => (i === 50 * 100 ? 0 : 1)), 50, 300);
  assert.equal(parts[0][0], 0);
  assert.equal(parts.at(-1)![1], 300);
  assert.ok(parts.every(([a, b], i) => b - a <= 110 && (i === 0 || parts[i - 1][1] === a)));
  const [l] = settle(linesFromWords(words(["late", 2.4, 3], ["start.", 3, 4])), [{ start: 0, end: 2 }, { start: 3, end: 4 }]);
  assert.deepEqual([l.start, l.words[0].start, l.end], [3, 3, 4]);
  const run = linesFromWords(words(["we", 0, 1], ["shot", 1, 2], ["it", 2, 2.6], ["two", 2.6, 3.5], ["of", 3.5, 4], ["them", 4, 5]));
  assert.deepEqual(settle(run, [{ start: 0, end: 2.4 }, { start: 2.9, end: 5 }]).map((x) => x.text), ["we shot it", "two of them"]);
});

test("a visitor's endpoint cannot reach this server's network, and never gets this server's key", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.ok(isPrivate(ip), ip);
  for (const ip of ["1.1.1.1", "172.32.0.1", "2606:4700::1111"]) assert.ok(!isPrivate(ip), ip);
  const ask = (headers: Record<string, string>) => access(new Request("http://app.test/", { headers }), "openai");
  process.env.OPENAI_API_KEY = "server";
  try {
    assert.equal((await ask({ "x-model-base": "https://elsewhere.test/v1" })).base, "https://api.openai.com/v1");
    assert.deepEqual(await ask({ "x-model-key": "mine", "x-model-name": "m-1" }), { key: "mine", base: "https://api.openai.com/v1", model: "m-1" });
    for (const base of ["https://127.0.0.1/v1", "https://[::1]/v1", "http://1.1.1.1/v1", "https://user:pass@1.1.1.1/", "file:///etc/hosts", "nonsense"]) await assert.rejects(ask({ "x-model-key": "mine", "x-model-base": base }), base);
  } finally { delete process.env.OPENAI_API_KEY; }
});
