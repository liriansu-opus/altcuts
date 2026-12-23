import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Beat, glide } from "../lib/player/beat.ts";
import { Deck } from "../lib/player/deck.ts";
import type { MediaLibrary } from "../lib/player/media.ts";
import { MOST, Spent } from "../lib/player/spent.ts";
import { split } from "../scripts/perf/burst.js";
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

test("with several films on the page the videos stay hidden, and every new picture is drawn on the canvas", () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, "document"), drawn: unknown[] = [];
  const make = (tag: string) => {
    const heard = new Map<string, (() => void)[]>(), el = {
      tag, style: { visibility: "", zIndex: "" }, paused: true, readyState: 0, currentTime: 0, src: "", width: 300, height: 150, videoWidth: 0, videoHeight: 0, there: true, frame: [] as (() => void)[],
      setAttribute() {}, removeAttribute() {}, load() {}, pause() {}, play: async () => {}, remove() { el.there = false; },
      getContext: (): unknown => ({ canvas: el, drawImage: (from: unknown) => drawn.push(from) }),
      requestVideoFrameCallback(fn: () => void) { el.frame.push(fn); },
      addEventListener(name: string, fn: () => void) { heard.set(name, [...(heard.get(name) ?? []), fn]); },
      say(name: string) { for (const fn of heard.get(name) ?? []) fn(); },
      /** The browser has a new frame of this video. */
      next() { for (const fn of el.frame.splice(0)) fn(); },
      loaded() { Object.assign(el, { readyState: 4, videoWidth: 1920, videoHeight: 1080 }); el.say("loadeddata"); },
    };
    return el;
  };
  const made: ReturnType<typeof make>[] = [];
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (tag: string) => { const el = make(tag); made.push(el); return el; } } });
  try {
    const deck = new Deck({ append() {} } as unknown as HTMLElement, { get: (id: string) => ({ url: `blob:${id}` }) } as unknown as MediaLibrary, true), [front, back, canvas] = made;
    assert.equal(canvas.tag, "canvas");
    deck.show("a", 0, false);
    front.next();
    assert.equal(drawn.length, 0, "nothing to draw yet");
    front.loaded();
    assert.equal(front.style.visibility, "hidden", "a second video on the page would slow all of it down");
    assert.deepEqual([canvas.width, canvas.height], [1280, 720]);
    assert.equal(drawn.at(-1), front);
    let n = drawn.length;
    front.next(); front.next();
    assert.equal(drawn.length, n + 2, "frame after frame");
    front.say("seeked");
    assert.equal(drawn.length, n + 3, "a jump while the film stands still");
    n = drawn.length;
    deck.prepare("b", 1); back.loaded(); back.next();
    assert.equal(drawn.length, n, "the one behind is not seen");
    deck.show("b", 1, false);
    assert.equal(drawn.at(-1), back, "a cut is drawn at once, without waiting for the next frame");
    deck.dispose();
    n = drawn.length;
    back.next(); front.next(); back.next();
    assert.equal(drawn.length, n, "nothing is drawn after the deck is gone");
    assert.equal(canvas.there, false);
  } finally { if (was) Object.defineProperty(globalThis, "document", was); else delete (globalThis as { document?: unknown }).document; }
});

test("a slow press from before a burst is named, and not counted against the burst", () => {
  const press = (key: string, startTime: number, duration: number) => ({ name: "keydown", key, startTime, duration });
  // The slow one is reported last, as a browser does: an event is reported once its frame is there.
  const seen = split([press("1", 1010, 24), press("2", 1050, 32), press("s", 722, 560)], 1000);
  assert.equal(seen.worstEvent, 32);
  assert.deepEqual(seen.slowest, { name: "keydown", key: "2", duration: 32, atMs: 50 });
  assert.deepEqual(seen.prepSlowest, { name: "keydown", key: "s", duration: 560, atMs: -278 });
  assert.equal(split([press("1", 1000, 64)], 1000).worstEvent, 64, "the first press of a burst is its own");
  assert.deepEqual(split([], 1000), { worstEvent: 0, slowest: null, prepSlowest: null });
});

test("without a build the benchmark says so and leaves nothing behind", () => {
  const home = mkdtempSync(join(tmpdir(), "altcuts-test-")), temp = join(home, "tmp");
  try {
    mkdirSync(temp);
    cpSync("scripts", join(home, "scripts"), { recursive: true });
    cpSync("package.json", join(home, "package.json"));
    const { status, stderr } = spawnSync(process.execPath, [join(home, "scripts/perf-editor.mjs")], { env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, EGO_BROWSER_BIN: process.execPath }, encoding: "utf8", timeout: 20_000 });
    assert.equal(status, 2, stderr);
    assert.match(stderr, /There is no build yet/);
    assert.deepEqual(readdirSync(temp), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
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
