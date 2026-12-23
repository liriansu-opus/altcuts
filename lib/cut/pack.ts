/** gzip and base64url with nothing but what browsers and Node share. */
const through = (bytes: Uint8Array, step: CompressionStream | DecompressionStream) => new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(step as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>);

export class TooBig extends Error {}

export const gzip = async (bytes: Uint8Array) => new Uint8Array(await new Response(through(bytes, new CompressionStream("gzip"))).arrayBuffer());

/** Read a stream to its end, and give up as soon as more than `most` bytes have come out. */
export async function drain(stream: ReadableStream<Uint8Array>, most: number | ((head: Uint8Array) => number), what = "This file"): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], reader = stream.getReader();
  let size = 0, limit = Infinity;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!parts.length) limit = typeof most === "number" ? most : most(value);
    size += value.length;
    if (size > limit) { await reader.cancel().catch(() => {}); throw new TooBig(`${what} is more than ${limit} bytes.`); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** Unpack, but never more than `most` bytes. A tiny file can unpack into gigabytes. */
export const gunzip = (bytes: Uint8Array, most: number) => drain(through(bytes, new DecompressionStream("gzip")), most, "This file, unpacked,");
export const zipped = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;

export const toBase64Url = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
