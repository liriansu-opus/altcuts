/**
 * Where films live between two calls. Every write names the version it was based on and is refused when another write
 * got there first, so two agents can never overwrite each other. Three drivers, picked from the environment:
 *
 *   redis   Upstash over REST, when its two variables are set. Shared by every server, and kept for a week unless
 *           ALTCUTS_REDIS_TTL_SECONDS says otherwise. Nothing is remembered between two calls, so no instance can answer
 *           with a version that another one has replaced.
 *   fs      One SQLite file in the temporary directory, on your own machine. Kept for a week at most: the oldest films
 *           leave when there are more than 500, and the system may empty that directory.
 *   warm    The same file on a serverless host with no database. It belongs to one instance and goes when that goes, so
 *           following a film works only while the same instance answers.
 *
 * A film id is `<share>.<secret>`, two independent 128-bit numbers. The first half is the read-only share id. Only a
 * hash of the second half is stored, so neither the share link nor the database can be turned into a right to write.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface Kept { version: number; owner: string; tag: string; data: Uint8Array }
/** `data` is left out when the reader already has the version called `tag`. */
export type Found = Omit<Kept, "data"> & { data: Uint8Array | null };
export interface Driver {
  readonly name: "redis" | "fs" | "warm";
  /** Seconds a film is kept after its last change, where that can be set. */
  readonly ttl?: number;
  read(share: string, known?: string): Promise<Found | null>;
  /** Keep `next` only if the stored version is still `expected`. Zero means the film must not exist yet. */
  swap(share: string, expected: number, next: Kept): Promise<boolean>;
}

export const TTL = 7 * 24 * 3600;
const hash = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(16).toString("base64url");
const SHARE = /^[\w-]{22}$/, FILM = /^([\w-]{22})\.([\w-]{22})$/;

export const isShare = (id: string) => SHARE.test(id);
export const newFilmId = () => { const share = token(); return { share, film: `${share}.${token()}` }; };
export function readFilmId(film: string) { const m = FILM.exec(film); return m && { share: m[1], owner: hash(m[2]) }; }
export const owns = (kept: { owner: string }, owner: string) => timingSafeEqual(Buffer.from(kept.owner, "hex"), Buffer.from(owner, "hex"));
export const pack = (version: number, owner: string, data: Uint8Array): Kept => ({ version, owner, data, tag: `"v${version}-${hash(data).slice(0, 16)}"` });

const TABLE = `CREATE TABLE IF NOT EXISTS films (share TEXT PRIMARY KEY, version INTEGER NOT NULL, owner TEXT NOT NULL, tag TEXT NOT NULL, data BLOB NOT NULL, until INTEGER NOT NULL)`;

/**
 * One SQLite file for all films. Comparing the version, writing, and letting go of old films happen inside one write
 * transaction, and the operating system frees the lock of a process that dies. A process that stalls keeps its turn:
 * the others wait, then give up without writing. No one ever has to guess whether a lock is still meant.
 *
 * The file is opened for each job and closed after it, so a temporary directory that was swept is simply made again.
 */
export class FileDriver implements Driver {
  readonly name = "fs" as const;
  private dir: string;
  private most: number;
  private now: () => number;
  private patience: number;
  constructor(dir = join(tmpdir(), "altcuts-store"), most = 500, now = Date.now, patience = 3000) { this.dir = dir; this.most = most; this.now = now; this.patience = patience; }
  private get file() { return join(/*turbopackIgnore: true*/ this.dir, "films.db"); }

