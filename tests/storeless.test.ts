import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { leave, until, visit } from "./helpers/page.ts"; // first: it is the browser
import { SQL, film, open } from "./helpers/films.ts";
import { CutDoc } from "../lib/cut/doc.ts";

afterEach(leave);

test("a browser that is set to keep nothing still opens films, and warns before one is lost", async () => {
  let asked = 0;
  const real = indexedDB, refuse = { open: () => { asked++; throw new DOMException("Not here.", "SecurityError"); } }, set = (value: unknown) => Object.defineProperty(globalThis, "indexedDB", { value, configurable: true, writable: true });
  const named = (name: string) => { const doc = CutDoc.open(SQL, film); try { doc.renameCut("opus", name); return [new File([doc.export() as Uint8Array<ArrayBuffer>], `${name}.cut`)]; } finally { doc.close(); } };
  set(refuse);
  const room = visit();
  await room.boot();
  await room.open(named("One"));
  assert.equal(room.state.cuts[0].name, "One", "there is nothing here to protect");
  await until("the save to fail", () => room.state.saved === "failed");
  assert.match(room.state.notice!.text, /Download the \.cut/);
  await room.open(named("Two"));
  assert.deepEqual([room.state.cuts[0].name, room.state.notice!.action, open.size], ["One", undefined, 1]);
  assert.match(room.state.notice!.text, /would be lost, so Two\.cut was not opened/);
  // Storage that comes back halfway could hold a film nobody has seen, so it stays shut for this page.
  set(real);
  room.renameCut("opus", "Three");
  await until("the save to fail again", () => room.state.saved === "failed");
  assert.equal(asked, 1);
});
