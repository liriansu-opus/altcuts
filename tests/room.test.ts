/** The room under pressure: exports, edits, keys and films that get in each other's way. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CutDoc } from "../lib/cut/doc.ts";
import { toFcpxml } from "../lib/cut/fcpxml.ts";
import { newFilmFromVideo } from "../lib/cut/upload.ts";
import { activeCutOf, commentsOf, cutsOf, optionsOf, slotsOf, verdictOf } from "../lib/cut/meta.ts";
import { pressKey } from "../lib/keys.ts";
import type { Saved } from "../lib/persist.ts";
import type { Room } from "../lib/store.ts";
import { SQL, db, downloads, frame, openRoom, server, sleep, until } from "./helpers/browser.ts";

const key = (room: Room, k: string) => pressKey(room, { key: k, metaKey: false, ctrlKey: false, altKey: false, target: null, preventDefault() {} });
const film = (bytes: Uint8Array | ArrayBuffer) => CutDoc.open(SQL, new Uint8Array(bytes)).graph();
const kept = (slot = "current") => db.films.get(slot) as Saved | undefined;
const bytesOf = async (i = 0) => new Uint8Array(await (await downloads[i].blob).arrayBuffer());
/** The files of a plain zip, by name. */
function unzip(b: Uint8Array) {
  const v = new DataView(b.buffer), out = new Map<string, Uint8Array>();
  for (let at = 0; v.getUint32(at, true) === 0x04034b50;) { const size = v.getUint32(at + 18, true), n = v.getUint16(at + 26, true), from = at + 30 + n; out.set(new TextDecoder().decode(b.subarray(at + 30, from)), b.slice(from, from + size)); at = from + size; }
  return out;
}
/** Press export, then key 2 before the browser has drawn a single frame. */
async function exportThenKey2(room: Room, press: () => unknown) {
  const { g, plan } = room.state;
  void press(); key(room, "2");
  assert.equal(room.state.cut?.id, "gpt", "the key was taken");
  assert.ok(room.state.plan !== plan);
  await until("the export is done", () => room.state.job?.done || room.state.notice);
  assert.equal(room.state.notice, null);
  assert.equal(downloads.length, 1);
  return { g, plan };
}