  private async use<T>(job: (db: DatabaseSync) => T): Promise<T> {
    const { DatabaseSync: Sqlite } = await import("node:sqlite"), db = new Sqlite(this.file);
    try {
      db.exec(`PRAGMA busy_timeout = ${this.patience}`);
      return job(db);
    } catch (e) {
      throw ((e as { errcode?: number }).errcode ?? 0) % 256 === 5 ? new Error("The film store is busy.") : e;
    } finally { db.close(); }
  }
  async read(share: string, known?: string): Promise<Found | null> {
    if (!isShare(share)) throw new Error("Bad id");
    if (!existsSync(/*turbopackIgnore: true*/ this.file)) return null;
    return this.use((db) => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'films'").get()) return null;
      const row = db.prepare("SELECT version, owner, tag, CASE WHEN tag = ? THEN NULL ELSE data END AS data FROM films WHERE share = ? AND until > ?").get(known ?? "", share, this.now());
      return row ? { version: Number(row.version), owner: String(row.owner), tag: String(row.tag), data: row.data as Uint8Array | null } : null;
    });
  }
  async swap(share: string, expected: number, next: Kept): Promise<boolean> {
    if (!isShare(share)) throw new Error("Bad id");
    await mkdir(/*turbopackIgnore: true*/ this.dir, { recursive: true, mode: 0o700 });
    const fresh = !existsSync(/*turbopackIgnore: true*/ this.file);
    const done = await this.use((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const now = this.now(); // after the wait for the lock, or a film could expire meanwhile and still count
        db.exec(TABLE);
        const held = db.prepare("SELECT version FROM films WHERE share = ? AND until > ?").get(share, now);
        const ours = Number(held?.version ?? 0) === expected;
        if (ours) {
          db.prepare("INSERT OR REPLACE INTO films (share, version, owner, tag, data, until) VALUES (?, ?, ?, ?, ?, ?)").run(share, next.version, next.owner, next.tag, next.data, now + TTL * 1000);
          // A new film makes room for itself: first what has expired, then the oldest beyond `most`.
          if (!expected) {
            db.prepare("DELETE FROM films WHERE until <= ?").run(now);
            db.prepare("DELETE FROM films WHERE share IN (SELECT share FROM films WHERE share <> ? ORDER BY until DESC LIMIT -1 OFFSET ?)").run(share, this.most - 1);
          }
        }
        db.exec(ours ? "COMMIT" : "ROLLBACK");
        return ours;
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* SQLite has done it already */ }
        throw e;
      }
    });
    if (fresh) await chmod(/*turbopackIgnore: true*/ this.file, 0o600).catch(() => {}); // the directory is private already
    return done;
  }
}

/**
 * A serverless instance without a database. The file decides, always: a write counts once the file has it, and a read
 * asks the file which version is current. Memory only saves reading the same film twice.
 */
export class WarmDriver implements Driver {
  readonly name = "warm" as const;
  private films = new Map<string, { tag: string; data: Uint8Array }>();
  private disk: Driver;
  private most: number;
  constructor(disk: Driver = new FileDriver(), most = 64) { this.disk = disk; this.most = most; }
  get size() { return this.films.size; }
  private remember(share: string, { tag, data }: { tag: string; data: Uint8Array }) {
    this.films.delete(share);
    this.films.set(share, { tag, data });
    if (this.films.size > this.most) this.films.delete(this.films.keys().next().value!);
  }
  async read(share: string, known?: string): Promise<Found | null> {
    const held = this.films.get(share), now = await this.disk.read(share, held?.tag ?? known);
    if (!now) { this.films.delete(share); return null; } // gone or expired, whatever memory says
    const data = now.data ?? (held?.tag === now.tag ? held.data : null);
    if (data) this.remember(share, { tag: now.tag, data });
    return { ...now, data: known === now.tag ? null : data };
  }
  async swap(share: string, expected: number, next: Kept): Promise<boolean> {
    const done = await this.disk.swap(share, expected, next);
    if (done) this.remember(share, next); else this.films.delete(share);
    return done;
  }
}

const READ = `local r = redis.call('HMGET', KEYS[1], 'v', 'o', 't', 'd')
if not r[1] then return false end
if ARGV[1] == r[3] then return { r[1], r[2], r[3] } end
return r`;
const SWAP = `if tonumber(redis.call('HGET', KEYS[1], 'v') or '0') ~= tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'o', ARGV[3], 't', ARGV[4], 'd', ARGV[5])
redis.call('EXPIRE', KEYS[1], ARGV[6])
return 1`;

/** Upstash takes 10 MB in one request on its free plan. A film is at most 1 MB packed, so a call this large is a mistake. */
export const MAX_REQUEST = 4 * 1024 * 1024;

