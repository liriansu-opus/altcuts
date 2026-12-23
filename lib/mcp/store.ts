/**
 * Where films live between two calls. Every write names the version it was based on and is refused when another write
 * got there first, so two agents can never overwrite each other. Three drivers, picked from the environment:
 *
 *   redis   Upstash over REST, when its two variables are set. Shared by every server, kept for a week.
 *   fs      Files in the temporary directory, on your own machine. Kept for a week.
 *   warm    Memory plus /tmp on a serverless host with no database. Lasts as long as the instance does.
 *
 * A film id is `<share>.<secret>`, two independent 128-bit numbers. The first half is the read-only share id. Only a
 * hash of the second half is stored, so neither the share link nor the database can be turned into a right to write.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Kept { version: number; owner: string; tag: string; data: Uint8Array }
/** `data` is left out when the reader already has the version called `tag`. */
export type Found = Omit<Kept, "data"> & { data: Uint8Array | null };
export interface Driver {
  readonly name: "redis" | "fs" | "warm";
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
const without = (k: Kept, known?: string): Found => (known && known === k.tag ? { ...k, data: null } : k);
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** One file per film. A lock file makes compare and swap one step, and a rename makes the new file appear whole. */
export class FileDriver implements Driver {
  readonly name = "fs" as const;
  private dir: string;
  private most: number;
  constructor(dir = join(tmpdir(), "altcuts-store"), most = 500) { this.dir = dir; this.most = most; }
  private path(share: string) { if (!isShare(share)) throw new Error("Bad id"); return join(/*turbopackIgnore: true*/ this.dir, `${share}.json`); }

  async whole(share: string): Promise<Kept | null> {
    const file = this.path(share), found = await stat(file).catch(() => null);
    if (!found || Date.now() - found.mtimeMs > TTL * 1000) return null;
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) return null;
    const { version, owner, tag, data } = JSON.parse(text) as Omit<Kept, "data"> & { data: string };
    return { version, owner, tag, data: new Uint8Array(Buffer.from(data, "base64")) };
  }
  async read(share: string, known?: string) { const k = await this.whole(share); return k && without(k, known); }

  async swap(share: string, expected: number, next: Kept) {
    await mkdir(/*turbopackIgnore: true*/ this.dir, { recursive: true, mode: 0o700 });
    if (!expected) await this.prune();
    const lock = await this.lock(share);
    try {
      if (((await this.whole(share))?.version ?? 0) !== expected) return false;
      const file = this.path(share), fresh = `${file}.${token()}.tmp`;
      await writeFile(fresh, JSON.stringify({ ...next, data: Buffer.from(next.data).toString("base64") }), { mode: 0o600 });
      if (!(await lock.held())) { await rm(fresh, { force: true }); return false; } // this process slept through its turn
      await rename(fresh, file);
      return true;
    } finally { await lock.free(); }
  }
  /** The lock is held for a few milliseconds. One that is ten seconds old belongs to a process that died. */
  private async lock(share: string) {
    const path = `${this.path(share)}.lock`, mine = token();
    for (const until = Date.now() + 5000; ;) {
      const file = await open(path, "wx", 0o600).catch((e: NodeJS.ErrnoException) => { if (e.code === "EEXIST") return null; throw e; });
      if (file) {
        await file.writeFile(mine);
        await file.close();
        const held = async () => (await readFile(path, "utf8").catch(() => "")) === mine;
        return { held, free: async () => { if (await held()) await rm(path, { force: true }); } };
      }
      const age = Date.now() - ((await stat(path).catch(() => null))?.mtimeMs ?? Date.now());
      if (age > 10_000) await rename(path, `${path}.${mine}.tmp`).catch(() => {}); // only one of several waiting processes can move it
      else if (Date.now() > until) throw new Error("The film is busy.");
      await pause(5 + Math.random() * 15);
    }
  }
  /** Before a new film is made: let go of what has expired, and of the oldest beyond `most`. */
  private async prune() {
    const names = await readdir(/*turbopackIgnore: true*/ this.dir).catch(() => []), now = Date.now();
    const files = (await Promise.all(names.map(async (n) => { const p = join(/*turbopackIgnore: true*/ this.dir, n); return { p, film: n.endsWith(".json"), at: (await stat(p).catch(() => null))?.mtimeMs ?? 0 }; }))).sort((a, b) => b.at - a.at);
    const films = files.filter((f) => f.film);
    for (const f of [...films.slice(this.most - 1), ...films.filter((x) => now - x.at > TTL * 1000), ...files.filter((x) => !x.film && now - x.at > 60_000)]) await rm(f.p, { force: true });
  }
}