// ---- an export is what was on screen when it was asked for ----
test("finished MP4: key 2 right after the press changes neither the name nor the file", async () => {
  const { room } = await openRoom();
  await exportThenKey2(room, () => room.exportMp4("ready"));
  assert.equal(downloads[0].name, "altcuts-opus-5-6.mp4");
  assert.equal(new TextDecoder().decode(await bytesOf()), "the file /samples/default/renders/opus-5-6.mp4");
});
test("FCPXML: the project, its name and its cuts are the ones of the press", async () => {
  const { room } = await openRoom(), { g, plan } = await exportThenKey2(room, () => room.exportFcpxml());
  assert.equal(downloads[0].name, "altcuts-opus-5-6.fcpxml");
  assert.equal(new TextDecoder().decode(await bytesOf()), toFcpxml(g, plan, "Opus 5.6"));
});
test(".cut: the cut of the press is the live one in the file, and later edits are not in it", async () => {
  const { room } = await openRoom(), { switches } = room.state.cut!, slot = slotsOf(room.state.g)[0].switch, option = optionsOf(room.state.g, slot)[0].optionKey!;
  await exportThenKey2(room, () => { void room.downloadCut(); room.verdict(slot, option, "FIRE"); });
  const g = film(await bytesOf());
  assert.ok([null, "opus"].includes(activeCutOf(g)));
  for (const [sw, on] of Object.entries(switches)) assert.equal(g.nodes.get(sw)!.active, on);
  assert.equal(verdictOf(optionsOf(g, slot)[0].meta), null);
  assert.equal(verdictOf(optionsOf(room.doc.graph(), slot)[0].meta)?.tag, "FIRE");
});
test("bundle: the FCPXML and the .cut in it are both of the press", async () => {
  const { room } = await openRoom(), { switches } = room.state.cut!, { g, plan } = await exportThenKey2(room, () => room.exportBundle()), files = unzip(await bytesOf());
  assert.equal(new TextDecoder().decode(files.get("altcuts-opus-5-6.fcpxml")), toFcpxml(g, plan, "Opus 5.6"));
  const inside = film(files.get("altcuts.cut")!);
  for (const [sw, on] of Object.entries(switches)) assert.equal(inside.nodes.get(sw)!.active, on);
  for (const a of g.assets.values()) if (a.uri && a.kind !== "code") assert.ok(files.has(a.uri), a.uri);
});
test("MP4 rendered here and with ffmpeg: both get the mix of the press", async () => {
  for (const how of ["browser", "ffmpeg"] as const) {
    const { room, renders } = await openRoom(), slot = slotsOf(room.state.g)[0].switch, other = optionsOf(room.state.g, slot).find((o) => o.optionKey !== room.state.live[slot])!.optionKey!;
    room.branch(slot, other);
    room.branch(slotsOf(room.state.g)[1].switch, optionsOf(room.state.g, slotsOf(room.state.g)[1].switch).at(-1)!.optionKey!);
    assert.equal(room.state.cut, null);
    const live = { ...room.state.live }, { plan } = await exportThenKey2(room, () => room.exportMp4(how));
    assert.equal(downloads[0].name, "altcuts-mix.mp4");
    if (how === "browser") { assert.ok(renders[0].plan === plan); for (const s of plan.segments) assert.ok(renders[0].clip(s.picture!.asset)); continue; }
    const form = server.calls.find((c) => c.url === "/api/export-mp4" && c.body)!.body as FormData;
    assert.deepEqual(JSON.parse(String(form.get("switches"))), live);
    const g = film(await (form.get("cut") as Blob).arrayBuffer());
    for (const [sw, on] of Object.entries(live)) assert.equal(g.nodes.get(sw)!.active, on);
  }
});
test("two exports at once are one export", async () => {
  const { room } = await openRoom();
  void room.downloadCut(); void room.downloadCut(); void room.exportFcpxml();
  await until("done", () => room.state.job?.done);
  await sleep(200);
  assert.deepEqual(downloads.map((d) => d.name), ["altcuts.cut"]);
});
test("Reset stops an export of the film that leaves, says so, and nothing is saved later", async () => {
  for (const start of [(r: Room) => r.exportMp4("ready"), (r: Room) => { r.branch("sw_hook", "gpt"); r.branch("sw_body", "gemini"); return r.exportMp4("browser"); }]) {
    const { room } = await openRoom();
    server.gate.hold();
    void start(room); key(room, "2");
    await until("the work has begun", () => room.state.job && server.calls.length > 1);
    await sleep(180);
    await room.reset();
    assert.equal(room.state.job, null);
    assert.match(room.state.notice!.text, /was stopped/);
    server.gate.release();
    await sleep(60);
    assert.equal(downloads.length, 0);
    assert.equal(room.state.job, null);
  }
});
test("a stopped export saves nothing, and leaves the next one alone", async () => {
  const { room } = await openRoom();
  server.gate.hold();
  void room.exportMp4("ready");
  await sleep(180);
  room.state.job!.cancel!();
  assert.equal(room.state.job, null);
  server.gate.release();
  await room.exportFcpxml();
  assert.deepEqual(downloads.map((d) => d.name), ["altcuts-opus-5-6.fcpxml"]);
  assert.ok(room.state.job!.done);
});
test("a Reset stops the download at once, not when the other film is finally here", async () => {
  const { room } = await openRoom();
  key(room, "2");
  db.writes.hold(); // the last film takes its time to be written down
  void room.downloadCut();
  assert.equal(room.state.job?.label, "Writing the .cut");
  const leaving = room.reset();
  assert.ok(room.state.busy);
  assert.equal(room.state.job, null, "the note goes with the press");
  await sleep(700); // more than twice as long as the export would have needed
  assert.equal(downloads.length, 0, "no file of the film that leaves");
  db.writes.release();
  await leaving;
  assert.match(room.state.notice!.text, /Back to the bundled film\. Writing the \.cut was stopped\./);
  await sleep(400);
  assert.equal(downloads.length, 0);
  assert.equal(room.state.job, null);
});
test("the note of a finished export leaves with its film", async () => {
  const { room } = await openRoom();
  key(room, "2");
  await room.downloadCut();
  assert.ok(room.state.job?.done);
  db.writes.hold();
  const leaving = room.reset();
  assert.equal(room.state.job, null);
  db.writes.release();
  await leaving;
  assert.equal(room.state.job, null);
  assert.doesNotMatch(room.state.notice!.text, /stopped/, "it was done, so nothing was stopped");
  assert.equal(downloads.length, 1);
});
test("an export that was stopped for a film that never came is still spoken of", async () => {
  const { room, sql } = await openRoom();
  void room.downloadCut();
  sql.fail = true;
  await room.reset();
  sql.fail = false;
  assert.match(room.state.notice!.text, /no engine.*Writing the \.cut was stopped\./);
  await sleep(400);
  assert.equal(downloads.length, 0);
  await room.downloadCut();
  assert.equal(downloads.length, 1, "and the next one works");
});

