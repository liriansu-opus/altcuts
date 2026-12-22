/** Which key and which address a model request may use. Shared by the routes that talk to a provider. */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

export type Provider = "anthropic" | "openai";
export class Told extends Error {
  readonly status: number;
  constructor(message: string, status = 422) { super(message); this.status = status; }
}

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
export const isPrivate = (ip: string) => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  return isIP(mapped ?? ip) === 6 ? /^::ffff:/i.test(ip) || PRIVATE.check(ip, "ipv6") : PRIVATE.check(mapped ?? ip, "ipv4");
};

/** A visitor may name their own endpoint. It must be public, so this server cannot be used to reach its own network. */
async function checked(base: string) {
  let url: URL;
  try { url = new URL(base); } catch { throw new Told("The base URL is not a valid address.", 400); }
  const local = !process.env.VERCEL && (process.env.NODE_ENV === "development" || process.env.ALLOW_LOCAL_MODEL_URL === "1");
  if (url.username || url.password || url.search || url.hash || !/^https?:$/.test(url.protocol)) throw new Told("The base URL must be a plain web address.", 400);
  if (!local) {
    if (url.protocol !== "https:") throw new Told("The base URL must start with https.", 400);
    const host = url.hostname.replace(/^\[|\]$/g, ""), found = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
    if (!found.length) throw new Told("The base URL could not be found.", 400);
    if (found.some((a) => isPrivate(a.address))) throw new Told("The base URL points at a private network. Set ALLOW_LOCAL_MODEL_URL=1 when you run this app yourself.", 400);
  }
  return url.href.replace(/\/+$/, "");
}

const DEFAULT = { anthropic: "https://api.anthropic.com", openai: "https://api.openai.com/v1" };
/** The server's own key only ever goes to the server's own address. */
export async function access(req: Request, provider: Provider) {
  const own = req.headers.get("x-model-key")?.trim(), env = provider === "anthropic" ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY;
  const home = ((provider === "anthropic" ? process.env.ANTHROPIC_BASE_URL : process.env.OPENAI_BASE_URL) || DEFAULT[provider]).replace(/\/+$/, "");
  if (!own) {
    if (!env) throw new Told("No API key. Add one in AI Settings.", 401);
    return { key: env, base: home, model: null };
  }
  const base = req.headers.get("x-model-base")?.trim(), model = req.headers.get("x-model-name")?.trim();
  return { key: own, base: base ? await checked(base) : home, model: model && /^[\w.:\/@-]{1,120}$/.test(model) ? model : null };
}
/** A page on another site must not spend this server's key. */
export const foreign = (req: Request) => { const site = req.headers.get("sec-fetch-site"); return !!site && site !== "same-origin" && site !== "none"; };
export const fail = (error: string, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
