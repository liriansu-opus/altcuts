import { wordsFrom } from "@/lib/cut/transcript.ts";
import { Told, access, fail, foreign } from "@/lib/server/model.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MODEL = process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1";
const LIMIT = 4_400_000;

/** One short piece of mono sound in, timed words out. Nothing is stored or logged. */
export async function POST(req: Request) {
  if (foreign(req)) return fail("Cross-site requests are not allowed.", 403);
  try {
    if (Number(req.headers.get("content-length") ?? 0) > LIMIT) throw new Told("This piece of sound is too long.", 413);
    const { key, base } = await access(req, "openai"), sound = await req.arrayBuffer();
    if (sound.byteLength < 100 || sound.byteLength > LIMIT) throw new Told("Send one WAV of up to two minutes.", 400);
    const form = new FormData();
    form.set("file", new Blob([sound], { type: "audio/wav" }), "take.wav");
    form.set("model", MODEL);
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    const res = await fetch(`${base}/audio/transcriptions`, { method: "POST", redirect: "error", signal: req.signal, headers: { authorization: `Bearer ${key}` }, body: form }).catch(() => { throw new Told("The transcription service could not be reached.", 502); });
    if (!res.ok) throw new Told(res.status === 401 ? "The API key was not accepted." : res.status === 429 ? "The service is rate limited or out of credit." : res.status === 404 ? "This address has no transcription service." : `The transcription service answered ${res.status}.`, 502);
    const got = (await res.json().catch(() => null)) as { text?: string; words?: { word?: string; text?: string; start: number; end: number }[] } | null;
    if (!got || (!got.words && got.text?.trim())) throw new Told("The answer has no word times. Use a model that returns them, such as whisper-1.", 502);
    return Response.json({ words: wordsFrom({ words: got.words ?? [], text: got.text }) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return e instanceof Told ? fail(e.message, e.status) : fail("The transcription failed.", 500);
  }
}
