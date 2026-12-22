// Feeds the renderer page and pipes finished frames into ffmpeg.
//   node scripts/footage/server.mjs <workDir> [port]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "../..");
const work = process.argv[2], port = Number(process.argv[3] ?? 3491);
const MIME = { ".js": "text/javascript", ".json": "application/json", ".html": "text/html", ".jpg": "image/jpeg", ".woff2": "font/woff2" };
for (const d of ["stills", "frames", "picture"]) mkdirSync(join(work, d), { recursive: true });
const raw = ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "1280x720", "-r", "24", "-i", "-", "-vf"];
const open = new Map();
const body = (req) => new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c))); });

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), shot = url.searchParams.get("shot")?.replace(/\W/g, "");
  if (req.method === "POST") {
    const data = await body(req);
    if (url.pathname === "/still") { const p = spawn("ffmpeg", [...raw, "vflip", "-frames:v", "1", join(work, "stills", url.searchParams.get("name").replace(/[^\w.]/g, "") + ".png")]); p.stdin.end(data); p.on("close", () => res.end("ok")); return; }
    if (url.pathname === "/open") {
      mkdirSync(join(work, "frames", shot), { recursive: true });
      const input = raw.slice(0, -1);
      const p = spawn("ffmpeg", url.searchParams.get("alpha")
        ? [...input, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "24", "-g", "12", "-auto-alt-ref", "0", join(work, "picture", `${shot}.webm`)]
        : [...input, "-filter_complex", "vflip,split=2[a][b];[b]scale=640:360:flags=lanczos[s]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "8", "-pix_fmt", "yuv444p", join(work, "picture", `${shot}.mkv`), "-map", "[s]", "-q:v", "3", "-start_number", "0", join(work, "frames", shot, "%05d.jpg")], { stdio: ["pipe", "inherit", "inherit"] });
      open.set(shot, p); return res.end("ok");
    }
    const p = open.get(shot);
    if (url.pathname === "/frame") { if (p.stdin.write(data)) return res.end("ok"); p.stdin.once("drain", () => res.end("ok")); return; }
    if (url.pathname === "/close") { p.on("close", () => { open.delete(shot); res.end("ok"); }); p.stdin.end(); return; }
  }
  if (url.pathname === "/index.json") { const out = {}; for (const d of readdirSync(join(work, "frames"))) out[d] = readdirSync(join(work, "frames", d)).filter((f) => f.endsWith(".jpg")).sort().map((f) => `/work/frames/${d}/${f}`); res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(out)); }
  const map = [["/src/", here], ["/three/", join(root, "node_modules/three")], ["/work/", work]].find(([p]) => url.pathname.startsWith(p));
  const file = url.pathname === "/" ? join(here, "index.html") : url.pathname === "/card.html" ? join(root, "samples/default/card.html") : url.pathname === "/font.woff2" ? join(root, "node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2") : map ? join(map[1], normalize(url.pathname.slice(map[0].length))) : null;
  if (!file || !existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream"); res.end(readFileSync(file));
}).listen(port, "127.0.0.1", () => console.log(`renderer on http://127.0.0.1:${port}`));
