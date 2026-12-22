import type { SpokenLine } from "./doc.ts";

export interface SpokenWord { text: string; start: number; end: number }

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;
/** What goes between two words. Chinese and Japanese are written without spaces. */
export const gap = (a: string, b: string | undefined) => (b && CJK.test(a.at(-1)!) && CJK.test(b[0]) ? "" : " ");

/** Words into lines: a new one after a full stop, or after a real pause. */
export function linesFromWords(words: SpokenWord[]): SpokenLine[] {
  const lines: SpokenLine[] = [];
  for (const w of words) {
    const l = lines.at(-1);
    if (!l || /[.?!\u3002\uff1f\uff01]$/.test(l.text) || w.start - l.end > 0.7) lines.push({ text: w.text, start: w.start, end: w.end, words: [w] });
    else { l.text += gap(l.text, w.text) + w.text; l.end = w.end; l.words.push(w); }
  }
  return lines;
}

/** Where to split sound for transcription: never longer than `max` seconds, and in the quietest spot near the limit. */
export function chunksOf(peaks: Float32Array, rate: number, duration: number, max = 110): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  while (duration - from > max) {
    let at = from + max, low = Infinity;
    for (let i = Math.floor((from + max * 0.7) * rate); i < (from + max) * rate; i++) {
      const v = (peaks[i - 2] ?? 0) + (peaks[i - 1] ?? 0) + (peaks[i] ?? 0) + (peaks[i + 1] ?? 0) + (peaks[i + 2] ?? 0);
      if (v < low) { low = v; at = i / rate; }
    }
    out.push([from, at]);
    from = at;
  }
  out.push([from, duration]);
  return out;
}

const edges = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
/** Timed words often come without punctuation while the full text has it. Put the two together. */
export function withPunctuation(words: SpokenWord[], text: string): SpokenWord[] {
  const low = text.toLowerCase(), letter = /[\p{L}\p{N}]/u;
  let at = 0;
  return words.map((w) => {
    const bare = w.text.toLowerCase().replace(edges, "");
    let from = at;
    while (from < text.length && !letter.test(text[from])) from++;
    if (!bare || !low.startsWith(bare, from)) from = bare ? low.indexOf(bare, from) : -1;
    if (from < 0 || from - at > 40) return w; // the text says something else here
    let to = from + bare.length;
    while (to < text.length && !/\s/.test(text[to]) && !letter.test(text[to])) to++;
    at = to;
    return { ...w, text: text.slice(from, to) };
  });
}

type Loose = { word?: string; text?: string; start: number; end: number };
type Whispered = { text: string; offsets: { from: number; to: number }; tokens?: Whispered[] };
/** Timed words from whisper.cpp JSON (-ojf, or -oj -ml 1) or an OpenAI verbose_json answer. */
export function wordsFrom(j: { words?: Loose[]; text?: string; transcription?: Whispered[] }): SpokenWord[] | null {
  if (j.words) {
    const words = j.words.map((w) => ({ text: String(w.word ?? w.text ?? "").trim(), start: Number(w.start), end: Number(w.end) })).filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
    return j.text ? withPunctuation(words, j.text) : words;
  }
  if (!j.transcription) return null;
  const out: SpokenWord[] = [];
  for (const t of j.transcription.flatMap((s) => (s.tokens?.length ? s.tokens.filter((x) => !/^\[_/.test(x.text)) : [s]))) {
    const text = t.text.trim(), last = out.at(-1), start = t.offsets.from / 1000, end = t.offsets.to / 1000;
    if (!text) continue;
    // A token joins the word before it unless a space, or a Chinese or Japanese character, begins a new one.
    const mark = !/[\p{L}\p{N}]/u.test(text), fresh = !last || (/^\s/.test(t.text) && !mark) || (!mark && (CJK.test(text[0]) || CJK.test(last.text.at(-1)!)));
    if (fresh) out.push({ text, start, end }); else { last.text += text; last.end = Math.max(last.end, end); }
  }
  return out;
}

/** Some takes come back as one long run without a full stop. The pauses that were heard say where the sentences are. */
const atPauses = (l: SpokenLine, heard: { start: number; end: number }[]): SpokenLine[] => {
  if (/[.?!\u3002\uff1f\uff01]$/.test(l.text) || l.words.length < 4) return [l];
  const cuts = new Set<number>();
  heard.slice(1).forEach((p, i) => {
    const quiet = (heard[i].end + p.start) / 2, far = (k: number) => Math.abs((l.words[k - 1].end + l.words[k].start) / 2 - quiet);
    let at = 2;
    for (let k = 2; k <= l.words.length - 2; k++) if (far(k) < far(at)) at = k;
    if (far(at) < 0.4) cuts.add(at);
  });
  const edges = [0, ...[...cuts].sort((a, b) => a - b), l.words.length];
  return edges.slice(1).map((to, i) => { const words = l.words.slice(edges[i], to); return { text: words.reduce((t, w) => (t ? t + gap(t, w.text) + w.text : w.text), ""), start: words[0].start, end: words.at(-1)!.end, words }; }).filter((x) => x.words.length);
};

/**
 * Services guess word times and often let a sentence begin inside the pause before it. The pauses were
 * already heard in the sound itself, so a sentence that starts or ends in one is moved to where speech is.
 */
export function settle(lines: SpokenLine[], heard: { start: number; end: number }[], slack = 0.25): SpokenLine[] {
  return lines.flatMap((l) => atPauses(l, heard)).map((l) => {
    const next = heard.find((p) => p.end - slack > l.start), last = heard.findLast((p) => p.start + slack < l.end);
    const start = next && next.start > l.start && next.start < l.end - 0.1 ? next.start : l.start, end = last && last.end < l.end && last.end > start + 0.1 ? last.end : l.end;
    if (start === l.start && end === l.end) return l;
    const k = (end - start) / Math.max(0.01, l.end - l.start), to = (t: number) => start + (t - l.start) * k;
    return { ...l, start, end, words: l.words.map((w) => ({ ...w, start: to(w.start), end: to(w.end) })) };
  });
}
