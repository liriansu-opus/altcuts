/** What each tool does, as plain functions over a store. The protocol lives in server.ts. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import { applyProposal, diagnoseProposal, inventory } from "../cut/assemble.ts";
import { filmBrief } from "../cut/composer.ts";
import { CutDoc } from "../cut/doc.ts";
import { cutsOf, optionLabel, slotsOf } from "../cut/meta.ts";
import { gzip } from "../cut/pack.ts";
import { resolve } from "../cut/resolve.ts";
import { packCut, unpackCut } from "../cut/share.ts";
import type { Graph, NamedCut, Plan } from "../cut/types.ts";
import { MAX_BYTES, MAX_PACKED, inspectFilm, openFilm, outOfBounds, overrun } from "./gate.ts";
import { TTL, isShare, newFilmId, owns, pack, readFilmId, serial, type Driver, type Kept } from "./store.ts";

/** Something the agent can act on. Its fields go into the answer as they are. */
export class Problem extends Error {
  readonly detail: Record<string, unknown>;
  constructor(error: string, message: string, detail: Record<string, unknown> = {}) { super(message); this.detail = { error, message, ...detail }; }
}
export interface Desk { store: Driver; site: string }
export interface Ask { title: string; bet: string; base?: string; changes: unknown[] }

let sql: Promise<SqlJsStatic> | null = null, sample: Promise<Uint8Array> | null = null;
const SQL = () => (sql ??= initSqlJs());
/** The bundled film, packed. It is read once per process. */
const samplePacked = () => (sample ??= readFile(join(process.cwd(), "public", "samples", "default", "film.cut.gz")).then((b) => new Uint8Array(b)));
/** Open a film for one job and close it again, whatever happens. Every film on this side goes through here. */
async function using<T>(packed: Uint8Array, job: (doc: CutDoc) => T | Promise<T>): Promise<T> {
  const doc = await openFilm(await SQL(), packed);
  try { return await job(doc); } finally { doc.close(); }
}

