import Anthropic from "@anthropic-ai/sdk";
import { Told, access, fail, foreign } from "@/lib/server/model.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MODEL = { anthropic: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-6", openai: process.env.OPENAI_MODEL || "gpt-5" };

/** Says only whether the server has its own key. Never says which. */
export const GET = () => Response.json({ anthropic: !!process.env.ANTHROPIC_API_KEY, openai: !!process.env.OPENAI_API_KEY });

const SYSTEM = `You are a film editor. You propose alternate cuts of one short film. You never delete or replace anything: every proposal adds new options next to the ones that exist.

You receive JSON: the film's slots (each is a switch with options), every filmed line with the camera pictures that cover it, the named cuts so far, the cut to start from, and sometimes one comment pinned to a word in the picture.

Propose exactly 3 cuts that make three different bets about why someone keeps watching. Do not repeat a bet that an existing cut already makes. If there is a comment, all three must be answers to it.

Output exactly 3 lines and nothing else. No markdown, no list markers. Each line is one JSON object:
{"title": "...", "bet": "...", "changes": [ ... ]}
- title: at most 3 words, plain, not used by an existing cut.
- bet: one sentence under 110 characters saying what this cut gambles on. Concrete, no hype.
- changes: 1 to 4 items, at most one per switch. An item is either
  {"switch": "<switch id>", "use": "<option key>"} to use an option that exists and is not marked KILL, or
  {"switch": "<switch id>", "build": {"label": "<1 to 3 words>", "note": "<short reason>", "lines": [{"sound": "<sound>", "line": "<line>", "picture": "<picture>"}]}} to build a new option from filmed lines, in the order given.
- Only use sound, line and picture ids from the input. A picture must be listed under that same line.
- At least one change per proposal must be a build. The words must still make sense in order when read from start to end. Do not say the same line twice unless that repetition is the bet.`;

export async function POST(req: Request) {
  if (foreign(req)) return fail("Cross-site requests are not allowed.", 403);
  const body = (await req.json().catch(() => null)) as { provider?: string; intent?: string; film?: unknown } | null;
  if (!body?.film || (body.provider !== "anthropic" && body.provider !== "openai")) return fail("Bad request", 400);
  const provider = body.provider;
  let to: Access;
  try { to = await access(req, provider); } catch (e) { return e instanceof Told ? fail(e.message, e.status) : fail("Bad request", 400); }
  const input = JSON.stringify({ intent: String(body.intent ?? "").slice(0, 600) || "Surprise me with three different bets.", film: body.film });
  if (input.length > 120_000) return fail("This film is too long to describe in one request.", 413);

  const deltas = provider === "anthropic" ? claude(to, input, req.signal) : openai(to, input, req.signal);
  const enc = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    async start(out) {
      try { for await (const d of deltas) out.enqueue(enc.encode(d)); }
      catch (e) { if (!req.signal.aborted) out.enqueue(enc.encode(`\n!error ${explain(e)}`)); }
      try { out.close(); } catch { /* the reader left */ }
    },
  }), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}

type Access = Awaited<ReturnType<typeof access>>;
/** Plain sentences only. Provider errors can echo parts of a key, so their text is never passed on. */
function explain(e: unknown) {
  if (e instanceof Told) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return "The API key was not accepted.";
  if (e instanceof Anthropic.PermissionDeniedError) return "This key may not use that model.";
  if (e instanceof Anthropic.NotFoundError) return "That model does not exist. Check the model name in AI Settings.";
  if (e instanceof Anthropic.RateLimitError) return "The model is rate limited right now.";
  if (e instanceof Anthropic.BadRequestError) return "The model rejected the request.";
  if (e instanceof Anthropic.APIConnectionError) return "The model could not be reached.";
  return "The model failed to answer.";
}

async function* claude({ key, base, model }: Access, input: string, signal: AbortSignal) {
  const client = new Anthropic({ apiKey: key, authToken: null, baseURL: base, maxRetries: 1, fetchOptions: { redirect: "error" } });
  const stream = client.messages.stream({ model: model ?? MODEL.anthropic, max_tokens: 16_000, system: SYSTEM, ...(model ? {} : { output_config: { effort: "medium" as const } }), messages: [{ role: "user", content: input }] }, { signal });
  for await (const ev of stream) if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield ev.delta.text;
  const { stop_reason } = await stream.finalMessage();
  if (stop_reason === "refusal") throw new Told("The model declined this request.");
  if (stop_reason === "max_tokens") throw new Told("The model ran out of room before finishing.");
}

async function* openai({ key, base, model }: Access, input: string, signal: AbortSignal) {
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST", redirect: "error", signal, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: model ?? MODEL.openai, stream: true, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: input }] }),
  }).catch((e) => { throw signal.aborted ? e : new Told("The model could not be reached."); });
  if (!res.ok || !res.body) throw new Told(res.status === 401 ? "The API key was not accepted." : res.status === 429 ? "The model is rate limited or out of credit." : res.status === 404 ? "That model does not exist. Check the model name in AI Settings." : `The model answered ${res.status}.`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    buf += value ?? "";
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const l of lines) {
      if (!l.startsWith("data: ") || l === "data: [DONE]") continue;
      const text = (JSON.parse(l.slice(6)) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content;
      if (text) yield text;
    }
    if (done) return;
  }
}
