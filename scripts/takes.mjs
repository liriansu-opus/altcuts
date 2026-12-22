#!/usr/bin/env node
// One command from a folder of phone or camera takes to a playable altcuts film.
//
//   npm run takes -- ~/Movies/my-shoot --title "My Film"
//
// Name the files by what they are. Everything else is found out:
//   hook-*   the same opening, said again          two or more
//   main-*   the main take                         at least one
//   end-*    different endings                     optional
//   broll-*  silent shots, hung on words for you   optional
//
// Words come from <take>.json next to the take, or from whisper-cli when
// WHISPER_MODEL is set, or from OpenAI when OPENAI_API_KEY is set.
// Options: --title, --out (public/samples/default), --size 1920x1080, --language, --plan (write the manifest only).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve as abs } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { linesFromWords, settle, wordsFrom } from "../lib/cut/transcript.ts";
import { findPhrases } from "../lib/cut/upload.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { title: { type: "string" }, out: { type: "string", default: "public/samples/default" }, size: { type: "string" }, language: { type: "string", default: "auto" }, plan: { type: "boolean" } } });
const stop = (m) => { console.error(m); process.exit(1); };
if (!positionals[0]) stop('Which folder? For example: npm run takes -- ~/Movies/my-shoot --title "My Film"');
const folder = abs(positionals[0]);
if (!existsSync(folder)) stop(`There is no folder at ${folder}`);
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg", FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
const mine = join(root, "samples", "mine"), wordsDir = join(mine, "words");
mkdirSync(wordsDir, { recursive: true });