const round = (n: number) => +n.toFixed(2);
const said = (p: Plan) => p.lines.map((l) => l.text).join(" ");
const UNITS: [number, string][] = [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
const span = (seconds: number) => { const [size, unit] = UNITS.find(([s]) => seconds % s === 0)!, n = seconds / size; return `${n} ${unit}${n === 1 ? "" : "s"}`; };
const KEPT: Record<Exclude<Driver["name"], "redis">, string> = {
  fs: "Up to seven days after the last change, in the temporary directory of this one machine. It goes earlier when that directory is emptied or when many newer films arrive. permalinkUrl works regardless.",
  warm: "This server has no shared storage, so the film lasts only while this instance runs, and editorUrl may lose it at any time. permalinkUrl works regardless.",
};
const kept = ({ name, ttl = TTL }: Driver) => (name === "redis" ? `${span(ttl)} after the last change, on every instance of this server.` : KEPT[name]);
const watch = (d: Desk, share: string, link?: string | null) => `${d.site}/?film=${share}${link ? `#p=${link}` : ""}`;

function parse(filmId: string) {
  const id = readFilmId(filmId);
  if (id) return id;
  throw isShare(filmId) ? new Problem("read_only", "This is the read-only id from an Editor link. Use the filmId that create_film returned.") : new Problem("bad_film_id", "This is not a film id. Use the filmId that create_film returned, character for character.");
}
async function load(d: Desk, filmId: string): Promise<{ share: string; now: Kept }> {
  const { share, owner } = parse(filmId), found = await d.store.read(share);
  if (!found?.data || !owns(found, owner)) throw new Problem("unknown_film", "There is no such film here. It may have expired. Call create_film, then send the same proposal again.");
  return { share, now: found as Kept };
}

/** Pack a film for the store, after checking that it is small enough and still adds up. */
async function seal(doc: CutDoc): Promise<Uint8Array> {
  const full = () => new Problem("film_full", "This film holds as many cuts as it can. Call create_film to start a new one. The cuts made so far stay where they are.");
  const bytes = doc.export();
  if (bytes.length > MAX_BYTES) throw full();
  const packed = await gzip(bytes);
  if (packed.length > MAX_PACKED) throw full();
  const wrong = await using(bytes, inspectFilm);
  if (wrong.length) throw new Problem("unsound_film", "This change would damage the film, so it was not written.", { problems: wrong });
  return packed;
}

export async function createFilm(d: Desk) {
  return using(await samplePacked(), async (doc) => {
    const g = doc.graph(), { share, film } = newFilmId(), first = pack(1, parse(film).owner, await seal(doc));
    if (!(await d.store.swap(share, 0, first))) throw new Error("The new id is taken.");
    return {
      filmId: film, shareId: share, version: first.version, editorUrl: watch(d, share), kept: kept(d.store),
      summary: { title: g.film.meta.title, slots: slotsOf(g).map((s) => ({ switch: s.switch, label: s.label })), filmedLines: inventory(g).length, cuts: cutsOf(g).map((c) => ({ cutId: c.id, name: c.name, seconds: round(resolve(g, c.switches).duration) })) },
    };
  });
}

export async function getFilm(d: Desk, filmId: string) {
  const { share, now } = await load(d, filmId), g = await using(now.data, (doc) => doc.graph()), all = cutsOf(g), { comment: _, cuts, ...brief } = filmBrief(g, all[0].id, null);
  return { version: now.version, editorUrl: watch(d, share), ...brief, base: { cutId: all[0].id, ...brief.base }, cuts: cuts.map((c, i) => ({ cutId: all[i].id, ...c })) };
}

const NO_LINK = "No permalink could be made for this cut. The cut itself is fine. Give the person editorUrl instead.";
/**
 * The link that needs no server. It is played back against a fresh copy of the bundled film before it is handed out,
 * and unpackCut compares every take, time and line. A link that cannot be made is a warning, never a failure: by now
 * the cut has been written, or checked, and that answer must reach the agent.
 */
async function permalink(d: Desk, g: Graph, cut: NamedCut): Promise<{ link: string | null; url: string | null; warnings: string[] }> {
  try {
    const link = await using(await samplePacked(), (doc) => packCut(doc.graph(), g, cut));
    if (link) {
      await using(await samplePacked(), (doc) => unpackCut(doc, link));
      return { link, url: `${d.site}/?sample=1#p=${link}`, warnings: [] };
    }
  } catch (e) { console.error("altcuts permalink:", e instanceof Error ? e.message : "unknown error"); }
  return { link: null, url: null, warnings: [NO_LINK] };
}

const TRIES = 16;
export async function proposeCut(d: Desk, filmId: string, ask: Ask, expectedVersion?: number) {
  const { share } = parse(filmId);
  const conflict = async () => { const { version } = (await load(d, filmId)).now; return new Problem("version_conflict", `The film is at version ${version} now. Call get_film to see what is new, then propose again.`, { expectedVersion, version }); };
  return serial(share, async () => {
    for (let i = 0; i < TRIES; i++) {
      if (i) await new Promise((ok) => setTimeout(ok, Math.random() * 25 * 2 ** Math.min(i, 5)));
      const { now } = await load(d, filmId);
      if (expectedVersion !== undefined && now.version !== expectedVersion) throw await conflict();
      // Everything that can go wrong with the cut goes wrong before it is written.
      const { cut, g, next } = await using(now.data, async (doc) => ({ ...add(doc, ask), next: pack(now.version + 1, now.owner, await seal(doc)) }));
      const plan = resolve(g, cut.switches), warnings = hints(g, cut, plan);
      if (!(await d.store.swap(share, now.version, next))) { if (expectedVersion !== undefined) throw await conflict(); continue; }
      const perm = await permalink(d, g, cut);
      return { version: next.version, cutId: cut.id, name: cut.name, durationSec: round(plan.duration), transcript: said(plan), warnings: [...warnings, ...perm.warnings], editorUrl: watch(d, share, perm.link), permalinkUrl: perm.url };
    }
    throw new Problem("busy", "Many cuts are being added at once, and this one was not written. Call propose_cut again.");
  });
}

/** Check the proposal in full, then write it. Anything wrong is reported and nothing is written. */
function add(doc: CutDoc, ask: Ask) {
  const g = doc.graph(), base = ask.base ?? cutsOf(g)[0].id, { proposal, problems } = diagnoseProposal(g, ask, "ai", base);
  if (proposal && !problems.length && proposal.changes.every((c) => "use" in c)) {
    const want = { ...cutsOf(g).find((c) => c.id === base)!.switches, ...Object.fromEntries(proposal.changes.map((c) => [c.switch, (c as { use: string }).use])) };
    const twin = cutsOf(g).find((c) => Object.entries(want).every(([sw, key]) => c.switches[sw] === key));
    if (twin) problems.push(`changes: this is the same film as "${twin.name}" (${twin.id}). Change something else, or build a new option.`);
  }
  if (!proposal || problems.length) throw new Problem("invalid_proposal", "Nothing was written. Fix these and call propose_cut again.", { problems });
  const cut = applyProposal(doc, proposal), after = doc.graph(), plan = resolve(after, cut.switches), wrong = [...plan.warnings, ...outOfBounds(after, [...after.nodes.keys()].filter((id) => !g.nodes.has(id))), ...overrun(after, plan)];
  if (wrong.length) throw new Problem("invalid_proposal", "Nothing was written. The cut does not play.", { problems: wrong });
  return { cut, g: after };
}

/** Things that are allowed but are usually a mistake. */
function hints(g: Graph, cut: NamedCut, plan: Plan): string[] {
  const out = [...plan.warnings], heard = new Map<string, number>();
  for (const l of plan.lines) heard.set(l.text, (heard.get(l.text) ?? 0) + 1);
  for (const [text, n] of heard) if (n > 1) out.push(`"${text}" is heard ${n} times. Keep it only if the repetition is the point.`);
  if (cutsOf(g).some((c) => c.id !== cut.id && c.name.toLowerCase() === cut.name.toLowerCase())) out.push(`Another cut is also called "${cut.name}".`);
  return out;
}

export async function checkCut(d: Desk, filmId: string, cutId?: string) {
  const { share, now } = await load(d, filmId), g = await using(now.data, (doc) => doc.graph()), all = cutsOf(g), cut = cutId ? all.find((c) => c.id === cutId) : all.at(-1);
  if (!cut) throw new Problem("unknown_cut", `There is no cut "${cutId}".`, { cuts: all.map((c) => ({ cutId: c.id, name: c.name })) });
  const plan = resolve(g, cut.switches), perm = await permalink(d, g, cut);
  return {
    version: now.version, cutId: cut.id, name: cut.name, bet: cut.bet, durationSec: round(plan.duration),
    segments: plan.segments.map((s) => ({ start: round(s.start), end: round(s.end), slot: slotsOf(g).find((x) => x.switch === s.slot)?.label ?? s.slot, option: s.slot && s.option ? optionLabel(g, s.slot, s.option) : null, sound: s.sound?.asset ?? null, picture: s.picture?.asset ?? null, from: s.sound ? round(s.sound.in) : null, says: plan.lines.filter((l) => l.start < s.end - 1e-3 && l.end > s.start + 1e-3).map((l) => l.text).join(" ") })),
    transcript: said(plan), problems: [...new Set([...outOfBounds(g, plan.segments.flatMap((s) => s.leaves.map((n) => n.id))), ...overrun(g, plan)])], warnings: [...hints(g, cut, plan), ...perm.warnings],
    editorUrl: watch(d, share, perm.link), permalinkUrl: perm.url,
  };
}

/** The film behind a share id, for the page that watches it. A film id can write, so it has no business in an address. */
export const readShared = async (store: Driver, id: string, known?: string) => (isShare(id) ? store.read(id, known) : null);
