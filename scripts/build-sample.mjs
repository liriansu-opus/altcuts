#!/usr/bin/env node
// Turns a folder of takes into a playable sample: conformed media, a real
// film.cut and one finished MP4 per named cut.
//
//   npm run sample                                   rebuild the bundled sample
//   npm run sample -- samples/mine/manifest.json     build your own (see SAMPLES.md)
//   npm run sample -- <manifest> --no-media          keep the takes, rewrite film.cut and the MP4s
//   npm run sample -- <manifest> --no-renders        skip the MP4s
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve as abs } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import initSqlJs from "sql.js";
import { CutDoc } from "../lib/cut/doc.ts";
import { KEY } from "../lib/cut/meta.ts";
import { mp4Args } from "../lib/cut/mp4.ts";
import { fromSec, r, toFrame } from "../lib/cut/rational.ts";
import { resolve } from "../lib/cut/resolve.ts";
import { linesFromWords, wordsFrom } from "../lib/cut/transcript.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const manifestPath = abs(root, args.find((a) => !a.startsWith("--")) ?? "samples/default/manifest.json");
const here = dirname(manifestPath);
const M = JSON.parse(readFileSync(manifestPath, "utf8"));
const out = abs(root, M.out);
const fps = r(...(Array.isArray(M.fps) ? M.fps : [M.fps, 1])), rate = fps[0] / fps[1];
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg", FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
for (const d of ["media", "renders"]) mkdirSync(join(out, d), { recursive: true });
const run = (cmd, a) => execFileSync(cmd, a, { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 28 });

