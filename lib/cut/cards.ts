import type { CutDoc } from "./doc.ts";
import type { Graph } from "./types.ts";

/**
 * The live graphics a film carries: pages of HTML and script inside the .cut, each drawn in a sandboxed frame.
 * A film that came through a link was written by someone else, so none of its code is handed out and no frame is made.
 */
export const codeLayers = (doc: CutDoc, g: Graph, shared: boolean): { id: string; html: string }[] =>
  shared ? [] : [...g.assets.values()].filter((a) => a.kind === "code" && a.blob).map((a) => ({ id: a.id, html: doc.blobText(a.blob!) ?? "" }));
