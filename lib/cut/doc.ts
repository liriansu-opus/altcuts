import type { Database, SqlJsStatic } from "sql.js";
import { segmentAt } from "./align.ts";
import { CUTS, OLD_FILM, OPTIONS, SLOTS, TITLE } from "./bundled.ts";
import { KEY, NS, commentsOf, cutsOf, optionNode, slotsOf } from "./meta.ts";
import { fromSec, r, sec, type R } from "./rational.ts";
import { resolve, sourceLines } from "./resolve.ts";
import { settle } from "./transcript.ts";
import { APPLICATION_ID, SCHEMA_SQL, SCHEMA_VERSION, TABLES, type TableName } from "./schema.ts";
import type { LineRef, Slice } from "./assemble.ts";
import type { CutEvent, CutNode, Graph, Meta, NamedCut, NodeKind, Overlay, Switches, Verdict } from "./types.ts";

const HEAD = "__cutfile_head_revision_id";
const SNAPSHOT_TABLES = ["assets", "events", "nodes", "overlays", "locks"] as const;

export type Row = Record<string, string | number | Uint8Array | null>;
export interface PatchOp { op: "add" | "replace"; path: string; value: unknown }
export interface SpokenLine { text: string; start: number; end: number; words: { text: string; start: number; end: number }[] }
export interface LogEntry { id: number; at: string; label: string; patch: PatchOp[] }

