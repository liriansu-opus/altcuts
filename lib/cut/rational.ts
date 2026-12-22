/** Exact rational time. `n / d` with `d > 0`, always reduced, as the .cut format stores it. */
export type R = readonly [n: number, d: number];

const gcd = (a: number, b: number): number => {
  a = Math.abs(a);
  while (b) [a, b] = [b, a % b];
  return a || 1;
};

export const r = (n: number, d = 1): R => {
  if (!d) throw new RangeError("Zero denominator");
  if (d < 0) [n, d] = [-n, -d];
  const g = gcd(n, d);
  return [n / g, d / g];
};
export const ZERO: R = [0, 1];
export const add = (a: R, b: R) => r(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
export const sub = (a: R, b: R) => r(a[0] * b[1] - b[0] * a[1], a[1] * b[1]);
export const mul = (a: R, b: R) => r(a[0] * b[0], a[1] * b[1]);
export const div = (a: R, b: R) => r(a[0] * b[1], a[1] * b[0]);
export const cmp = (a: R, b: R) => a[0] * b[1] - b[0] * a[1];
export const max = (a: R, b: R) => (cmp(a, b) >= 0 ? a : b);
export const sec = (a: R) => a[0] / a[1];
/** Quantize seconds to a timescale (48 kHz ticks by default). */
export const fromSec = (s: number, scale = 48000) => r(Math.round(s * scale), scale);
/** Snap seconds to the nearest frame. */
export const toFrame = (s: number, fps: R) => r(Math.round((s * fps[0]) / fps[1]) * fps[1], fps[0]);
