/**
 * Whose press was it? A burst is judged by the presses that began at `at` or later. The ones before that only got the
 * room ready: the slowest of them is reported by its own name and never counted against the burst.
 * @template {{ startTime: number, duration: number }} P
 * @param {P[]} presses
 * @param {number} at when the burst began, on the same clock as `startTime`
 */
export function split(presses, at) {
  const slowest = (list) => { const [top] = [...list].sort((a, b) => b.duration - a.duration); if (!top) return null; const { startTime, ...rest } = top; return { ...rest, atMs: Math.round(startTime - at) }; };
  const own = slowest(presses.filter((p) => p.startTime >= at));
  return { worstEvent: own?.duration ?? 0, slowest: own, prepSlowest: slowest(presses.filter((p) => p.startTime < at)) };
}
