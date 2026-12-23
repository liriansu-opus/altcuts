import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { happen, leave, look, net, shared, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { open } from "./helpers/films.ts";
import { activeCutOf } from "../lib/cut/meta.ts";

afterEach(leave);

test("an open page follows: a new cut arrives by itself, plays, and leaves no film open behind it", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`), before = open.size;
  net.films = far.films;
  await room.boot();
  assert.deepEqual([room.state.cut!.name, room.state.playing], ["Gemini Neon", true]);
  await until("every take", () => room.media.clips.size === room.media.total);
  for (const name of ["One", "Two"]) {
    await far.cut(name);
    await until(`${name} to play`, () => room.state.cut?.name === name);
    assert.equal(open.size, before + 1);
  }
  room.toggle();
  await far.cut("Three");
  await until("Three to be offered", () => room.state.notice);
  assert.deepEqual([room.state.cut!.name, room.state.playing, room.state.cuts.at(-1)!.name], ["Two", false, "Three"], "someone who paused is not pulled away");
  room.state.notice!.action!.run();
  assert.deepEqual([room.state.cut!.name, room.state.playing, room.state.notice], ["Three", true, null]);
  room.unfollow();
  const asked = net.calls("/api/films/");
  await far.cut("Four"); happen("focus"); look(false); look(true);
  await sleep(2200);
  assert.deepEqual([net.calls("/api/films/"), room.state.cuts.at(-1)!.name], [asked, "Three"]);
  await room.boot(); // the page comes back
  await until("Four", () => room.state.cut?.name === "Four");
  assert.equal(open.size, before + 1);
  room.unfollow(); room.doc.close();
  assert.equal(open.size, before);
});

test("a version that lands in a hidden tab waits there, and is shown the moment someone looks", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`), before = open.size;
  net.films = far.films;
  await room.boot();
  const asks = () => net.calls("/api/films/"), landing = async (name: string) => {
    await far.cut(name);
    const asked = asks();
    net.gate.hold();
    await until("the next request", () => asks() > asked);
    look(false);
    net.gate.release();
    await sleep(150);
  };
  await landing("Meanwhile");
  const asked = asks();
  assert.deepEqual([room.state.cut!.name, room.state.cuts.length, room.state.hud, open.size], ["Gemini Neon", 3, null, before + 1], "nothing starts by itself where nobody looks");
  await sleep(2200);
  assert.equal(asks(), asked, "and nothing is asked for");
  look(true);
  await until("the held version", () => room.state.cut?.name === "Meanwhile", 500);
  assert.equal(asks(), asked, "it was here already");
  assert.equal(open.size, before + 1);
  await until("the watch to go on", () => asks() > asked);
  await landing("Never seen");
  room.unfollow();
  look(true); happen("focus");
  await sleep(150);
  assert.deepEqual([room.state.cut!.name, open.size], ["Meanwhile", before + 1], "who stopped watching is left alone");
});

test("a newer version brings its plans, and the file still says what plays", async () => {
  const far = await shared(), room = visit(`/?film=${far.id}`);
  net.films = far.films;
  await room.boot();
  room.playCut(room.state.cuts[0]);
  room.toggle();
  await far.cut("Newer");
  await until("the new version", () => room.state.cuts.length === 4);
  assert.equal(room.state.cut!.id, "opus", "someone who paused stays where they are");
  assert.equal(activeCutOf(room.doc.graph()), "opus", "also in the file they would download");
  assert.deepEqual([room.state.plans.size, room.state.cards], [4, []]);
  assert.equal(room.state.saved, "clean");
});
