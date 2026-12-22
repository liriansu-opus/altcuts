import assert from "node:assert/strict";
import { test } from "node:test";
import { Beat, glide } from "../lib/player/beat.ts";
import { Deck } from "../lib/player/deck.ts";
import type { MediaLibrary } from "../lib/player/media.ts";
import { MOST, Spent } from "../lib/player/spent.ts";
import { serve } from "../scripts/perf/serve.js";

const alive = (pid = 0) => { try { return pid > 0 && process.kill(pid, 0); } catch { return false; } };

test("videos that left the page never pile up past the limit, and all of them are let go, oldest first", () => {
  const freed: number[] = [], due: (() => void)[] = [];
  const spent = new Spent<number>((n) => freed.push(n), (fn) => due.push(fn));
  let most = 0;
  for (let i = 0; i < 200; i++) { spent.add(i); most = Math.max(most, spent.size); }
  assert.equal(most, MOST);
  assert.equal(freed.length, 200 - MOST);
  assert.equal(due.length, 1, "one timer, however many are waiting");
  while (due.length) due.shift()!();
  assert.equal(spent.size, 0);
  assert.deepEqual(freed, Array.from({ length: 200 }, (_, i) => i));
  spent.add(200);
  assert.equal(due.length, 1, "the line starts again after it ran empty");
});

test("a server that never says it is ready is stopped, not left behind", async () => {
  const server = serve({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], timeout: 400 });
  assert.ok(alive(server.pid));
  await assert.rejects(server.ready, /took too long/);
  assert.ok(!alive(server.pid));
});

test("a server that ignores the polite signal is stopped all the same", async () => {
  const server = serve({ command: process.execPath, args: ["-e", "process.on('SIGTERM', () => {}); console.log('Ready http://127.0.0.1:4321'); setInterval(() => {}, 1000)"], timeout: 5000 });
  assert.equal(await server.ready, "http://127.0.0.1:4321");
  await server.stop();
  assert.ok(!alive(server.pid));
});

test("a server that crashes or does not exist says why", async () => {
  await assert.rejects(serve({ command: process.execPath, args: ["-e", "console.error('port taken'); process.exit(1)"] }).ready, /did not start[^]*port taken/);
  await assert.rejects(serve({ command: "/no/such/program", args: [] }).ready, /could not be started/);
});

test("a video stays out of the page until it has a picture, each time it is given another take", () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, "document");
  const video = () => {
    const heard = new Map<string, (() => void)[]>();
    return {
      style: { visibility: "", zIndex: "" }, paused: true, readyState: 0, currentTime: 0, src: "",
      setAttribute() {}, pause() {}, play: async () => {},
      addEventListener(name: string, fn: () => void) { heard.set(name, [...(heard.get(name) ?? []), fn]); },
      say(name: string) { for (const fn of heard.get(name) ?? []) fn(); },
    };
  };
  const made: ReturnType<typeof video>[] = [];
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => { const v = video(); made.push(v); return v; } } });
  try {
    const deck = new Deck({ append() {} } as unknown as HTMLElement, { get: (id: string) => ({ url: `blob:${id}` }) } as unknown as MediaLibrary), [front, back] = made;
    assert.deepEqual([front.style.visibility, back.style.visibility], ["hidden", "hidden"]);
    deck.show("a", 0, false);
    assert.equal(front.style.visibility, "hidden", "a source is not a picture yet");
    front.say("loadeddata");
    assert.equal(front.style.visibility, "", "whatever the deck around it says from here on");
    deck.prepare("b", 1); back.say("loadeddata");
    assert.equal(back.style.visibility, "");
    deck.prepare("b", 3);
    assert.equal(back.style.visibility, "", "the same take only moves");
    deck.prepare("c", 1);
    assert.equal(back.style.visibility, "hidden");
    assert.equal(front.style.visibility, "", "what is on screen stays there");
  } finally { if (was) Object.defineProperty(globalThis, "document", was); else delete (globalThis as { document?: unknown }).document; }
});

test("what moves by itself never draws on two frames in a row of a fast screen, and on every frame of a slow one", () => {
  const drawn = (rate: number) => { const beat = new Beat(); return Array.from({ length: rate }, (_, i) => beat.next((i * 1000) / rate)); };
  for (const rate of [90, 120, 144, 240]) {
    const on = drawn(rate);
    assert.ok(on.every((x, i) => !x || !on[i + 1]), `${rate} frames a second`);
    assert.ok(on.filter(Boolean).length >= 45, `${rate} frames a second still move smoothly`);
  }
  for (const rate of [30, 60, 75]) assert.ok(drawn(rate).every(Boolean), `${rate} frames a second`);
});

test("the playhead catches up with a film that plays, and lands exactly when the film stands still", () => {
  const speed = 40, step = speed / 30;
  let at = 0, frames = 0;
  for (let to = 200; (at = glide(at, to, step)) !== to; to += speed / 60) assert.ok(++frames < 30, "it is always behind, so it draws on every frame");
  at = 0; frames = 0;
  while (at !== 200) { at = glide(at, 200); assert.ok(++frames < 40); }
});