const json = (v: unknown): Meta => {
  if (typeof v !== "string" || !v) return {};
  try { return JSON.parse(v) as Meta; } catch { return {}; }
};
const frac = (n: unknown, d: unknown): R | null => (n == null || d == null ? null : r(Number(n), Number(d)));
const str = (v: unknown) => (v == null ? null : String(v));
const uid = (p: string) => `${p}_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;

/** One open .cut file: a real SQLite database, edited in memory and exported byte for byte. */
export class CutDoc {
  readonly log: LogEntry[] = [];
  private get seq() { return this.log[0]?.id ?? 0; }
  private pending: PatchOp[] = [];
  readonly db: Database;
  /** The graph as last read. Reading it takes longer than everything else in a switch, so it is read once per change. */
  private known: Graph | null = null;
  private constructor(db: Database) {
    this.db = db;
    db.run("PRAGMA foreign_keys = ON");
  }

  static open(SQL: SqlJsStatic, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes.subarray(0, 15)) !== "SQLite format 3") throw new Error("This file is not a SQLite database.");
    // sql.js adopts the array it is given and writes into it, so hand it a copy.
    const doc = new CutDoc(new SQL.Database(new Uint8Array(bytes)));
    const id = Number(doc.db.exec("PRAGMA application_id")[0]?.values[0]?.[0]);
    if (id !== APPLICATION_ID) throw new Error("This SQLite file is not a .cut file (its application id is not CUT1).");
    const version = String(doc.rows("SELECT schema_version FROM film")[0]?.schema_version);
    if (version !== SCHEMA_VERSION) throw new Error(`Unsupported .cut version: ${version}`);
    doc.adopt();
    doc.rename();
    doc.fillIn();
    return doc;
  }
  /** Earlier builds kept the same keys under another `io.<name>.` prefix. Bring those files under this one. */
  private adopt() {
    const meta = json(this.rows("SELECT meta FROM film LIMIT 1")[0]?.meta);
    if (KEY.slots in meta) return;
    const old = Object.keys(meta).map((k) => /^(io\.[\w-]+\.)slots$/.exec(k)?.[1]).find((p) => p && Array.isArray(meta[`${p}slots`]) && Array.isArray(meta[`${p}cuts`]));
    if (!old) return;
    for (const t of TABLES) if (t !== "blobs") this.write(`UPDATE ${t} SET meta = replace(meta, ?, ?) WHERE instr(meta, ?)`, [`"${old}`, `"${NS}`, `"${old}`]);
    this.write("UPDATE revisions SET snapshot_json = replace(snapshot_json, ?, ?)", [`"${old}`, `"${NS}`]);
    this.db.run("VACUUM"); // or the old bytes stay behind in free pages
  }
  /** A copy of the bundled film from before its cuts were named after models. Only names it shipped with change. */
  private rename() {
    const g = this.graph(), { meta, id } = g.film;
    if (id !== OLD_FILM || !cutsOf(g).some((c) => CUTS[c.id]?.[0] === c.name)) return;
    // A cut someone assembled spells out its parts, as in "Hook: Cold open, Body: Camera A".
    const parts = (bet: string) => bet.split(", ").map((p) => { const [slot, name] = p.split(": "); return OPTIONS[name] ? `${slot === "Ending" ? "End" : slot}: ${OPTIONS[name]}` : p; }).join(", ");
    this.setMeta("film", id, {
      ...(meta.title === TITLE[0] ? { title: TITLE[1] } : {}),
      [KEY.slots]: slotsOf(g).map((s) => (SLOTS[s.switch]?.[0] === s.label ? { ...s, label: SLOTS[s.switch][1] } : s)),
      [KEY.cuts]: cutsOf(g).map((c) => { const now = CUTS[c.id]; return now && now[0] === c.name ? { ...c, name: now[1], bet: now[2], ...(c.render ? { render: now[3] } : {}) } : c.origin === "assembled" && c.bet ? { ...c, bet: parts(c.bet) } : c; }),
    });
    for (const s of slotsOf(g)) for (const o of g.children.get(s.switch) ?? []) {
      const now = o.meta[KEY.origin] === "original" ? OPTIONS[String(o.meta[KEY.label])] : undefined;
      if (now) this.setMeta("nodes", o.id, { [KEY.label]: now, ...(o.meta.title ? { title: now } : {}) });
    }
    this.pending = [];
  }
  /** A .cut made by another tool has switches but no slots or named cuts. Read them off the tree. */
  private fillIn() {
    const g = this.graph(), patch: Meta = {}, plan = resolve(g);
    if (!slotsOf(g).length && plan.switches.length) patch[KEY.slots] = plan.switches.map((s) => { const m = g.nodes.get(s.id)!.meta; return { switch: s.id, label: String(m[KEY.label] ?? m.title ?? s.id) }; });
    if (!cutsOf(g).length) patch[KEY.cuts] = [{ id: "as-saved", name: "As saved", origin: "original", switches: Object.fromEntries(plan.switches.map((s) => [s.id, s.option])) } satisfies NamedCut];
    if (Object.keys(patch).length) this.setMeta("film", g.film.id, patch);
    this.pending = [];
  }
  static create(SQL: SqlJsStatic) {
    const db = new SQL.Database();
    db.exec(SCHEMA_SQL);
    return new CutDoc(db);
  }

  rows(sql: string, params: (string | number | null)[] = []): Row[] {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const out: Row[] = [];
      while (st.step()) out.push(st.getAsObject() as Row);
      return out;
    } finally { st.free(); }
  }

  insert(table: TableName, row: Record<string, string | number | Uint8Array | null | undefined>) {
    const cols = Object.keys(row).filter((k) => row[k] !== undefined);
    this.write(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => row[c] ?? null));
    const { data: _bytes, snapshot_json: _snap, ...shown } = row;
    this.pending.push({ op: "add", path: `/${table}/${String(row.id ?? row.sha256 ?? row.node_id ?? "-")}`, value: shown });
  }
  private setMeta(table: "film" | "nodes" | "revisions", id: string, patch: Meta) {
    const meta = json(this.rows(`SELECT meta FROM ${table} WHERE id = ?`, [id])[0]?.meta);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === null) delete meta[k];
      else meta[k] = v;
      if (k !== HEAD) this.pending.push({ op: "replace", path: `/${table}/${id}/meta/${k}`, value: v ?? null });
    }
    this.write(`UPDATE ${table} SET meta = ? WHERE id = ?`, [JSON.stringify(meta), id]);
  }
  /** Run edits in one transaction and record them in the patch log. */
  edit<T>(label: string, fn: () => T, commit?: { author: string }): T {
    this.pending = [];
    this.db.run("BEGIN");
    let out: T;
    try {
      out = fn();
      if (commit) this.commit(label, commit.author);
      this.db.run("COMMIT");
    } catch (e) {
      this.write("ROLLBACK");
      throw e;
    }
    this.log.unshift({ id: this.seq + 1, at: new Date().toISOString(), label, patch: this.pending });
    if (this.log.length > 200) this.log.length = 200;
    this.pending = [];
    return out;
  }

  /** Every change to the database goes through here, so what was read before it is never served again. */
  private write(sql: string, params?: (string | number | Uint8Array | null)[]) {
    this.known = null;
    this.db.run(sql, params);
  }

  // ---- reading ----
  /** The film as it is in the file now. The same object comes back until something changes, so do not edit it. */
  graph(): Graph { return (this.known ??= this.read()); }
  private read(): Graph {
    const f = this.rows("SELECT * FROM film LIMIT 1")[0];
    if (!f) throw new Error("This .cut file has no film.");
    const nodes = new Map<string, CutNode>(), children = new Map<string, CutNode[]>(), overlayRoots = new Map<string, CutNode[]>();
    for (const n of this.rows("SELECT * FROM nodes ORDER BY ord, id")) {
      const node: CutNode = {
        id: String(n.id), parent: str(n.parent_id), overlay: str(n.overlay_id), ord: Number(n.ord), kind: n.kind as NodeKind, layer: Number(n.layer),
        optionKey: str(n.option_key), active: str(n.active_option), asset: str(n.asset_id), in: frac(n.in_num, n.in_den), out: frac(n.out_num, n.out_den),
        duration: frac(n.duration_num, n.duration_den), rate: frac(n.rate_num, n.rate_den) ?? [1, 1], op: str(n.op_name), params: json(n.params), meta: json(n.meta),
      };
      nodes.set(node.id, node);
      const [map, key] = node.parent ? [children, node.parent] : node.overlay ? [overlayRoots, node.overlay] : [null, ""];
      if (map) map.set(key, [...(map.get(key) ?? []), node]);
    }
    return {
      film: { id: String(f.id), rootId: String(f.root_node_id), width: Number(f.width), height: Number(f.height), fps: r(Number(f.fps_num), Number(f.fps_den)), sampleRate: Number(f.sample_rate), channels: Number(f.channels), colorSpace: String(f.color_space), meta: json(f.meta) },
      assets: new Map(this.rows("SELECT * FROM assets").map((a) => [String(a.id), { id: String(a.id), kind: String(a.kind), uri: str(a.uri), blob: str(a.blob_sha256), sha256: str(a.sha256), engine: str(a.engine), duration: frac(a.duration_num, a.duration_den), meta: json(a.meta) }])),
      events: new Map(this.rows("SELECT * FROM events").map((e): [string, CutEvent] => [String(e.id), { id: String(e.id), asset: String(e.asset_id), kind: String(e.kind), label: String(e.label), in: r(Number(e.in_num), Number(e.in_den)), out: r(Number(e.out_num), Number(e.out_den)), meta: json(e.meta) }])),
      nodes, children, overlayRoots,
      overlays: this.rows("SELECT * FROM overlays ORDER BY layer, id").map((o): Overlay => ({
        id: String(o.id), layer: Number(o.layer), startRef: String(o.start_ref_node_id), startEvent: str(o.start_event_id), startEdge: o.start_edge as "start", startOffset: frac(o.start_offset_num, o.start_offset_den)!, startFallback: frac(o.start_fallback_num, o.start_fallback_den),
        duration: frac(o.duration_num, o.duration_den), endRef: str(o.end_ref_node_id), endEvent: str(o.end_event_id), endEdge: str(o.end_edge) as "end" | null, endOffset: frac(o.end_offset_num, o.end_offset_den)!, meta: json(o.meta),
      })),
      locks: this.rows("SELECT node_id, cached_uri FROM locks").map((l) => ({ node: String(l.node_id), uri: str(l.cached_uri) })),
      revisions: this.rows("SELECT id, parent_id, created_at, author, message, meta FROM revisions ORDER BY rowid").map((v) => ({ id: String(v.id), parent: str(v.parent_id), createdAt: String(v.created_at), author: String(v.author), message: String(v.message), meta: json(v.meta) })),
    };
  }
  blobText(sha: string): string | null {
    const d = this.rows("SELECT data FROM blobs WHERE sha256 = ?", [sha])[0]?.data;
    return d instanceof Uint8Array ? new TextDecoder().decode(d) : null;
  }
  counts() {
    return TABLES.map((t) => ({ table: t, rows: Number(this.db.exec(`SELECT count(*) FROM ${t}`)[0].values[0][0]) }));
  }
  export(): Uint8Array {
    const bytes = this.db.export();
    this.db.run("PRAGMA foreign_keys = ON"); // sql.js reopens the database after an export
    return bytes;
  }

  // ---- writing ----
  private filmId() { return String(this.rows("SELECT id FROM film LIMIT 1")[0].id); }

  private revision(message: string, author: string, meta: Meta) {
    const film = this.rows("SELECT * FROM film LIMIT 1")[0];
    const fm = json(film.meta);
    const parent = (fm[HEAD] as string | undefined) ?? null;
    delete fm[HEAD];
    const snapshot: Record<string, unknown> = { schema_version: SCHEMA_VERSION, film: { ...film, meta: JSON.stringify(fm) } };
    for (const t of SNAPSHOT_TABLES) snapshot[t] = this.rows(`SELECT * FROM ${t} ORDER BY rowid`);
    const id = uid("rev");
    this.insert("revisions", { id, parent_id: parent, created_at: new Date().toISOString(), author, message, snapshot_json: JSON.stringify(snapshot), meta: JSON.stringify(meta) });
    return id;
  }
  commit(message: string, author: string) {
    const id = this.revision(message, author, {});
    this.setMeta("film", this.filmId(), { [HEAD]: id });
    return id;
  }

  /** The caller knows which cut it plays, so the film need not be read again just for its name. */
  setSwitches(switches: Switches, cut: Pick<NamedCut, "id" | "name"> | null) {
    this.edit(cut ? `Switch to ${cut.name}` : "Mix a branch", () => {
      for (const [sw, option] of Object.entries(switches)) {
        const now = this.rows("SELECT active_option FROM nodes WHERE id = ?", [sw])[0]?.active_option;
        if (now === undefined || now === option) continue;
        this.write("UPDATE nodes SET active_option = ? WHERE id = ? AND kind = 'switch'", [option, sw]);
        this.pending.push({ op: "replace", path: `/nodes/${sw}/active_option`, value: option });
      }
      if ((json(this.rows("SELECT meta FROM film LIMIT 1")[0]?.meta)[KEY.active] ?? null) !== (cut?.id ?? null)) this.setMeta("film", this.filmId(), { [KEY.active]: cut?.id ?? null });
    });
  }

  /** Add an option to a switch. Existing options are never touched. */
  addOption(g: Graph, sw: string, o: { key: string; label: string; note?: string; origin: string; slices: Slice[]; recipe?: LineRef[] }) {
    if (optionNode(g, sw, o.key)) throw new Error(`Option '${o.key}' already exists`);
    const id = `${sw}__${o.key}`;
    const meta = JSON.stringify({ title: o.label, [KEY.label]: o.label, [KEY.note]: o.note, [KEY.origin]: o.origin, [KEY.recipe]: o.recipe });
    const ord = (g.children.get(sw) ?? []).reduce((m, n) => Math.max(m, n.ord), -1) + 1;
    const beats: string[] = [];
    const beat = (s: Slice, at: { id: string; parent_id: string; ord: number; option_key?: string; meta?: string }) => {
      beats.push(at.id);
      const span = { in_num: s.in[0], in_den: s.in[1], out_num: s.out[0], out_den: s.out[1] };
      if (s.picture === s.sound) this.insert("nodes", { ...at, kind: "media", asset_id: s.sound, ...span });
      else {
        this.insert("nodes", { ...at, kind: "stack" });
        this.insert("nodes", { id: `${at.id}__sound`, parent_id: at.id, ord: 0, kind: "media", asset_id: s.sound, ...span });
        this.insert("nodes", { id: `${at.id}__picture`, parent_id: at.id, ord: 1, layer: 1, kind: "media", asset_id: s.picture, ...span });
      }
    };
    if (o.slices.length === 1) beat(o.slices[0], { id, parent_id: sw, ord, option_key: o.key, meta });
    else {
      this.insert("nodes", { id, parent_id: sw, ord, option_key: o.key, kind: "sequence", meta });
      o.slices.forEach((s, i) => beat(s, { id: `${id}__${i}`, parent_id: id, ord: i }));
    }
    // B-roll and graphics follow the words into the new option.
    const done = new Set<string>();
    for (const ov of g.overlays) {
      const ev = ov.startEvent ? g.events.get(ov.startEvent) : null;
      const title = String(ov.meta[KEY.label] ?? ov.id);
      const owner = g.nodes.get(ov.startRef);
      if (!ev || owner?.parent !== sw || done.has(title)) continue;
      const i = o.slices.findIndex((s) => s.sound === ev.asset && sec(ev.in) >= sec(s.in) && sec(ev.out) <= sec(s.out));
      if (i < 0) continue;
      done.add(title);
      const oid = `${ov.id}__${o.key}`;
      this.insert("overlays", { id: oid, layer: ov.layer, start_ref_node_id: beats[i], start_event_id: ov.startEvent, start_edge: ov.startEdge, start_offset_num: ov.startOffset[0], start_offset_den: ov.startOffset[1], duration_num: ov.duration?.[0] ?? null, duration_den: ov.duration?.[1] ?? null, meta: JSON.stringify(ov.meta) });
      for (const n of g.overlayRoots.get(ov.id) ?? []) {
        const nid = `${n.id}__${o.key}`;
        this.insert("nodes", { id: nid, overlay_id: oid, ord: n.ord, kind: n.kind, layer: n.layer, asset_id: n.asset, in_num: n.in?.[0] ?? null, in_den: n.in?.[1] ?? null, out_num: n.out?.[0] ?? null, out_den: n.out?.[1] ?? null, duration_num: n.duration?.[0] ?? null, duration_den: n.duration?.[1] ?? null, params: JSON.stringify(n.params), meta: JSON.stringify(n.meta) });
        this.write("INSERT INTO locks (node_id, input_hash, blob_sha256, cached_uri, sha256, locked_at, meta) SELECT ?, input_hash, blob_sha256, cached_uri, sha256, locked_at, meta FROM locks WHERE node_id = ?", [nid, n.id]);
      }
    }
    return id;
  }

  saveCut(cut: Omit<NamedCut, "id" | "created_at">): NamedCut {
    const saved: NamedCut = { ...cut, id: uid("cut"), created_at: new Date().toISOString() };
    this.setMeta("film", this.filmId(), { [KEY.cuts]: [...cutsOf(this.graph()), saved] });
    return saved;
  }
  renameCut(id: string, name: string) {
    this.edit(`Rename cut to ${name}`, () => this.setMeta("film", this.filmId(), { [KEY.cuts]: cutsOf(this.graph()).map((c) => (c.id === id ? { ...c, name } : c)) }), { author: "you" });
  }
  removeCut(id: string) {
    const cuts = cutsOf(this.graph());
    const cut = cuts.find((c) => c.id === id);
    if (!cut || cut.origin === "original") return;
    this.edit(`Remove ${cut.name} from the shelf`, () => this.setMeta("film", this.filmId(), { [KEY.cuts]: cuts.filter((c) => c.id !== id) }), { author: "you" });
  }

  setVerdict(sw: string, key: string, tag: Verdict | null, reason = "") {
    const g = this.graph(), node = optionNode(g, sw, key);
    if (!node) return;
    const slot = slotsOf(g).find((s) => s.switch === sw)?.label ?? sw;
    this.edit(tag ? `${tag} ${slot} / ${String(node.meta[KEY.label] ?? key)}` : `Clear verdict on ${slot}`, () =>
      this.setMeta("nodes", node.id, {
        [KEY.verdict]: tag ? { tag, reason: reason || undefined, at: new Date().toISOString() } : null,
        // cutfile's own convention, so `cutfile tree` shows the same badge.
        human_signal: tag === "FIRE" || tag === "KILL" ? { tag, note: reason } : null,
      }), { author: "you" });
  }

  addComment(c: { text: string; at: number; switches: Switches; x: number; y: number; event?: string | null; line?: string | null; quote?: string | null; cut?: string | null; author?: string }) {
    return this.edit(`Comment: ${c.text.slice(0, 40)}`, () => {
      if (!json(this.rows("SELECT meta FROM film")[0].meta)[HEAD]) this.commit("Before first comment", "altcuts");
      return this.revision(c.text, c.author ?? "you", {
        comment: { at: [...fromSec(c.at)], switches: c.switches, resolved: false },
        [KEY.pin]: { x: +c.x.toFixed(4), y: +c.y.toFixed(4), event: c.event ?? undefined, line: c.line ?? undefined, quote: c.quote ?? undefined, cut: c.cut ?? undefined },
      });
    });
  }
  setCommentResolved(id: string, resolved: boolean) {
    const meta = json(this.rows("SELECT meta FROM revisions WHERE id = ?", [id])[0]?.meta);
    if (!meta.comment) return;
    this.edit(resolved ? "Resolve comment" : "Reopen comment", () => this.setMeta("revisions", id, { comment: { ...(meta.comment as Meta), resolved } }));
  }

  /** Give a phrase or a line better words. Its time does not change. */
  renameLine(asset: string, line: string, text: string) {
    const hit = this.rows("SELECT id, label, meta FROM events WHERE asset_id = ? AND kind = 'caption'", [asset]).filter((e) => String(json(e.meta)[KEY.line] ?? e.id) === line);
    if (!hit.length || hit.every((e) => e.label === text)) return;
    this.edit(`Name a phrase: ${text.slice(0, 40)}`, () => {
      for (const e of hit) {
        this.write("UPDATE events SET label = ? WHERE id = ?", [text, String(e.id)]);
        this.pending.push({ op: "replace", path: `/events/${e.id}/label`, value: text });
      }
    }, { author: "you" });
  }
  /** Replace the phrases of one take with real words. Cuts keep their times, comments move to the word they were on. */
  applyTranscript(asset: string, said: SpokenLine[]) {
    const g = this.graph(), old = sourceLines(g, asset), heard = [...g.events.values()].some((e) => e.asset === asset && e.meta[KEY.detected] === "silence"), lines = heard ? settle(said, old) : said, pad = (n: number) => String(n).padStart(4, "0");
    const words = lines.flatMap((l, i) => l.words.map((w) => ({ ...w, line: `t${i + 1}` }))).map((w, i) => ({ ...w, id: `word_${asset}_${pad(i + 1)}` }));
    if (!words.length) return;
    this.edit(`Transcribe ${words.length} words`, () => {
      const span = (x: { start: number; end: number }) => { const a = fromSec(x.start), b = fromSec(Math.max(x.end, x.start + 0.02)); return { in_num: a[0], in_den: a[1], out_num: b[0], out_den: b[1] }; };
      this.write("DELETE FROM events WHERE asset_id = ? AND kind IN ('caption', 'word')", [asset]);
      lines.forEach((l, i) => this.insert("events", { id: `line_${asset}_${pad(i + 1)}`, asset_id: asset, kind: "caption", label: l.text, ...span(l), meta: JSON.stringify({ [KEY.line]: `t${i + 1}` }) }));
      for (const w of words) this.insert("events", { id: w.id, asset_id: asset, kind: "word", label: w.text, ...span(w), meta: JSON.stringify({ [KEY.line]: w.line }) });
      this.pending = [{ op: "replace", path: `/events?asset_id=${asset}`, value: `${lines.length} lines, ${words.length} words` }];
      for (const c of commentsOf(g)) {
        const line = old.find((l) => l.id === c.line);
        if (!line || c.at === null) continue;
        const plan = resolve(g, c.switches), seg = segmentAt(plan, c.at), at = seg?.sound?.asset === asset ? seg.sound.in + (c.at - seg.start) * seg.sound.rate : line.start;
        const w = words.findLast((x) => x.start <= at + 0.1) ?? words[0], pin = g.revisions.find((r) => r.id === c.id)!.meta[KEY.pin] as Meta;
        this.setMeta("revisions", c.id, { [KEY.pin]: { ...pin, event: w.id, line: w.line, quote: w.text.replace(/[.,]+$/, "") } });
      }
    }, { author: "transcript" });
  }
}
