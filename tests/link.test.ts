import assert from "node:assert/strict";
import { test } from "node:test";
import { cutsOf } from "../lib/cut/meta.ts";
import { fromBase64Url, gunzip, gzip, toBase64Url } from "../lib/cut/pack.ts";
import { resolve } from "../lib/cut/resolve.ts";
import { packCut, unpackCut } from "../lib/cut/share.ts";
import { FileDriver } from "../lib/mcp/store.ts";
import { agent, answerFirst } from "./helpers/agent.ts";
import { film, open, scratch, withFilm } from "./helpers/films.ts";

const graph = await withFilm((doc) => doc.graph()), place = scratch(), unpack = (link: string, bytes: Uint8Array = film) => withFilm((doc) => unpackCut(doc, link), bytes);

test("a permalink carries options that earlier proposals built, and survives nothing less than the whole link", async () => {
  const r = agent(new FileDriver(place())), { filmId } = await r.call("create_film"), one = await r.call("propose_cut", { filmId, ...answerFirst("One") });
  const film = await r.call("get_film", { filmId }), built = film.cuts.at(-1).switches.sw_hook;
  assert.equal(built, "answer-first");
  const two = await r.call("propose_cut", { filmId, title: "Two", bet: "Builds on the first.", base: "gemini", changes: [{ switch: "sw_hook", use: built }, { switch: "sw_ending", build: { label: "Callback", lines: [{ sound: "hook_cold", line: "survived" }, { sound: "end_slam", line: "deleted" }] } }] });
  for (const cut of [one, two]) {
    const link = new URL(cut.permalinkUrl).hash.slice(3);
    await withFilm(async (doc) => {
      const again = await unpackCut(doc, link), plan = resolve(doc.graph(), again.switches);
      assert.deepEqual([again.name, +plan.duration.toFixed(2), plan.lines.map((l) => l.text).join(" ")], [cut.name, cut.durationSec, cut.transcript]);
    });
    assert.equal(new URL(cut.editorUrl).hash, `#p=${link}`);
    const typo = `${link.slice(0, 40)}${link[40] === "A" ? "B" : "A"}${link.slice(41)}`;
    for (const bad of [link.slice(0, -6), typo, "", "%%%", "A".repeat(9000)]) await assert.rejects(unpack(bad), /damaged/);
  }
  await assert.rejects(unpack(toBase64Url(await gzip(new Uint8Array(5_000_000)))), /damaged/);
  await withFilm(async (doc) => {
    const odd = doc.edit("x", () => { doc.addOption(doc.graph(), "sw_hook", { key: "odd", label: "Odd", origin: "ai", slices: [{ sound: "hook_cold", picture: "hook_cold", in: [0, 1], out: [1, 1] }] }); return doc.saveCut({ name: "Odd", origin: "ai", switches: { ...cutsOf(doc.graph())[0].switches, sw_hook: "odd" } }); });
    assert.equal(await packCut(graph, doc.graph(), odd), null, "no recipe, no link");
  });
});

test("a link plays what it played when it was made, or says why it cannot", async () => {
  const cut = (id: string) => cutsOf(graph).find((c) => c.id === id)!, link = (await packCut(graph, graph, cut("gpt")))!;
  const parts = JSON.parse(new TextDecoder().decode(await gunzip(fromBase64Url(link), 9000))) as unknown[], forge = async (at: Record<number, unknown>) => toBase64Url(await gzip(new TextEncoder().encode(JSON.stringify(parts.map((p, i) => (i in at ? at[i] : p))))));
  assert.equal((await unpack(link)).id, "gpt");
  assert.equal(await forge({}), link);
  await assert.rejects(unpack(await forge({ 0: 1 })), /damaged/);
  for (const at of [{ 2: "0".repeat(16) }, { 5: "nobody" }, { 6: [["sw_hook", "nowhere"]] }, { 5: "opus" }]) await assert.rejects(unpack(await forge(at)), /cannot make/, JSON.stringify(at));
  // Another release of the bundled film: other footage, other times, other words, or another order.
  for (const sql of [
    "UPDATE assets SET sha256 = 'other' WHERE id IN (SELECT asset_id FROM nodes)", "UPDATE nodes SET in_num = in_num + in_den WHERE kind = 'media' AND in_num IS NOT NULL",
    "UPDATE events SET label = label || ' now'", "UPDATE nodes SET ord = 100 - ord",
  ]) {
    const other = await withFilm((doc) => { doc.db.run("PRAGMA foreign_keys = OFF"); doc.db.run(sql); return doc.export(); });
    await assert.rejects(unpack(link, other), /earlier version of the bundled film/, sql);
  }
  // A release that touches nothing this cut plays leaves it alone.
  const near = await withFilm((doc) => { doc.db.run("INSERT INTO assets (id, kind, sha256) VALUES ('extra', 'av', 'x')"); return doc.export(); });
  assert.equal((await unpack(link, near)).id, "gpt");
  assert.equal(open.size, 0);
});
