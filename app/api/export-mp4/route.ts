import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import initSqlJs from "sql.js";
import { CutDoc } from "@/lib/cut/doc.ts";
import { mp4Args } from "@/lib/cut/mp4.ts";
import { resolve } from "@/lib/cut/resolve.ts";
import type { Graph, Switches } from "@/lib/cut/types.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const LIBRARIES: Record<string, string> = { default: join(process.cwd(), "public", "samples", "default") };
const fail = (error: string, status: number) => Response.json({ error }, { status });

const run = (args: string[], signal?: AbortSignal) => new Promise<{ code: number | null; err: string }>((done) => {
  const p = spawn(/*turbopackIgnore: true*/ FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"], signal });
  let err = "";
  p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
  p.on("error", (e) => done({ code: -1, err: e.message }));
  p.on("close", (code) => done({ code, err }));
});
let known: Promise<boolean> | null = null;
const available = () => (process.env.VERCEL ? Promise.resolve(false) : (known ??= run(["-hide_banner", "-version"]).then((r) => r.code === 0)));

export const GET = async () => Response.json({ ffmpeg: await available() });

export async function POST(req: Request) {
  if (!(await available())) return fail("There is no ffmpeg on this server. Use Export MP4, which renders in the browser.", 501);
  // A page on another site must not be able to start renders on this machine.
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return fail("Cross-site requests are not allowed.", 403);
  const form = await req.formData().catch(() => null), cut = form?.get("cut");
  if (!form || !(cut instanceof Blob)) return fail("Send the .cut file as form data.", 400);

  const dir = await mkdtemp(join(tmpdir(), "altcuts-"));
  const clean = () => rm(dir, { recursive: true, force: true });
  try {
    const SQL = await initSqlJs();
    const doc = CutDoc.open(SQL, new Uint8Array(await cut.arrayBuffer()));
    let g: Graph;
    try { g = doc.graph(); } finally { doc.close(); }
    const plan = resolve(g, JSON.parse(String(form.get("switches") ?? "{}")) as Switches);
    if (plan.duration > 1800) { await clean(); return fail("This export is limited to 30 minutes.", 413); }

    const library = LIBRARIES[String(form.get("library") ?? "")], paths = new Map<string, string>();
    let n = 0;
    for (const [name, value] of form) if (name.startsWith("media:") && value instanceof Blob) {
      const path = join(dir, `in${n++}`);
      await writeFile(path, Readable.fromWeb(value.stream() as Parameters<typeof Readable.fromWeb>[0]));
      paths.set(name.slice(6), path);
    }
    // File names inside a .cut are untrusted: they may only point below the bundled library folder.
    const inLibrary = (uri: string | null | undefined) => {
      if (!library || !uri || uri.includes("\0") || /^[a-z]+:/i.test(uri)) return null;
      const path = normalize(join(/*turbopackIgnore: true*/ library, uri));
      return path.startsWith(library + sep) ? path : null;
    };
    const wanted = new Set<string>();
    const locate = ({ asset, uri }: { asset?: string; uri?: string }) => {
      const p = (asset && paths.get(asset)) || inLibrary(asset ? g.assets.get(asset)?.uri : uri);
      if (p) wanted.add(p);
      return p;
    };
    const out = join(dir, "out.mp4"), job = mp4Args(g, plan, locate, out);
    for (const p of wanted) if (!(await stat(p).catch(() => null))?.isFile()) throw new Error("A media file of this film is missing on the server.");
    const { code, err } = await run(job.args, req.signal);
    if (code !== 0) { console.error("ffmpeg:", err); throw new Error("ffmpeg could not render this cut."); }
    const size = (await stat(out)).size;
    const file = createReadStream(out);
    file.on("close", () => void clean());
    return new Response(Readable.toWeb(file) as ReadableStream, { headers: { "content-type": "video/mp4", "content-length": String(size), "content-disposition": 'attachment; filename="cut.mp4"', "x-frames": String(job.frames), "x-skipped-overlays": String(job.unsupported.length) } });
  } catch (e) {
    await clean();
    return fail((e as Error).message, 422);
  }
}
