/**
 * Local Composer: proposes alternate cuts without a model. It only recombines
 * lines and set-ups that exist in the film, using a few classic editing moves,
 * and it says so in the interface. The live model returns the same shape.
 */
import { quote } from "./align.ts";
import { inventory, previewProposal, validateProposal, type LineRef, type Proposal, type SourceLine } from "./assemble.ts";
import { KEY, cutsOf, optionsOf, slotsOf, verdictOf } from "./meta.ts";
import { resolve } from "./resolve.ts";
import type { Comment, Graph, Slot } from "./types.ts";

interface Move { tags: string[]; slot: string | null; make: () => { title: string; bet: string; changes: unknown[] } | null }

const TAGS: [RegExp, string][] = [
  [/tight|short|faster|fast|pace|pause|long|trim|breath|quick/i, "pace"],
  [/open|start|hook|intro|begin|run-up|first/i, "open"],
  [/end|ending|close|last|outro|finish/i, "end"],
  [/visual|show|b-?roll|picture|camera|angle|shot|look/i, "look"],
];

export function composeLocally(g: Graph, baseId: string, intent: string, comment: Comment | null): Proposal[] {
  const slots = slotsOf(g), base = cutsOf(g).find((c) => c.id === baseId) ?? cutsOf(g)[0];
  if (!base || !slots.length) return [];
  const inv = inventory(g), plan = resolve(g, base.switches);
  const at = (s?: Slot) => inv.filter((l) => l.slot === s?.switch);
  const opening = slots[0], ending = slots.at(-1)!, trunks = slots.filter((s) => s.trunk), middle = slots.find((s) => !s.trunk && s !== opening && s !== ending);
  const spoken = (s: Slot) => plan.lines.filter((l) => l.slot === s.switch).flatMap((l) => inv.find((x) => x.line === l.id && x.sound === l.asset) ?? []);
  const ref = (l: SourceLine, picture?: string): LineRef => ({ sound: l.sound, line: l.line, picture });
  const livePicture = (l: SourceLine) => { const s = plan.segments.find((x) => x.sound?.asset === l.sound); return s?.picture && l.setups.some((u) => u.picture === s.picture!.asset) ? s.picture.asset : l.setups[0].picture; };
  const shortest = (s: Slot) => optionsOf(g, s.switch).filter((n) => verdictOf(n.meta)?.tag !== "KILL")
    .map((n) => { const w = resolve(g, { ...base.switches, [s.switch]: n.optionKey! }).switches.find((x) => x.id === s.switch); return { key: n.optionKey!, d: w ? w.end - w.start : 1e9 }; }).sort((a, b) => a.d - b.d)[0]?.key;
  const use = (s: Slot | undefined, key: string | undefined) => (s && key && base.switches[s.switch] !== key ? [{ switch: s.switch, use: key }] : []);
  const pinned = comment?.line ? inv.find((l) => l.line === comment.line && plan.lines.some((p) => p.id === l.line && p.asset === l.sound)) ?? inv.find((l) => l.line === comment.line) : undefined;
  const pinnedSlot = pinned && slots.find((s) => s.switch === pinned.slot);
  const last = <T,>(a: T[]) => a[a.length - 1] as T | undefined;

  // After a line has opened the film, prefer a middle that does not say it again.
  const freshMiddle = (line: string) => {
    const keys = optionsOf(g, middle!.switch).map((n) => n.optionKey!);
    return keys.find((k) => !resolve(g, { ...base.switches, [middle!.switch]: k }).lines.some((l) => l.slot === middle!.switch && l.id === line)) ?? keys.find((k) => k !== base.switches[middle!.switch]);
  };

  const moves: Move[] = [];

  if (pinned && pinned.slot !== ending.switch) moves.push({ tags: ["open"], slot: opening.switch, make: () => ({
    title: "Straight to the line", bet: `\u201c${quote(pinned.text, 52)}\u201d is strong enough to open cold.`,
    changes: [{ switch: opening.switch, build: { label: "Pinned line first", note: "Opens on the line the comment points at.", lines: [ref(pinned, livePicture(pinned))] } }, ...(pinned.slot !== opening.switch ? [] : use(ending, shortest(ending)))],
  }) });
  if (pinned && pinnedSlot) moves.push({ tags: ["pace"], slot: pinnedSlot.switch, make: () => {
    const lines = spoken(pinnedSlot), tight = lines.filter((l) => l.line === pinned.line || l === last(lines));
    // Changing camera at the join hides the missing pause.
    const alt = (l: SourceLine, i: number) => (l.setups.length > 1 ? l.setups[(l.setups.findIndex((s) => s.picture === livePicture(l)) + i) % l.setups.length].picture : undefined);
    if (tight.length === lines.length && lines.every((l) => l.setups.length < 2)) return null;
    if (!tight.some((l) => l.setups.length > 1)) return { title: "Only what counts", bet: "The line lands harder without what stood between it and the next beat.", changes: [{ switch: pinnedSlot.switch, build: { label: "Trimmed", note: "Keeps the pinned line and the way out, drops the rest.", lines: tight.map((l) => ref(l)) } }] };
    return { title: "Close the gap", bet: "Cutting to another camera on the join makes the pause disappear.", changes: [{ switch: pinnedSlot.switch, build: { label: "Tight join", note: "A new angle on every line, so the silence between them can go.", lines: tight.map((l, i) => ref(l, alt(l, i))) } }] };
  } });

  moves.push({ tags: ["open", "look"], slot: opening.switch, make: () => {
    const end = at(ending).slice().sort((a, b) => a.duration - b.duration)[0], claim = at(opening)[0]?.line, hook = at(opening).filter((l) => l.line === claim).sort((a, b) => a.duration - b.duration)[0];
    return end && hook ? { title: "Answer first", bet: "Giving away the last line makes people stay to see why it is true.", changes: [{ switch: opening.switch, build: { label: "Answer, then claim", note: `Flashes \u201c${quote(end.text, 30)}\u201d before the hook.`, lines: [ref(end), ref(hook)] } }] } : null;
  } });
  if (middle) moves.push({ tags: ["open", "look"], slot: opening.switch, make: () => {
    const proof = at(middle)[0];
    return proof ? { title: "Proof before promise", bet: "Nobody needs convincing after they have seen it work.", changes: [{ switch: opening.switch, build: { label: "Demo first", note: `Starts inside \u201c${quote(proof.text, 34)}\u201d.`, lines: [ref(proof, last(proof.setups)?.picture)] } }, ...use(middle, freshMiddle(proof.line))] } : null;
  } });
  if (trunks.length) moves.push({ tags: ["pace"], slot: trunks[0].switch, make: () => {
    const lines = trunks.map((t) => ({ t, l: spoken(t) })).filter((x) => x.l.length > 1);
    return lines.length ? { title: "Half the words", bet: "The argument survives with one line per beat. The rest was us being careful.", changes: [...lines.map(({ t, l }) => ({ switch: t.switch, build: { label: "One line", note: `Keeps \u201c${quote(last(l)!.text, 40)}\u201d.`, lines: [ref(last(l)!, livePicture(last(l)!))] } })), ...use(ending, shortest(ending))] } : null;
  } });
  if (trunks.some((t) => spoken(t).some((l) => l.setups.length > 1))) moves.push({ tags: ["look", "pace"], slot: trunks[0].switch, make: () => {
    let k = 0;
    return { title: "Never the same angle", bet: "A new camera on every line keeps eyes busy while the words stay put.", changes: trunks.map((t) => ({ switch: t.switch, build: { label: "Multicam", note: "Changes camera on every sentence.", lines: spoken(t).map((l) => ref(l, l.setups[(++k) % l.setups.length].picture)) } })) };
  } });
  moves.push({ tags: ["end"], slot: ending.switch, make: () => {
    const hook = spoken(opening)[0] ?? at(opening)[0], end = at(ending).slice().sort((a, b) => a.duration - b.duration)[0];
    return hook && end ? { title: "Full circle", bet: "Hearing the first line again, after the proof, changes what it means.", changes: [{ switch: ending.switch, build: { label: "Callback", note: "Repeats the opening line before the last one.", lines: [ref(hook, livePicture(hook)), ref(end)] } }] } : null;
  } });
  moves.push({ tags: ["pace", "end"], slot: ending.switch, make: () => {
    const changes = slots.flatMap((s) => (s.trunk ? [] : use(s, shortest(s))));
    return changes.length ? { title: "All the short ones", bet: "Every slot takes its fastest option. If this holds up, the rest was padding.", changes } : null;
  } });

  const text = `${intent} ${comment?.text ?? ""}`, tags = TAGS.filter(([re]) => re.test(text)).map(([, t]) => t);
  const existing = new Set(cutsOf(g).map((c) => c.name.toLowerCase())), out: Proposal[] = [];
  const scored = moves.flatMap((m, i) => {
    const p = validateProposal(g, m.make(), "local-composer", base.id);
    if (!p || existing.has(p.title.toLowerCase())) return [];
    const { duration } = previewProposal(g, p);
    if (duration < 0.5) return [];
    let s = m.tags.filter((t) => tags.includes(t)).length * 3 - i * 0.1;
    if (comment && pinned) s += (m.slot === pinned.slot ? 2 : 0) + (i < 2 ? 1.5 : 0);
    if (tags.includes("pace")) s -= duration >= plan.duration ? 4 : 0;
    return [{ p, s }];
  }).sort((a, b) => b.s - a.s);
  for (const { p } of scored) if (out.length < 3 && !out.some((o) => o.title === p.title)) out.push(p);
  return out;
}

