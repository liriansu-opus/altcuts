/** Everything here is drawn as dots on one grid: the name, the number keys, the sound. */
const GLYPHS: Record<string, string[]> = {
  a: ["....", "....", ".XX.", "...X", ".XXX", "X..X", ".XXX"],
  l: ["X", "X", "X", "X", "X", "X", "X"],
  t: ["...", ".X.", "XXX", ".X.", ".X.", ".X.", ".XX"],
  c: ["....", "....", ".XXX", "X...", "X...", "X...", ".XXX"],
  u: ["....", "....", "X..X", "X..X", "X..X", "X..X", ".XXX"],
  s: ["....", "....", ".XXX", "X...", ".XX.", "...X", "XXX."],
  1: [".X.", "XX.", ".X.", ".X.", "XXX"],
  2: ["XX.", "..X", ".X.", "X..", "XXX"],
  3: ["XX.", "..X", ".X.", "..X", "XX."],
  4: ["X.X", "X.X", "XXX", "..X", "..X"],
  5: ["XXX", "X..", "XX.", "..X", "XX."],
  6: [".XX", "X..", "XXX", "X.X", "XXX"],
  7: ["XXX", "..X", ".X.", ".X.", ".X."],
  8: ["XXX", "X.X", "XXX", "X.X", "XXX"],
  9: ["XXX", "X.X", "XXX", "..X", "XX."],
};
/** A dot is a line with no length and a round cap, so any number of them is one path. */
export const dot = (x: number, y: number) => `M${x.toFixed(1)} ${y.toFixed(1)}h0`;
export function glyphs(text: string, x: number, y: number, pitch: number) {
  let d = "", at = 0;
  for (const ch of text) {
    const rows = GLYPHS[ch];
    if (!rows) continue;
    rows.forEach((row, j) => [...row].forEach((c, i) => { if (c === "X") d += dot(x + (at + i + 0.5) * pitch, y + (j + 0.5) * pitch); }));
    at += rows[0].length + 1;
  }
  return { d, width: Math.max(0, at - 1) * pitch };
}

const NAME = glyphs("altcuts", 0, 0, 3);
export const Wordmark = () => <span className="wordmark"><svg width={NAME.width} height={21} viewBox={`0 0 ${NAME.width} 21`} role="img" aria-label="altcuts"><path className="dots" d={NAME.d} strokeWidth="2.5" /></svg></span>;

/** The key that plays a cut. There are nine keys, so there are nine digits. */
export function Digit({ n, pitch = 3 }: { n: number; pitch?: number }) {
  if (n < 1 || n > 9) return null;
  return <svg className="digit" width={pitch * 3} height={pitch * 5} viewBox={`0 0 ${pitch * 3} ${pitch * 5}`} role="img" aria-label={String(n)}><path className="dots" d={glyphs(String(n), 0, 0, pitch).d} strokeWidth={pitch * 0.84} /></svg>;
}
