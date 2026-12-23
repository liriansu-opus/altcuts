/** Films of someone's own, and what this browser holds of them. */
import { kept, until } from "./page.ts"; // first: it is the browser
import { SQL, film } from "./films.ts";
import { CutDoc } from "../../lib/cut/doc.ts";
import { cutsOf } from "../../lib/cut/meta.ts";
import { sha256 } from "../../lib/cut/sha256.ts";
import type { Saved } from "../../lib/persist.ts";
import type { Room } from "../../lib/store.ts";

/** A film of someone's own: the bundled takes, one more cut, and optionally more. */
export function filmWith(name: string, also?: (doc: CutDoc) => void): Uint8Array<ArrayBuffer> {
  const doc = CutDoc.open(SQL, film);
  try {
    const cut = doc.edit("Save", () => doc.saveCut({ name, switches: { ...cutsOf(doc.graph())[0].switches, sw_hook: "gemini" }, bet: "Mine.", origin: "assembled" }));
    doc.setSwitches(cut.switches, cut);
    also?.(doc);
    return doc.export() as Uint8Array<ArrayBuffer>;
  } finally { doc.close(); }
}
export const saved = (name: string): Saved => ({ bytes: filmWith(name), sample: true, media: {}, log: [], time: 0, room: { tab: "transcript", proposals: [], applied: {}, proposalNote: null, proposalFor: null }, at: 1 });
export const dropped = (name: string, bytes = filmWith(name)) => [new File([bytes], `${name}.cut`)];
export const lastCut = (bytes: Uint8Array) => { const doc = CutDoc.open(SQL, bytes); try { return cutsOf(doc.graph()).at(-1)!.name; } finally { doc.close(); } };
export const settled = (room: Room) => until("the film to be saved", () => room.state.saved === "saved");
export const firstCut = (bytes: Uint8Array) => { const doc = CutDoc.open(SQL, bytes); try { return cutsOf(doc.graph())[0].name; } finally { doc.close(); } };
/** What this browser holds, down to the byte. */
export const held = () => (["current", "previous"] as const).map((slot) => { const f = kept(slot); return f ? `${sha256(f.bytes)} ${f.at}` : null; });
export const HOW = [["throws on the spot", "throw"], ["is taken back at the end", "abort"]] as const;