// ---- one film leaves, another one comes ----
test("while the room changes films no key and no edit gets through", async () => {
  const { room } = await openRoom(), slot = slotsOf(room.state.g)[0].switch, option = optionsOf(room.state.g, slot)[0].optionKey!;
  key(room, "3");
  db.writes.hold();
  const leaving = room.reset(), { doc } = room, log = doc.log.length;
  assert.ok(room.state.busy);
  await sleep(200); // storage is slow, and the visitor is not
  for (const k of ["1", "2", "g", "c", "t", "p", "m"]) key(room, k);
  room.verdict(slot, option, "KILL"); room.branch(slot, option); room.playCut(room.state.cuts[1]); room.assemble(room.state.cuts[1].switches); room.keepMix(); room.renameCut("opus", "Mine");
  room.removeCut("opus"); room.renameLine("a", "b", "c"); room.set({ draft: { x: 0, y: 0, at: 0, event: null, line: null, quote: null } }); room.saveDraft("Hello"); room.resolveComment(commentsOf(room.state.g)[0]?.id ?? "", true);
  void room.propose(""); void room.downloadCut(); void room.reset();
  assert.equal(room.state.cut?.id, "gemini");
  assert.equal(room.state.mode, "stage");
  assert.equal(room.state.drawer, false);
  assert.equal(doc.log.length, log, "nothing reached the film that leaves");
  db.writes.release();
  await leaving;
  assert.equal(room.state.busy, false);
  assert.equal(room.state.cut?.id, "opus");
  assert.equal(room.file.log.length, 0);
  assert.equal(downloads.length, 0);
  assert.equal(activeCutOf(film(kept("previous")!.bytes)), "gemini", "the last film was put away as it was");
  key(room, "2");
  assert.equal(room.state.cut?.id, "gpt", "and now keys work again");
});
test("a save that was waiting does not touch the film that comes after a Reset", async () => {
  const { room } = await openRoom();
  key(room, "2"); // sets the timer
  assert.equal(room.state.saved, "saving");
  await room.reset();
  assert.equal(room.state.saved, "clean");
  await sleep(1300); // longer than any timer of the last film
  assert.equal(room.state.saved, "clean");
  assert.ok(!kept(), "nothing is kept");
  assert.equal(activeCutOf(film(kept("previous")!.bytes)), "gpt");
});
test("a write that is slow to land stays behind the Reset", async () => {
  const { room } = await openRoom();
  db.writes.hold();
  key(room, "2");
  await sleep(700); // the write has begun and does not end
  const leaving = room.reset();
  await sleep(200);
  key(room, "3");
  db.writes.release();
  await leaving;
  await sleep(1300);
  assert.equal(room.state.saved, "clean");
  assert.ok(!kept(), "nothing is kept");
  assert.equal(db.log.at(-1), "delete current", db.log.join(", "));
});
test("opening a .cut keeps that film, never the one before it", async () => {
  const { room } = await openRoom(), other = CutDoc.open(SQL, room.doc.export());
  other.renameCut("opus", "Someone else's");
  key(room, "2");
  db.writes.hold();
  const opening = room.open([new File([other.export() as Uint8Array<ArrayBuffer>], "theirs.cut")]);
  await sleep(200);
  key(room, "3");
  db.writes.release();
  await opening;
  await until("it is kept", () => room.state.saved === "saved");
  assert.equal(cutsOf(film(kept()!.bytes))[0].name, "Someone else's");
  assert.equal(activeCutOf(film(kept("previous")!.bytes)), "gpt");
  await room.state.notice!.action!.run();
  await until("the first film is back", () => room.state.cut?.id === "gpt" && !room.state.busy);
  await until("and kept", () => room.state.saved === "saved");
  assert.equal(cutsOf(film(kept()!.bytes))[0].name, "Opus 5.6");
});
test("when the bundled film cannot be opened, the film on screen stays open, kept and editable", async () => {
  const { room, sql } = await openRoom();
  key(room, "2");
  sql.fail = true;
  await room.reset();
  sql.fail = false;
  assert.match(room.state.notice!.text, /no engine/);
  assert.equal(room.state.cut?.id, "gpt");
  key(room, "3");
  await until("saved", () => room.state.saved === "saved");
  assert.equal(activeCutOf(film(kept()!.bytes)), "gemini");
});
test("an answer for the last film does not reach this one", async () => {
  const { room } = await openRoom();
  room.set({ env: { anthropic: true, openai: false } });
  server.gate.hold();
  server.answer = (url) => (url === "/api/propose" ? new Response(JSON.stringify({ title: "Late", bet: "Too late.", changes: [{ switch: "sw_hook", use: "gpt" }] })) : null);
  const asked = room.propose("");
  await sleep(10);
  await room.reset();
  server.gate.release();
  await asked;
  await sleep(700);
  assert.deepEqual(room.state.proposals, []);
  assert.equal(room.state.composing, false);
  assert.equal(room.state.saved, "clean");
});
/** An answer that comes piece by piece, from a server that does not care whether anyone still listens. */
function deafStream() {
  const queue: { value?: string; done: boolean }[] = [];
  let wake = () => {};
  const read = async () => { while (!queue.length) await new Promise<void>((ok) => { wake = ok; }); return queue.shift()!; };
  const push = (x: { value?: string; done: boolean }) => { queue.push(x); wake(); };
  const body = { cancel: async () => {}, pipeThrough: () => ({ getReader: () => ({ read, cancel: async () => {} }) }) };
  return { answer: { ok: true, status: 200, body } as unknown as Response, say: (title: string) => push({ value: `${JSON.stringify({ title, bet: "A bet.", changes: [{ switch: "sw_hook", use: "gpt" }] })}\n`, done: false }), end: () => push({ done: true }) };
}
test("a stream that goes on after a Reset never reaches the film that came", async () => {
  for (const early of [0, 1]) {
    const { room } = await openRoom(), stream = deafStream();
    room.set({ env: { anthropic: true, openai: false } });
    server.answer = (url, body) => (url === "/api/propose" && body ? stream.answer : null);
    const asked = room.propose("");
    await until("the answer has begun", () => server.calls.some((c) => c.url === "/api/propose" && c.body));
    await sleep(10);
    if (early) { stream.say("In time"); await until("the first bet", () => room.state.proposals.length === 1); }
    await room.reset();
    assert.equal(room.state.saved, "clean");
    stream.say("Late"); stream.end();
    await asked;
    await sleep(900); // longer than it takes to write a film down
    assert.deepEqual(room.state.proposals, []);
    assert.equal(room.state.composing, false);
    assert.equal(room.state.proposalNote, null);
    assert.equal(room.state.saved, "clean");
    assert.equal(db.log.at(-1), "delete current", db.log.join(", "));
    assert.ok(!kept(), "nothing is kept");
  }
});
test("a stream that was stopped, or asked again, adds nothing more", async () => {
  const { room } = await openRoom(), first = deafStream(), second = deafStream();
  let n = 0;
  room.set({ env: { anthropic: true, openai: false } });
  server.answer = (url, body) => (url === "/api/propose" && body ? [first, second][n++].answer : null);
  const one = room.propose("");
  await until("the first answer", () => n === 1);
  await sleep(10);
  room.stop();
  assert.equal(room.state.composing, false, "Stop is heard, whatever the server does");
  const two = room.propose("");
  await until("the second answer", () => n === 2);
  await sleep(10);
  first.say("Of the first"); first.end();
  await one;
  assert.equal(room.state.proposals.length, 0);
  assert.equal(room.state.composing, true, "the second one is still at it");
  second.say("Of the second"); second.end();
  await two;
  assert.deepEqual(room.state.proposals.map((p) => p.title), ["Of the second"]);
  assert.equal(room.state.composing, false);
});
test("a name typed for a phrase of the last film is not written into this one", async () => {
  const { room } = await openRoom();
  const upload = (name: string) => { const { doc } = newFilmFromVideo(SQL, { name, duration: 12, width: 1280, height: 720, hasSound: true, peaks: null, sha256: name, take: name }); return room.open([new File([doc.export() as Uint8Array<ArrayBuffer>], `${name}.cut`), new File(["a video"], name, { type: "video/mp4" })]); };
  await upload("one.mp4");
  const [was] = room.state.plan.lines, { film } = room.state;
  await upload("two.mp4");
  const [now] = room.state.plan.lines;
  assert.deepEqual([now.asset, now.id], [was.asset, was.id], "both films call their first phrase the same");
  assert.notEqual(room.state.film, film, "so what is being typed is thrown away with the film it belongs to");
  await until("it is kept", () => room.state.saved === "saved");
  const puts = db.log.length;
  room.renameLine(was.asset, was.id, "For the first film", film);
  assert.equal(room.state.plan.lines[0].text, now.text);
  await sleep(900);
  assert.equal(db.log.length, puts, "nothing was written");
  room.renameLine(now.asset, now.id, "For this film", room.state.film);
  assert.equal(room.state.plan.lines[0].text, "For this film");
});
test("a name typed for a cut of the last film is not written into this one", async () => {
  const { room } = await openRoom(), other = CutDoc.open(SQL, room.doc.export()), { film: was } = room.state;
  other.renameCut("opus", "Theirs");
  await room.open([new File([other.export() as Uint8Array<ArrayBuffer>], "theirs.cut")]);
  assert.equal(room.state.cuts[0].id, "opus", "both films have a cut by this id");
  assert.notEqual(room.state.film, was);
  await until("it is kept", () => room.state.saved === "saved");
  const puts = db.log.length;
  room.renameCut("opus", "For the first film", was);
  assert.equal(room.state.cuts[0].name, "Theirs");
  await sleep(900);
  assert.equal(db.log.length, puts, "nothing was written");
  room.renameCut("opus", "For this film", room.state.film);
  assert.equal(room.state.cuts[0].name, "For this film");
});

