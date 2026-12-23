import own from "../../public/samples/default/code.json" with { type: "json" };
import type { CutDoc } from "./doc.ts";
import { sha256 } from "./sha256.ts";
import type { Graph } from "./types.ts";

/** Hash to size of every graphic that ships with the bundled film. Written by scripts/build-sample.mjs. */
const OWN = new Map(Object.entries(own as Record<string, number>));

/**
 * The live graphics a film carries: pages of HTML and script inside the .cut, each drawn in a sandboxed frame.
 *
 * Whether code runs has nothing to do with whether a film can be edited. A .cut that was dropped here, opened again or
 * brought back from this browser may come from anyone, so only bytes that ship with this app are handed out. They are
 * hashed here, because the hash written in the file is whatever its author chose to write. A film that came through a
 * link gets no frame at all.
 */
export const codeLayers = (doc: CutDoc, g: Graph, shared: boolean): { id: string; html: string }[] =>
  shared ? [] : [...g.assets.values()].flatMap((a) => {
    const bytes = a.kind === "code" && a.blob ? doc.blob(a.blob) : null;
    return bytes && [...OWN.values()].includes(bytes.length) && OWN.has(sha256(bytes)) ? [{ id: a.id, html: new TextDecoder().decode(bytes) }] : [];
  });