// ---------- media: same size, same frame rate, a keyframe every half second ----------
const target = (a) => `media/${a.id}.${a.kind === "audio" ? "m4a" : a.kind === "image" ? "jpg" : "mp4"}`;
for (const a of M.assets) {
  const to = join(out, target(a)), from = [a.source && abs(here, a.source), abs(here, a.file)].find((p) => p && existsSync(p));
  if (args.includes("--no-media") || !from || from === to) { if (!existsSync(to)) throw new Error(`No media for ${a.id}: looked for ${a.source ?? a.file}`); continue; }
  const scale = `fps=${rate},scale=${M.width}:${M.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${M.width}:${M.height},setsar=1`;
  const video = ["-vf", scale, "-c:v", "libx264", "-preset", "veryslow", "-crf", String(a.crf ?? M.crf ?? 27), "-x264-params", "aq-mode=3", "-pix_fmt", "yuv420p", "-g", String(Math.round(rate / 2)), "-keyint_min", String(Math.round(rate / 2)), "-sc_threshold", "0", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"];
  const audio = ["-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-ac", "2"];
  const extra = a.sound ? ["-i", abs(here, a.sound)] : [];
  const map = a.sound ? ["-map", "0:v:0", "-map", "1:a:0"] : [];
  run(FFMPEG, ["-v", "error", "-y", "-i", from, ...extra, ...map, ...(a.kind === "audio" ? ["-vn", ...audio] : a.kind === "image" ? ["-frames:v", "1", "-vf", scale] : a.kind === "video" ? [...video, "-an"] : [...video, ...audio]), "-movflags", "+faststart", to]);
  console.log("media", basename(to), `${(statSync(to).size / 1024).toFixed(0)} KB`);
}

// ---------- transcripts ----------
/** Accepts altcuts word files, whisper.cpp JSON (-ojf / -oj -ml 1) and OpenAI verbose_json. */
function readLines(file) {
  const j = JSON.parse(readFileSync(abs(here, file), "utf8")), words = j.lines ? null : wordsFrom(j);
  if (Array.isArray(j.lines)) return j.lines;
  if (!words?.length) throw new Error(`${file}: no words found, or an unknown transcript format`);
  return linesFromWords(words).map((l, i) => ({ line: `l${i + 1}`, ...l }));
}

// ---------- the .cut file ----------
const SQL = await initSqlJs();
const doc = CutDoc.create(SQL);
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const probe = (file) => JSON.parse(run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,width,height,duration,nb_frames,sample_rate,channels:format=duration", "-of", "json", file]).toString());
const transcripts = {};
doc.edit(`New film: ${M.title}`, () => {
  doc.insert("film", { id: M.id, root_node_id: "seq_film", width: M.width, height: M.height, fps_num: fps[0], fps_den: fps[1], meta: JSON.stringify({ title: M.title, argument: M.argument, [KEY.slots]: M.slots.map(({ switch: s, label, trunk }) => ({ switch: s, label, trunk })), [KEY.cuts]: M.cuts.map((c) => ({ ...c, origin: "original" })), [KEY.active]: M.cuts[0].id }) });
  for (const a of M.assets) {
    const uri = target(a), file = join(out, uri), p = probe(file), v = p.streams.find((s) => s.codec_type === "video"), s = p.streams.find((x) => x.codec_type === "audio");
    const dur = a.kind === "audio" ? fromSec(Number(s.duration)) : r(Number(v.nb_frames ?? 1) * fps[1], fps[0]);
    doc.insert("assets", { id: a.id, kind: a.kind, uri, sha256: sha(readFileSync(file)), width: v?.width, height: v?.height, fps_num: v ? fps[0] : null, fps_den: v ? fps[1] : null, sample_rate: s ? Number(s.sample_rate) : null, channels: s?.channels, color_space: v ? "rec709" : null, duration_num: dur[0], duration_den: dur[1], meta: JSON.stringify({ title: a.label, [KEY.label]: a.label }) });
    if (!a.words) continue;
    const lines = (transcripts[a.id] = readLines(a.words));
    let k = 0;
    for (const l of lines) {
      l.id = `line_${a.id}_${l.line}`;
      const span = (x) => { const i = fromSec(x.start), o = fromSec(x.end); return { in_num: i[0], in_den: i[1], out_num: o[0], out_den: o[1] }; };
      doc.insert("events", { id: l.id, asset_id: a.id, kind: "caption", label: l.text, ...span(l), meta: JSON.stringify({ [KEY.line]: l.line }) });
      l.words.forEach((w) => { w.id = `word_${a.id}_${String(++k).padStart(3, "0")}`; doc.insert("events", { id: w.id, asset_id: a.id, kind: "word", label: w.text, ...span(w), meta: JSON.stringify({ [KEY.line]: l.line }) }); });
    }
  }
  doc.insert("nodes", { id: "seq_film", kind: "sequence", meta: JSON.stringify({ title: M.title }) });
});

const lineOf = (asset, line) => transcripts[asset]?.find((l) => l.line === line) ?? (() => { throw new Error(`No line '${line}' in ${asset}`); })();
for (const [i, slot] of M.slots.entries()) {
  doc.edit(`Add switch ${slot.label}`, () => {
    doc.insert("nodes", { id: slot.switch, parent_id: "seq_film", ord: i, kind: "switch", active_option: M.cuts[0].switches[slot.switch], meta: JSON.stringify({ title: slot.label, [KEY.label]: slot.label }) });
    for (const o of slot.options) {
      let from, to;
      const lines = transcripts[o.sound];
      if (o.in != null) { from = toFrame(o.in, fps); to = toFrame(o.out, fps); }
      else if (lines) {
        const pick = o.lines ? o.lines.map((l) => lineOf(o.sound, l)) : lines, a = pick[0], z = pick.at(-1), next = lines[lines.indexOf(z) + 1], prev = lines[lines.indexOf(a) - 1];
        const tail = z.end + (o.tail ?? 7 / 24);
        from = toFrame(Math.max(0, a.start - 4 / 24, prev ? (prev.end + a.start) / 2 : 0), fps);
        to = toFrame(next ? Math.min(tail, (z.end + next.start) / 2 + 0.02) : tail, fps);
      } else throw new Error(`${o.label}: give the option "in" and "out", or a transcript`);
      doc.addOption(doc.graph(), slot.switch, { key: o.key, label: o.label, note: o.note, origin: "original", slices: [{ sound: o.sound, picture: o.picture, in: from, out: to }] });
    }
  });
}

// The same canonical hash cutfile computes, so its tools accept the cached render as current.
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v));
const lockHash = (c) => sha(canonical({ kind: "code", asset_id: c.asset, in: null, out: null, duration: [...c.duration], rate: [1, 1], op_name: null, params: c.params, children: [], asset_sha256: c.sha }));

