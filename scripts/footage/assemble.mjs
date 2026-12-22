// Lays spoken lines onto a frame grid, gives each take its own room tone, and
// writes the exact word timings the renderer and the .cut builder both use.
//   node scripts/footage/assemble.mjs <workDir>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const work = process.argv[2];
const script = JSON.parse(readFileSync(join(here, "script.json"), "utf8"));
const spoken = JSON.parse(readFileSync(join(work, "voice/spoken.json"), "utf8"));
const SR = 48000;
const FPS = script.fps;
const frame = SR / FPS;
mkdirSync(join(work, "audio"), { recursive: true });

const ff = (args, input) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { input, maxBuffer: 1 << 28 });
const readPcm = (file) => {
  const b = ff(["-i", file, "-f", "f32le", "-ac", "1", "-ar", String(SR), "-"]);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};

const TONES = {
  room: "highpass=f=70,equalizer=f=190:t=q:w=1:g=2.5,equalizer=f=3200:t=q:w=1.2:g=2,aecho=0.9:0.5:19|31|47:0.16|0.11|0.07,acompressor=threshold=-20dB:ratio=2.4:attack=6:release=120",
  close: "highpass=f=60,equalizer=f=150:t=q:w=0.9:g=5,equalizer=f=4200:t=q:w=1:g=3,acompressor=threshold=-24dB:ratio=4:attack=3:release=90",
  hall: "highpass=f=90,equalizer=f=2600:t=q:w=1:g=2,aecho=0.85:0.6:37|61|89|131:0.22|0.17|0.12|0.08,acompressor=threshold=-20dB:ratio=2:attack=8:release=160",
};

const speechEnd = (pcm) => {
  for (let i = pcm.length - 1; i > 0; i--) if (Math.abs(pcm[i]) > 0.012) return i;
  return pcm.length;
};

const timing = {};
for (const take of script.takes) {
  const lines = [];
  const parts = [];
  let cursor = Math.round(take.lead * FPS);
  take.lines.forEach((l, i) => {
    const s = spoken.find((x) => x.take === take.id && x.index === i);
    const expected = l.text.split(/\s+/);
    if (s.words.length !== expected.length) throw new Error(`${take.id}/${l.line}: ${s.words.length} markers for ${expected.length} words`);
    const pcm = readPcm(join(work, "voice", s.file));
    const end = speechEnd(pcm);
    const at = cursor * frame;
    parts.push({ at, pcm });
    lines.push({
      line: l.line,
      text: l.text,
      start: cursor / FPS,
      end: (at + end) / SR,
      words: expected.map((w, k) => ({
        text: w,
        start: (at + Math.round(s.words[k].start * SR)) / SR,
        end: (at + (k + 1 < expected.length ? Math.round(s.words[k + 1].start * SR) : end)) / SR,
      })),
    });
    const gap = i + 1 < take.lines.length ? (l.gap ?? take.gap) : take.tail;
    cursor = Math.ceil((at + end) / frame + gap * FPS);
  });
  const frames = cursor;
  const mix = new Float32Array(frames * frame);
  for (const { at, pcm } of parts) for (let i = 0; i < pcm.length && at + i < mix.length; i++) mix[at + i] += pcm[i];
  const raw = Buffer.from(mix.buffer);
  const input = ["-f", "f32le", "-ar", String(SR), "-ac", "1", "-i", "-"];
  const probe = execFileSync("bash", ["-c", `ffmpeg -hide_banner -f f32le -ar ${SR} -ac 1 -i - -af "${TONES[take.tone]},ebur128" -f null - 2>&1 | grep "I:" | tail -1`], { input: raw }).toString();
  const lufs = parseFloat(probe.split("I:")[1]);
  const wav = join(work, "audio", `${take.id}.wav`);
  ff([...input, "-af", `${TONES[take.tone]},volume=${(-16 - lufs).toFixed(2)}dB,alimiter=limit=0.84:level=false,apad=whole_len=${frames * frame},atrim=end_sample=${frames * frame}`, "-ac", "2", "-c:a", "pcm_s16le", wav], raw);

  // Mouth envelope: loudness and brightness, 4 samples per frame.
  const step = frame / 4;
  const env = [];
  for (let i = 0; i < frames * 4; i++) {
    let e = 0, z = 0;
    for (let k = i * step; k < (i + 1) * step; k++) {
      e += mix[k] * mix[k];
      if (k && mix[k] * mix[k - 1] < 0) z++;
    }
    env.push([+Math.sqrt(e / step).toFixed(4), +(z / step).toFixed(3)]);
  }
  timing[take.id] = { frames, duration: frames / FPS, lines, env };
  console.log(take.id, frames, (frames / FPS).toFixed(2), "LUFS", lufs, lines.map((l) => `${l.start.toFixed(2)}-${l.end.toFixed(2)}`).join(" "));
}
writeFileSync(join(work, "timing.json"), JSON.stringify(timing));
