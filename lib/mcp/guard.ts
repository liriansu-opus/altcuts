/** What stands in front of the MCP endpoint: who may call it from a browser, how often, and how much they may send. */
import { isIP } from "node:net";

export const HOME = "https://altcuts.vercel.app";
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
type Env = Record<string, string | undefined>;

const hostOf = (req: Request, env: Env) => ((env.VERCEL && req.headers.get("x-forwarded-host")) || req.headers.get("host") || new URL(req.url).host).toLowerCase();

/** The address people reach this app at. It goes into the links that tools hand out. */
export function siteOf(req: Request, env: Env = process.env): string {
  const host = hostOf(req, env), name = host.replace(/:\d+$/, "");
  if (LOCAL.test(name)) return `http://${host}`;
  if (env.VERCEL && /^[\w.-]+$/.test(host)) return `https://${host}`;
  try { if (env.NEXT_PUBLIC_SITE_URL) return new URL(env.NEXT_PUBLIC_SITE_URL).origin; } catch { /* not an address */ }
  return /^[\w.-]+(:\d+)?$/.test(host) ? `${req.headers.get("x-forwarded-proto") === "https" ? "https" : "http"}://${host}` : HOME;
}

/**
 * Browsers name the page a request came from, command-line clients do not. A page that is not ours is turned away.
 * "Same host" alone proves nothing on a private machine, where any name can be pointed at 127.0.0.1, so there it only
 * counts for localhost and a bare IP address. While developing, any page on this machine may call. In production, a
 * page on localhost is just someone else's page.
 */
export function allowedOrigin(req: Request, env: Env = process.env): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  let from: URL;
  try { from = new URL(origin); } catch { return false; }
  if (from.origin !== origin.toLowerCase()) return false;
  if (from.origin === HOME) return true;
  const local = /^https?:$/.test(from.protocol) && LOCAL.test(from.hostname);
  if (local && !env.VERCEL && env.NODE_ENV !== "production") return true;
  try { if (env.NEXT_PUBLIC_SITE_URL && new URL(env.NEXT_PUBLIC_SITE_URL).origin === from.origin) return true; } catch { /* not an address */ }
  return from.host === hostOf(req, env) && (env.VERCEL ? from.protocol === "https:" : local || isIP(from.hostname) !== 0);
}

/** On Vercel the platform writes these headers itself, so a caller cannot pick its own address. */
export function callerOf(req: Request, env: Env = process.env): string {
  const via = req.headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  return (env.VERCEL ? req.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() || via[0] : via.at(-1)) || "local";
}

/** A sliding window: at most `most` hits in any `span` milliseconds, counted per caller in this process. */
export class Limiter {
  private seen = new Map<string, number[]>();
  readonly most: number;
  readonly span: number;
  /** How many callers are remembered. Beyond it, whoever was quiet longest is forgotten. */
  readonly callers: number;
  constructor(most: number, span = 60_000, callers = 5000) { this.most = most; this.span = span; this.callers = callers; }
  get size() { return this.seen.size; }
  /** The one place that writes, so the map cannot outgrow its bound. A caller with nothing to count takes no room. */
  private note(who: string, times: number[]) {
    this.seen.delete(who); // so the map stays ordered by last use
    if (times.length) this.seen.set(who, times);
    if (this.seen.size > this.callers) this.seen.delete(this.seen.keys().next().value!);
  }
  /** Count `n` hits. Returns 0 when they fit, or the seconds to wait. A refused call does not count. */
  hit(who: string, n = 1, now = Date.now()): number {
    if (n > this.most) return Math.max(1, Math.ceil(this.span / 1000)); // it would never fit, whoever asks
    const times = (this.seen.get(who) ?? []).filter((t) => t > now - this.span), over = times.length + n - this.most;
    if (over <= 0) for (let i = 0; i < n; i++) times.push(now);
    this.note(who, times);
    return over > 0 ? Math.max(1, Math.ceil((times[over - 1] + this.span - now) / 1000)) : 0;
  }
}
export interface Limits { calls: Limiter; writes: Limiter; reads: Limiter }
/** One tool use is a handful of requests, and an open page asks 30 times a minute. */
export const newLimits = (): Limits => ({ calls: new Limiter(240), writes: new Limiter(30), reads: new Limiter(240) });

const refuse = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code: status === 429 ? -32029 : -32600, message } }, { status, headers: { "cache-control": "no-store", ...headers } });
export const foreignOrigin = () => refuse(403, "This origin is not allowed.");
export const tooMany = (wait: number) => refuse(429, `Too many requests. Try again in ${wait} seconds.`, { "retry-after": String(wait) });

const MAX_BODY = 64 * 1024, WRITES = new Set(["create_film", "propose_cut"]);

async function bodyOf(req: Request): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return null;
  const reader = req.body?.getReader(), read = new TextDecoder();
  let text = "", size = 0;
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) { await reader.cancel().catch(() => {}); return null; }
    text += read.decode(value, { stream: true });
  }
  return text + read.decode();
}

/** Origin first, then the limits, then the call itself. */
export const guarded = (handle: (req: Request) => Promise<Response>, limits: Limits, env: Env = process.env) => async (req: Request): Promise<Response> => {
  if (!allowedOrigin(req, env)) return foreignOrigin();
  const who = callerOf(req, env), wait = limits.calls.hit(who);
  if (wait) return tooMany(wait);
  if (req.method !== "POST") return handle(req);
  const body = await bodyOf(req);
  if (body === null) return refuse(413, "This request is too large. A cut is described in a few hundred bytes.");
  let sent: unknown;
  try { sent = JSON.parse(body); } catch { sent = null; } // the handler answers malformed JSON in its own words
  // Several calls in one body count one by one.
  const list = Array.isArray(sent) ? sent : [sent], writes = list.filter((m) => m?.method === "tools/call" && WRITES.has(m.params?.name)).length;
  const held = (list.length > 1 && limits.calls.hit(who, list.length - 1)) || (writes && limits.writes.hit(who, writes));
  if (held) return tooMany(held);
  return handle(new Request(req.url, { method: "POST", headers: req.headers, body, signal: req.signal }));
};
