/** The MCP endpoint: stateless Streamable HTTP, for both the 2026-07-28 protocol and 2025 clients. */
import { AsyncLocalStorage } from "node:async_hooks";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { INSTRUCTIONS } from "./guide.ts";
import { allowedOrigin, callerOf, foreignOrigin, guarded, newLimits, siteOf, tooMany, type Limits } from "./guard.ts";
import { store as sharedStore, type Driver } from "./store.ts";
import { Problem, checkCut, createFilm, getFilm, proposeCut, readShared, type Desk } from "./tools.ts";

const filmId = z.string().max(100).describe("The filmId that create_film returned");
const line = z.object({
  sound: z.string().max(80).describe("Sound id from get_film"),
  line: z.string().max(80).describe("Line id listed for that sound"),
  picture: z.string().max(80).optional().describe("A picture listed for that line. Leave out for the default camera"),
});
const change = z.object({
  switch: z.string().max(80).describe("Slot id, such as sw_hook"),
  use: z.string().max(80).optional().describe("Key of an option that exists"),
  build: z.object({ label: z.string().min(1).max(32), note: z.string().max(160).optional(), lines: z.array(line).min(1).max(12).describe("Filmed lines in playing order") }).optional().describe("A new option made of filmed lines"),
}).describe("Give either use or build");

const answer = (v: unknown, isError = false) => ({ isError, content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v) }] });
async function reply(job: () => Promise<unknown>) {
  try { return answer(await job()); } catch (e) {
    if (e instanceof Problem) return answer(e.detail, true);
    console.error("altcuts mcp:", e instanceof Error ? e.message : "unknown error");
    return answer({ error: "server_error", message: "altcuts could not finish this. If you were adding a cut, call get_film first to see whether it arrived, then try again." }, true);
  }
}

export function makeServer(store: () => Driver = sharedStore, limits: Limits = newLimits(), env: Record<string, string | undefined> = process.env) {
  const site = new AsyncLocalStorage<string>(), desk = (): Desk => ({ store: store(), site: site.getStore()! });
  const handler = createMcpHandler((server) => {
    server.registerTool("create_film", {
      title: "Start a film", description: "Start a session from the bundled film. Returns filmId (keep it, it can write), editorUrl (read-only, give it to the person now so they can watch cuts arrive) and kept (how long this server holds the film).",
      inputSchema: z.object({}), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, () => reply(() => createFilm(desk())));
    server.registerTool("get_film", {
      title: "Read a film", description: "Read the film before you cut it: slots, options, every filmed line with its cameras, the cuts so far, and the version.",
      inputSchema: z.object({ filmId }), annotations: { readOnlyHint: true, openWorldHint: false },
    }, (a) => reply(() => getFilm(desk(), a.filmId)));
    server.registerTool("propose_cut", {
      title: "Add a cut", description: "Add one alternate cut. Nothing that exists is changed. An Editor tab that is in view picks it up in two or three seconds. If the answer has problems, nothing was written: fix them and call again. Give the person editorUrl and permalinkUrl exactly as returned. A permalinkUrl of null comes with a warning: the cut was written, so do not add it again.",
      inputSchema: z.object({
        filmId, title: z.string().trim().min(1).max(40).describe("At most 40 characters. Three words or fewer read best. A title that is taken is allowed, with a warning"), bet: z.string().trim().min(1).max(220).describe("One concrete sentence: what this cut gambles on. At most 220 characters, and under 110 reads best"),
        base: z.string().max(80).optional().describe("cutId to start from. The first cut by default"), changes: z.array(change).min(1).max(4),
        expectedVersion: z.number().int().min(1).optional().describe("Fail if the film has moved on from this version. Leave out to add to the latest one"),
      }), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, ({ filmId: id, expectedVersion, ...ask }) => reply(() => proposeCut(desk(), id, ask, expectedVersion)));
    server.registerTool("check_cut", {
      title: "Check a cut", description: "Length, segments, transcript, out-of-range times and warnings of any one cut, the bundled ones too, and its links.",
      inputSchema: z.object({ filmId, cutId: z.string().max(80).optional().describe("The newest cut by default") }), annotations: { readOnlyHint: true, openWorldHint: false },
    }, (a) => reply(() => checkCut(desk(), a.filmId, a.cutId)));
    server.registerTool("get_cut_guide", {
      title: "How to write a cut", description: "The rules and the craft of a good cut. Read it once before the first propose_cut if you have not seen it.",
      inputSchema: z.object({}), annotations: { readOnlyHint: true, openWorldHint: false },
    }, () => reply(async () => INSTRUCTIONS));
  }, { serverInfo: { name: "altcuts", version: "0.1.0" }, instructions: INSTRUCTIONS, maxSubscriptions: 0 });

  const mcp = guarded((req) => site.run(siteOf(req, env), () => handler(req)), limits, env);

  /** The film itself, packed, for a page that watches it. An unchanged film costs an empty 304. */
  async function film(req: Request, id: string): Promise<Response> {
    if (!allowedOrigin(req, env)) return foreignOrigin();
    const wait = limits.reads.hit(callerOf(req, env));
    if (wait) return tooMany(wait);
    const known = req.headers.get("if-none-match")?.replace(/^W\//, "").trim(), headers = { "cache-control": "no-store" };
    let found: Awaited<ReturnType<typeof readShared>>;
    try { found = await readShared(store(), id, known); } catch (e) {
      console.error("altcuts films:", e instanceof Error ? e.message : "unknown error");
      return Response.json({ error: "The film store did not answer." }, { status: 503, headers: { ...headers, "retry-after": "5" } });
    }
    if (!found) return Response.json({ error: "There is no such film here. It may have expired." }, { status: 404, headers });
    const own = { ...headers, etag: found.tag, "x-cut-version": String(found.version) };
    if (!found.data) return new Response(null, { status: 304, headers: own });
    return new Response(found.data as Uint8Array<ArrayBuffer>, { headers: { ...own, "content-type": "application/gzip", "content-length": String(found.data.length) } });
  }
  return { mcp, film };
}
/** One set of limits for the whole process, whichever route is asked. */
const shared = globalThis as { __altcutsServer?: ReturnType<typeof makeServer> };
export const server = () => (shared.__altcutsServer ??= makeServer());
