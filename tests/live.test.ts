import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { happen, leave, look, net, shared, sleep, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { open } from "./helpers/films.ts";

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
