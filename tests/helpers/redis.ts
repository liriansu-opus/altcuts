/** Upstash as the driver sees it: its REST interface, in front of a real Redis when this machine has one, or a small stand-in. */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { RedisDriver } from "../../lib/mcp/store.ts";

type Ask = (...args: string[]) => Promise<unknown>;
export interface Upstash {
  ask: Ask;
  url: string;
  /** Every command that arrived, and how many bytes its request had. */
  seen: { command: string[]; bytes: number }[];
  /** A new driver that knows nothing of the others, like the one in each serverless instance. */
  driver: (ttl?: number) => RedisDriver;
  /** Answer everything from now on with this, or go back to normal. */
  fail: (as: { status: number; body: string } | null) => void;
  stop: () => void;
}
export const TOKEN = "placeholder";

async function rest(ask: Ask, stop = () => {}): Promise<Upstash> {
  const seen: Upstash["seen"] = [];
  let broken: { status: number; body: string } | null = null;
  const http = createServer((req, res) => {
    let body = "";
    const send = (status: number, text: string) => { res.statusCode = status; res.end(text); };
    req.on("data", (d) => (body += d)).on("end", () => {
      if (broken) return send(broken.status, broken.body);
      if (req.method !== "POST" || req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, JSON.stringify({ error: "WRONGPASS invalid or missing auth token" }));
      const command = (JSON.parse(body) as unknown[]).map(String);
      seen.push({ command, bytes: Buffer.byteLength(body) });
      ask(...command).then((result) => send(200, JSON.stringify({ result })), (e: Error) => send(400, JSON.stringify({ error: e.message })));
    });
  });
  await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return { ask, url, seen, driver: (ttl) => new RedisDriver(url, TOKEN, ttl), fail: (as) => { broken = as; }, stop: () => { http.closeAllConnections(); http.close(); stop(); } };
}

/** Does what the two scripts say, told apart by what they are given. The tests that use it run against a real Redis as well, so the two cannot drift. */
export function standIn(now = Date.now) {
  const films = new Map<string, { v: string; o: string; t: string; d: string; until: number }>();
  return rest(async (name, ...args) => {
    const key = name === "EVAL" ? args[2] : args[0], given = args.slice(3), held = films.get(key), film = held && held.until > now() ? held : null;
    if (name === "TTL") return film ? Math.round((film.until - now()) / 1000) : -2;
    if (name === "DEL") return Number(films.delete(key));
    if (name !== "EVAL") throw new Error(`ERR unknown command ${name}`);
    if (given.length === 1) return film && (given[0] === film.t ? [film.v, film.o, film.t] : [film.v, film.o, film.t, film.d]);
    const [expected, v, o, t, d, ttl] = given;
    if (Number(film?.v ?? 0) !== Number(expected)) return 0;
    films.set(key, { v, o, t, d, until: now() + Number(ttl) * 1000 });
    return 1;
  });
}

/** Null when there is no redis-server here. */
export async function redisServer(): Promise<Upstash | null> {
  const free = () => new Promise<number>((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); }); });
  const port = await free(), child = spawn("redis-server", ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  const up = await new Promise<boolean>((ok) => { child.on("error", () => ok(false)); const until = Date.now() + 5000, knock = () => connect(port, "127.0.0.1").on("connect", function (this: Socket) { this.end(); ok(true); }).on("error", () => (Date.now() > until ? ok(false) : setTimeout(knock, 50))); knock(); });
  if (!up) return null;
  const ask = (...args: string[]) => new Promise<unknown>((ok, no) => {
    const c = connect(port, "127.0.0.1"); let buf: Buffer = Buffer.alloc(0);
    const parse = (at: number): [unknown, number] | null => {
      const end = buf.indexOf("\r\n", at); if (end < 0) return null;
      const kind = String.fromCharCode(buf[at]), head = buf.toString("latin1", at + 1, end);
      if (kind === ":" || kind === "+" || kind === "-") return [kind === ":" ? Number(head) : kind === "-" ? new Error(head) : head, end + 2];
      const size = Number(head); if (size < 0) return [null, end + 2];
      if (kind === "$") return buf.length < end + 4 + size ? null : [buf.toString("latin1", end + 2, end + 2 + size), end + 4 + size];
      const out: unknown[] = []; let p = end + 2;
      for (let i = 0; i < size; i++) { const x = parse(p); if (!x) return null; out.push(x[0]); p = x[1]; }
      return [out, p];
    };
    c.on("data", (d: Buffer) => { buf = Buffer.concat([buf, d]); const x = parse(0); if (x) { c.end(); if (x[0] instanceof Error) no(x[0]); else ok(x[0]); } }).on("error", no);
    c.write(`*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`);
  });
  return rest(ask, () => child.kill());
}