// ---------- what is here ----------
const ROLES = { hook: "hook", open: "hook", opening: "hook", main: "main", body: "main", end: "end", ending: "end", broll: "broll", "b-roll": "broll" };
const titled = (s) => { const t = s.replace(/[-_]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const takes = { hook: [], main: [], end: [], broll: [] }, ids = new Set();
for (const file of readdirSync(folder).sort(new Intl.Collator("en", { numeric: true }).compare)) {
  if (!/\.(mp4|mov|m4v|webm|mkv)$/i.test(file)) continue;
  const name = basename(file, extname(file)), [, word, rest] = /^(b-roll|[a-z]+)[-_ ]*(.*)$/i.exec(name) ?? [], role = ROLES[word?.toLowerCase()];
  if (!role) { console.log(`skipped ${file}: the name should start with hook, main, end or broll`); continue; }
  const v = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:stream_side_data=rotation:format=duration", "-of", "json", join(folder, file)]).toString());
  const s = v.streams.find((x) => x.codec_type === "video"), turned = Math.abs(s.side_data_list?.find((x) => x.rotation)?.rotation ?? 0) % 180 === 90, [a, b] = s.r_frame_rate.split("/").map(Number);
  let id = `${role}_${rest.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || takes[role].length + 1}`;
  while (ids.has(id)) id += "_2";
  ids.add(id);
  takes[role].push({ id, file, path: join(folder, file), label: rest && !/^\d+$/.test(rest) ? titled(rest) : `${{ hook: "Hook", main: "Main", end: "Ending", broll: "B-roll" }[role]} ${rest || takes[role].length + 1}`, sound: v.streams.some((x) => x.codec_type === "audio"), duration: Number(v.format.duration), width: turned ? s.height : s.width, height: turned ? s.width : s.height, fps: a / b });
}
const spoken = [...takes.hook, ...takes.main, ...takes.end];
if (!takes.main.length) stop("Nothing starts with main-. The main take is the one thing every cut shares.");
if (takes.hook.length + takes.main.length + takes.end.length < 3 || Math.max(takes.hook.length, takes.main.length, takes.end.length) < 2) stop("Two takes of the same part are needed, for example hook-calm.mov and hook-loud.mov.");
for (const t of spoken) if (!t.sound) stop(`${t.file} has no sound. Name it broll-... if it is a silent shot.`);

// ---------- words ----------
/** The take's sound: a small WAV for the transcriber, and its loudness 50 times a second. */
function listen(t) {
  const wav = join(wordsDir, `${t.id}.wav`);
  execFileSync(FFMPEG, ["-v", "error", "-y", "-i", t.path, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-bitexact", wav]);
  const data = readFileSync(wav), n = (data.length - 44) >> 1, peaks = new Float32Array(Math.ceil(n / 320));
  for (let i = 0; i < n; i++) { const v = Math.abs(data.readInt16LE(44 + i * 2)) / 32768, k = Math.floor(i / 320); if (v > peaks[k]) peaks[k] = v; }
  return { wav, peaks };
}
async function transcript(t) {
  const beside = [join(folder, `${basename(t.file, extname(t.file))}.json`), join(folder, `${t.file}.json`)].find((p) => existsSync(p));
  const { wav, peaks } = listen(t);
  try {
    let answer;
    if (beside) answer = JSON.parse(readFileSync(beside, "utf8"));
    else if (process.env.WHISPER_MODEL) {
      const model = process.env.WHISPER_MODEL, base = join(wordsDir, `${t.id}.whisper`);
      const r = spawnSync(process.env.WHISPER_CLI ?? "whisper-cli", ["-m", model, "-f", wav, "-l", /\.en\b/.test(basename(model)) ? "en" : opt.language, "-ojf", "-of", base, "-np"], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
      if (r.error || r.status) stop(`whisper-cli could not read ${t.file}: ${r.error?.message ?? r.stderr.trim().split("\n").at(-1)}`);
      answer = JSON.parse(readFileSync(`${base}.json`, "utf8"));
      rmSync(`${base}.json`);
    } else if (process.env.OPENAI_API_KEY) {
      if (statSync(wav).size > 25e6) stop(`${t.file} is longer than the 13 minutes OpenAI takes at once. Trim it, or use whisper-cli.`);
      const form = new FormData();
      form.set("file", new Blob([readFileSync(wav)], { type: "audio/wav" }), "take.wav");
      form.set("model", process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1");
      form.set("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "word");
      if (opt.language !== "auto") form.set("language", opt.language);
      const res = await fetch(`${(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "")}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, body: form });
      if (!res.ok) stop(`OpenAI answered ${res.status} for ${t.file}.`);
      answer = await res.json();
    } else stop(`${t.file} has no transcript. Do one of these and run the command again:\n  set WHISPER_MODEL to a whisper.cpp model file (brew install whisper-cpp)\n  set OPENAI_API_KEY\n  put ${basename(t.file, extname(t.file))}.json with word times next to the take`);
    if (Array.isArray(answer.lines)) return answer.lines;
    return settle(linesFromWords(wordsFrom(answer) ?? []), findPhrases(peaks));
  } finally { rmSync(wav, { force: true }); }
}
/** The same sentence gets the same id in every take, which is what lets a switch land on the same word. */
const known = [], bag = (s) => { const letters = s.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}']+/gu) ?? []; return new Set(letters); };
const alike = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return (2 * n) / (a.size + b.size || 1); };
for (const t of spoken) {
  const lines = await transcript(t), used = new Set();
  if (!lines.length) stop(`No words were heard in ${t.file}.`);
  t.lines = lines.map((l) => {
    const words = bag(l.text), best = known.filter((k) => !used.has(k.id)).map((k) => ({ k, score: alike(words, k.words) })).sort((a, b) => b.score - a.score)[0];
    const hit = best?.score >= 0.6 ? best.k : { id: `l${known.length + 1}`, words };
    if (hit !== best?.k) known.push(hit);
    used.add(hit.id);
    return { line: hit.id, text: l.text, start: l.start, end: l.end, words: l.words };
  });
  writeFileSync(join(wordsDir, `${t.id}.json`), `${JSON.stringify({ lines: t.lines }, null, 1)}\n`);
  console.log(`words ${t.id}: ${t.lines.map((l) => `[${l.line}] ${l.text}`).join(" ")}`);
}

// ---------- the manifest ----------
const lead = takes.main[0], tall = lead.height > lead.width, [width, height] = opt.size ? opt.size.split("x").map(Number) : tall ? [720, 1280] : [1280, 720];
if (!(width > 0 && height > 0) || width % 2 || height % 2) stop("--size looks like 1280x720, in even numbers.");
const fps = [24, 25, 30].reduce((a, b) => (Math.abs(b - lead.fps) < Math.abs(a - lead.fps) ? b : a));
const key = (t) => t.id.replace(/^[a-z]+_/, ""), option = (t) => ({ key: key(t), label: t.label, sound: t.id, picture: t.id });
const slots = [["sw_hook", "Hook", takes.hook], ["sw_main", "Main", takes.main], ["sw_end", "Ending", takes.end]].filter(([, , list]) => list.length).map(([sw, label, list]) => ({ switch: sw, label, options: list.map(option) }));
// A long main take also gets a version that stops half way, so there is always a shorter film to compare with.
const main = slots.find((s) => s.switch === "sw_main");
if (takes.main.length === 1 && lead.lines.length >= 4) main.options.push({ key: "half", label: "First half", note: "Stops half way through the main take.", sound: lead.id, picture: lead.id, lines: lead.lines.slice(0, Math.ceil(lead.lines.length / 2)).map((l) => l.line) });
const cuts = [], seen = new Set();
for (let i = 0; cuts.length < 3 && i < 12; i++) {
  const switches = Object.fromEntries(slots.map((s, k) => [s.switch, s.options[(i < 6 ? i : i + k) % s.options.length].key])), mark = JSON.stringify(switches);
  if (seen.has(mark)) continue;
  seen.add(mark);
  const first = slots[0].options.find((o) => o.key === switches[slots[0].switch]), name = ["First Cut", "Second Cut", "Third Cut"][cuts.length];
  cuts.push({ id: `cut_${cuts.length + 1}`, name, bet: `Opens on ${first.label.toLowerCase()}.`, switches, render: `renders/cut_${cuts.length + 1}.mp4` });
}
// B-roll hangs on the longest sentences of the main take, one shot each.
const long = [...lead.lines].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, takes.broll.length);
const overlays = takes.broll.slice(0, long.length).map((b, i) => ({ id: `${b.id}_on`, label: b.label, asset: b.id, line: long[i].line, word: Math.min(1, long[i].words.length - 1), duration: Math.max(0.5, Math.min(2.5, Math.floor(b.duration * fps) / fps, long[i].end - long[i].words[Math.min(1, long[i].words.length - 1)].start)),
  options: main.options.filter((o) => o.sound === lead.id && (!o.lines || o.lines.includes(long[i].line))).map((o) => `sw_main/${o.key}`) }));
const manifest = { id: "my_film", title: opt.title ?? titled(basename(folder)), argument: lead.lines[0].text, width, height, fps, crf: 26, out: relative(root, abs(root, opt.out)),
  assets: [...spoken.map((t) => ({ id: t.id, label: t.label, kind: "av", file: relative(mine, t.path), words: `words/${t.id}.json` })), ...takes.broll.map((t) => ({ id: t.id, label: t.label, kind: "video", file: relative(mine, t.path) }))], slots, overlays, cuts };
const at = join(mine, "manifest.json");
writeFileSync(at, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`\nWrote ${relative(root, at)}: ${slots.map((s) => `${s.options.length} ${s.label.toLowerCase()}`).join(", ")}, ${slots.reduce((n, s) => n * s.options.length, 1)} possible films.`);
if (opt.plan) process.exit(0);

execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(root, "scripts", "build-sample.mjs"), at], { stdio: "inherit" });
// The last film's takes would only make the download bigger.
const out = abs(root, opt.out), wanted = new Set([...manifest.assets.map((a) => `media/${a.id}.mp4`), ...cuts.map((c) => c.render)]);
if (out.startsWith(join(root, "public") + "/")) for (const d of ["media", "renders"]) for (const f of readdirSync(join(out, d))) if (!wanted.has(`${d}/${f}`)) rmSync(join(out, d, f));
console.log("\nDone. Start the app with npm run dev, change labels and cuts in samples/mine/manifest.json, and rebuild with:\n  npm run sample -- samples/mine/manifest.json");
