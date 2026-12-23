/** gzip and base64url with nothing but what browsers and Node share. */
const through = (bytes: Uint8Array, step: CompressionStream | DecompressionStream) => new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(step as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>);

export class TooBig extends Error {}

export const gzip = async (bytes: Uint8Array) => new Uint8Array(await new Response(through(bytes, new CompressionStream("gzip"))).arrayBuffer());

/** Unpack, and give up as soon as more than `most` bytes have come out. A tiny file can unpack into gigabytes. */
export async function gunzip(bytes: Uint8Array, most: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], reader = through(bytes, new DecompressionStream("gzip")).getReader();
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > most) { await reader.cancel().catch(() => {}); throw new TooBig(`This file unpacks to more than ${most} bytes.`); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const zipped = (b: Uint8Array) => b[0] === 0x1f && b[1] === 0x8b;

export const toBase64Url = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
