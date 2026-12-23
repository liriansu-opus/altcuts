import type { Comment, Graph, NamedCut, Revision, Slot, Verdict } from "./types.ts";

/** Everything altcuts adds to a .cut file lives in `meta`, under this reverse-domain prefix. */
export const NS = "io.altcuts.";
export const KEY = {
  cuts: `${NS}cuts`,
  active: `${NS}active_cut`,
  slots: `${NS}slots`,
  line: `${NS}line`,
  label: `${NS}label`,
  note: `${NS}note`,
  verdict: `${NS}verdict`,
  origin: `${NS}origin`,
  pin: `${NS}pin`,
  hideWhenCut: `${NS}hide_when_cut`,
  sound: `${NS}sound`,
  detected: `${NS}detected`,
  take: `${NS}take`,
  recipe: `${NS}recipe`,
} as const;

const get = <T>(meta: Record<string, unknown>, key: string, fallback: T): T => (meta[key] as T | undefined) ?? fallback;

export const cutsOf = (g: Graph) => get<NamedCut[]>(g.film.meta, KEY.cuts, []);
export const slotsOf = (g: Graph): Slot[] => get<Slot[]>(g.film.meta, KEY.slots, []);
export const activeCutOf = (g: Graph) => get<string | null>(g.film.meta, KEY.active, null);
export const optionsOf = (g: Graph, sw: string) => g.children.get(sw) ?? [];
export const optionLabel = (g: Graph, sw: string, key: string) => {
  const node = optionsOf(g, sw).find((n) => n.optionKey === key);
  return node ? get<string>(node.meta, KEY.label, key) : key;
};
export const verdictOf = (meta: Record<string, unknown>): { tag: Verdict; reason?: string; at?: string } | null => {
  const own = get<{ tag: Verdict; reason?: string; at?: string } | null>(meta, KEY.verdict, null), other = meta.human_signal as { tag?: string; note?: string } | undefined;
  return own ?? (other?.tag === "FIRE" || other?.tag === "KILL" ? { tag: other.tag, reason: other.note || undefined } : null);
};
export const optionNode = (g: Graph, sw: string, key: string) => optionsOf(g, sw).find((n) => n.optionKey === key);

interface StoredComment { at?: [number, number]; switches?: Record<string, string>; resolved?: boolean }
interface StoredPin { x: number; y: number; event?: string; line?: string; quote?: string; cut?: string }

export function commentOf(rev: Revision): Comment | null {
  const c = rev.meta.comment as StoredComment | undefined;
  if (!c) return null;
  const pin = get<StoredPin>(rev.meta, KEY.pin, { x: 0.5, y: 0.5 });
  return {
    id: rev.id, text: rev.message, author: rev.author, createdAt: rev.createdAt,
    at: c.at ? c.at[0] / c.at[1] : null, switches: c.switches ?? {}, resolved: !!c.resolved,
    x: pin.x, y: pin.y, event: pin.event ?? null, line: pin.line ?? null, quote: pin.quote ?? null, cut: pin.cut ?? null,
  };
}
export const commentsOf = (g: Graph) => g.revisions.map(commentOf).filter((c): c is Comment => c !== null);