/** A serverless instance without a database: answers from memory, and mirrors to /tmp what memory had to let go of. */
export class WarmDriver implements Driver {
  readonly name = "warm" as const;
  private films = new Map<string, Kept & { until: number }>();
  private disk: FileDriver;
  private most: number;
  constructor(disk = new FileDriver(), most = 64) { this.disk = disk; this.most = most; }
  private keep(share: string, k: Kept) {
    this.films.delete(share);
    this.films.set(share, { ...k, until: Date.now() + TTL * 1000 });
    for (const old of this.films.keys()) { if (this.films.size <= this.most) break; this.films.delete(old); }
  }
  async read(share: string, known?: string) {
    const hit = this.films.get(share);
    if (hit && hit.until > Date.now()) { const { until: _, ...k } = hit; return without(k, known); }
    this.films.delete(share);
    const k = await this.disk.whole(share).catch(() => null);
    if (k) this.keep(share, k);
    return k && without(k, known);
  }
  swap(share: string, expected: number, next: Kept) {
    return serial(`warm/${share}`, async () => {
      if (((await this.read(share))?.version ?? 0) !== expected) return false;
      this.keep(share, next);
      await this.disk.swap(share, expected, next).catch(() => {}); // a full disk must not lose what memory holds
      return true;
    });
  }
}

const READ = `local r = redis.call('HMGET', KEYS[1], 'v', 'o', 't')
if not r[1] then return false end
if ARGV[1] == r[3] then return { r[1], r[2], r[3] } end
return { r[1], r[2], r[3], redis.call('HGET', KEYS[1], 'd') }`;
const SWAP = `if tonumber(redis.call('HGET', KEYS[1], 'v') or '0') ~= tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'o', ARGV[3], 't', ARGV[4], 'd', ARGV[5])
redis.call('EXPIRE', KEYS[1], ARGV[6])
return 1`;

/** Upstash Redis over its REST interface. Each read and each write is one command, a script that runs as one step. */
export class RedisDriver implements Driver {
  readonly name = "redis" as const;
  private url: string;
  private auth: string;
  constructor(url: string, auth: string) { this.url = url; this.auth = auth; }
  private async run(script: string, share: string, ...args: (string | number)[]) {
    if (!isShare(share)) throw new Error("Bad id");
    const res = await fetch(this.url, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${this.auth}`, "content-type": "application/json" },
      body: JSON.stringify(["EVAL", script, 1, `altcuts:film:${share}`, ...args.map(String)]),
    });
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    if (!res.ok || !body || body.error) throw new Error(`The film store answered ${res.status}.`);
    return body.result;
  }
  async read(share: string, known = ""): Promise<Found | null> {
    const r = (await this.run(READ, share, known)) as [string, string, string, string?] | null;
    return r && { version: Number(r[0]), owner: r[1], tag: r[2], data: r[3] === undefined || r[3] === null ? null : new Uint8Array(Buffer.from(r[3], "base64")) };
  }
  async swap(share: string, expected: number, k: Kept) {
    return Number(await this.run(SWAP, share, expected, k.version, k.owner, k.tag, Buffer.from(k.data).toString("base64"), TTL)) === 1;
  }
}

type Env = Record<string, string | undefined>;
export function pickDriver(env: Env): Driver {
  // The Vercel Marketplace may name the same two values after its older key-value store.
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL, auth = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (env.ALTCUTS_STORE === "fs") return new FileDriver();
  if (url && auth) return new RedisDriver(url, auth);
  return env.VERCEL ? new WarmDriver() : new FileDriver();
}

/** One per process, and the same one for every route in it. */
const shared = globalThis as { __altcutsStore?: Driver; __altcutsTurns?: Map<string, Promise<unknown>> };
export const store = () => (shared.__altcutsStore ??= pickDriver(process.env));

/** Run jobs with the same key one after another inside this process, so they do not have to race for the lock. */
export function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
  const turns = (shared.__altcutsTurns ??= new Map()), mine = (turns.get(key) ?? Promise.resolve()).then(job, job), done = mine.catch(() => {});
  turns.set(key, done);
  void done.then(() => { if (turns.get(key) === done) turns.delete(key); });
  return mine;
}