// ---- what a press costs ----
test("thirty switches never read the film back", async () => {
  const { room } = await openRoom(), doc = room.doc, read = doc.rows.bind(doc);
  let reads = 0;
  doc.rows = (sql, params) => { if (/FROM nodes ORDER BY/.test(sql)) reads++; return read(sql, params); };
  const { g, cards } = room.state;
  for (let i = 0; i < 30; i++) { key(room, String((i % 3) + 1)); await frame(); }
  assert.equal(room.file.log.length, 29); // the first press asks for the cut that already plays
  assert.equal(room.file.log[0].label, "Switch to Gemini Neon");
  assert.equal(reads, 0);
  assert.ok(room.state.g === g);
  assert.ok(room.state.cards === cards, "the live graphics are not read again either");
});
test("drawing the file does not write to it", async () => {
  const { room } = await openRoom();
  key(room, "2");
  const { version } = room.state;
  assert.equal(room.file.log.length, 0, "still owed");
  assert.equal(room.state.version, version);
  await sleep(200);
  assert.equal(room.file.log.length, 1);
  assert.equal(room.state.version, version + 1, "whoever shows the log hears about it");
});
test("a mix from the grid is on the stage from the first moment, and a cut one frame later", async () => {
  const { room } = await openRoom(), slot = slotsOf(room.state.g)[0].switch, mix = { ...room.state.live, [slot]: optionsOf(room.state.g, slot)[1].optionKey!, sw_body: optionsOf(room.state.g, "sw_body").at(-1)!.optionKey! };
  room.setMode("grid");
  const seen: unknown[] = [], off = room.subscribe(() => { if (room.state.mode === "stage" && seen.at(-1) !== room.state.plan) seen.push(room.state.plan); });
  room.assemble(mix);
  assert.equal(room.state.mode, "stage");
  assert.deepEqual(room.state.live, mix);
  assert.equal(room.state.cuts.length, 3);
  await until("the cut", () => room.state.cuts.length === 4);
  off();
  assert.equal(room.state.cut?.name, "Assembled");
  assert.equal(new Set(seen.map((p) => JSON.stringify((p as { switches: unknown }).switches))).size, 1, "one plan, start to end");
  assert.equal(activeCutOf(room.doc.graph()), room.state.cut!.id);
});
test("a proposal is on the shelf only when it is", async () => {
  const { room } = await openRoom();
  await room.propose("");
  const [p, q] = room.state.proposals;
  room.accept(p); room.accept(p);
  assert.equal(room.state.applied[p.id], "", "being made");
  assert.equal(room.state.cuts.length, 3);
  await until("made", () => room.state.applied[p.id]);
  assert.equal(room.state.cuts.length, 4);
  assert.equal(room.state.cut!.id, room.state.applied[p.id]);
  room.accept({ ...q, id: "broken", changes: [{ switch: "sw_hook", build: { label: "x", lines: [{ sound: "nobody", line: "l1" }] } }] });
  await until("refused", () => room.state.notice);
  assert.match(room.state.notice!.text, /was not created/);
  assert.equal("broken" in room.state.applied, false);
  assert.equal(room.state.applied[p.id], room.state.cuts[3].id);
});