/**
 * Upstash Redis over its REST interface. Each read and each write is one request, a script that runs as one step. It is
 * billed as one command and one more for every call inside: two for a read, four for a write, two for a refused one.
 *
 * Reading is a script on purpose. Upstash says that plain reads and EVAL_RO may be served by a replica, which can still
 * be behind, and then a film made on one instance would be missing on the next. This class uses neither. Should a read be
 * old all the same, no change is lost: the version is compared inside the write itself.
 *
 * Neither the address nor the token may leave this class. What fetch throws can quote both, so it is never passed on.
 */
export class RedisDriver implements Driver {
  readonly name = "redis" as const;
  readonly ttl: number;
  #url: string;
  #auth: string;
  constructor(url: string, auth: string, ttl = TTL) { this.#url = url; this.#auth = auth; this.ttl = ttl; }
  private async run(script: string, share: string, ...args: (string | number)[]) {
    if (!isShare(share)) throw new Error("Bad id");
    const call = JSON.stringify(["EVAL", script, 1, `altcuts:film:${share}`, ...args.map(String)]);
    if (Buffer.byteLength(call) > MAX_REQUEST) throw new Error("This film is too large for the film store.");
    const res = await fetch(this.#url, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${this.#auth}`, "content-type": "application/json" }, body: call,
    }).catch((e: unknown) => { throw new Error((e as Error)?.name === "TimeoutError" ? "The film store did not answer in time." : "The film store could not be reached."); });
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    if (!res.ok || !body || body.error) throw new Error(`The film store answered ${res.status}.`);
    return body.result;
  }
  async read(share: string, known = ""): Promise<Found | null> {
    const r = (await this.run(READ, share, known)) as [string, string, string, string?] | null;
    return r && { version: Number(r[0]), owner: r[1], tag: r[2], data: r[3] === undefined || r[3] === null ? null : new Uint8Array(Buffer.from(r[3], "base64")) };
  }
  async swap(share: string, expected: number, k: Kept) {
    return Number(await this.run(SWAP, share, expected, k.version, k.owner, k.tag, Buffer.from(k.data).toString("base64"), this.ttl)) === 1;
  }
}

type Env = Record<string, string | undefined>;
/** The names Upstash uses, then the ones the Vercel Marketplace sets. An address only goes with the token of its own pair. */
const PAIRS = [["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"], ["KV_REST_API_URL", "KV_REST_API_TOKEN"]];
const LEAST = 60, MOST = 30 * 24 * 3600;
function ttlOf(env: Env): number {
  const said = env.ALTCUTS_REDIS_TTL_SECONDS?.trim();
  if (!said) return TTL;
  if (/^\d+$/.test(said) && Number(said) >= LEAST && Number(said) <= MOST) return Number(said);
  console.warn(`altcuts store: ALTCUTS_REDIS_TTL_SECONDS has to be a whole number from ${LEAST} to ${MOST}. Films are kept for ${TTL} seconds.`);
  return TTL;
}
export function pickDriver(env: Env): Driver {
  if (env.ALTCUTS_STORE === "fs") return new FileDriver();
  const pairs = PAIRS.map((names) => names.map((name) => env[name]?.trim())), whole = pairs.find(([url, auth]) => url && auth);
  if (whole) return new RedisDriver(whole[0]!, whole[1]!, ttlOf(env));
  // Half a pair is a mistake that would otherwise only show as films that go missing. Name the variable, never a value.
  pairs.forEach((pair, i) => { if (pair.some(Boolean)) console.warn(`altcuts store: ${PAIRS[i][pair[0] ? 1 : 0]} is not set, so Redis is not used.`); });
  return env.VERCEL ? new WarmDriver() : new FileDriver();
}

/** One per process, and the same one for every route in it. */
const shared = globalThis as { __altcutsStore?: Driver; __altcutsTurns?: Map<string, Promise<unknown>> };
export const store = () => (shared.__altcutsStore ??= pickDriver(process.env));

/** Run jobs with the same key one after another inside this process, so they do not have to race each other. */
export function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
  const turns = (shared.__altcutsTurns ??= new Map()), mine = (turns.get(key) ?? Promise.resolve()).then(job, job), done = mine.catch(() => {});
  turns.set(key, done);
  void done.then(() => { if (turns.get(key) === done) turns.delete(key); });
  return mine;
}