const optionNode = (path) => path.split("/").join("__");
doc.edit("Pin B-roll to words", () => {
  for (const o of M.overlays ?? []) {
    let asset = o.asset;
    if (o.code) {
      const html = readFileSync(abs(here, o.code)), h = sha(html);
      doc.insert("blobs", { sha256: h, mime: "text/html", byte_length: html.length, data: new Uint8Array(html) });
      asset = o.id; doc.insert("assets", { id: asset, kind: "code", blob_sha256: h, sha256: h, engine: "html_canvas", width: M.width, height: M.height, meta: JSON.stringify({ title: o.label, [KEY.label]: o.label }) });
    }
    for (const path of o.options) {
      const [sw, key] = path.split("/"), opt = M.slots.find((s) => s.switch === sw).options.find((x) => x.key === key), word = lineOf(opt.sound, o.line).words[o.word ?? 0];
      const d = toFrame(o.duration, fps), id = `${o.id}__${sw}_${key}`, nid = `${id}__clip`;
      doc.insert("overlays", { id, layer: o.layer ?? 10, start_ref_node_id: optionNode(path), start_event_id: word.id, duration_num: d[0], duration_den: d[1], meta: JSON.stringify({ title: o.label, [KEY.label]: o.label, [KEY.hideWhenCut]: true }) });
      if (o.code) {
        const params = JSON.stringify(o.params ?? {});
        doc.insert("nodes", { id: nid, overlay_id: id, kind: "code", asset_id: asset, duration_num: d[0], duration_den: d[1], params, meta: JSON.stringify({ title: o.label }) });
        if (o.cache) doc.insert("locks", { node_id: nid, input_hash: lockHash({ asset, sha: sha(readFileSync(abs(here, o.code))), duration: d, params: o.params ?? {} }), cached_uri: o.cache, sha256: sha(readFileSync(join(out, o.cache))) });
      } else doc.insert("nodes", { id: nid, overlay_id: id, kind: "media", asset_id: asset, in_num: 0, in_den: 1, out_num: d[0], out_den: d[1], meta: JSON.stringify({ title: o.label }) });
    }
  }
}, { author: "altcuts" });

for (const c of M.comments ?? []) {
  const g = doc.graph(), cut = M.cuts.find((x) => x.id === c.cut), plan = resolve(g, cut.switches), line = plan.lines.find((l) => l.id === c.line && l.slot === c.slot), w = line.words[c.word];
  doc.addComment({ text: c.text, at: w.start, switches: cut.switches, x: c.x, y: c.y, event: w.event, line: line.id, quote: w.text.replace(/[.,]+$/, ""), cut: cut.id, author: c.author });
}

const g = doc.graph();
const bytes = doc.export();
writeFileSync(join(out, "film.cut"), bytes);
// The same bytes, a sixth of the size. This is what the page downloads.
writeFileSync(join(out, "film.cut.gz"), gzipSync(bytes, { level: 9 }));

// The page shows this still, and asks for this take, before any script has run.
const opening = resolve(g, M.cuts[0].switches).segments.find((s) => s.picture), first = g.assets.get(opening.picture.asset).uri;
run(FFMPEG, ["-v", "error", "-y", "-ss", String(opening.picture.in), "-i", join(out, first), "-frames:v", "1", "-q:v", "6", join(out, "poster.jpg")]);
writeFileSync(join(out, "first.json"), `${JSON.stringify({ take: first })}\n`);
// The only code the app will ever run out of a .cut, by the hash and size of its bytes. See lib/cut/cards.ts.
writeFileSync(join(out, "code.json"), `${JSON.stringify(Object.fromEntries(doc.rows("SELECT data FROM blobs ORDER BY sha256").map(({ data }) => [sha(data), data.length])))}\n`);

for (const cut of M.cuts) {
  const plan = resolve(g, cut.switches);
  if (plan.warnings.length) throw new Error(plan.warnings.join("\n"));
  const job = mp4Args(g, plan, ({ asset, uri }) => join(out, uri ?? g.assets.get(asset).uri), join(out, cut.render), 28);
  if (job.unsupported.length) throw new Error(job.unsupported.join("\n"));
  if (!args.includes("--no-renders")) run(FFMPEG, job.args);
  console.log(cut.name, `${plan.duration.toFixed(3)}s`, `${job.frames} frames`, plan.overlays.map((o) => `${o.id}@${o.start.toFixed(2)}`).join(" "));
}
console.log(doc.counts().map((c) => `${c.table} ${c.rows}`).join(" · "));