/** What a model needs to know about the film, in as few tokens as possible. */
export function filmBrief(g: Graph, baseId: string, comment: Comment | null) {
  const base = cutsOf(g).find((c) => c.id === baseId) ?? cutsOf(g)[0], plan = resolve(g, base.switches);
  return {
    title: g.film.meta.title, argument: g.film.meta.argument,
    slots: slotsOf(g).map((s) => ({ switch: s.switch, label: s.label, live: base.switches[s.switch], options: optionsOf(g, s.switch).map((n) => ({ key: n.optionKey, label: n.meta[KEY.label], note: n.meta[KEY.note], verdict: verdictOf(n.meta) ?? undefined })) })),
    lines: inventory(g).map((l) => ({ sound: l.sound, line: l.line, slot: l.slot, text: l.text, seconds: +l.duration.toFixed(2), pictures: l.setups.map((u) => ({ picture: u.picture, label: u.label })) })),
    cuts: cutsOf(g).map((c) => ({ name: c.name, bet: c.bet, seconds: +resolve(g, c.switches).duration.toFixed(1), switches: c.switches })),
    base: { name: base.name, seconds: +plan.duration.toFixed(1), transcript: plan.lines.map((l) => l.text).join(" ") },
    comment: comment ? { text: comment.text, line: comment.line, word: comment.quote, cut: comment.cut, position: { x: comment.x, y: comment.y } } : undefined,
  };
}
