"use client";
export function save(blob: Blob, name: string) {
  const a = document.createElement("a"), url = URL.createObjectURL(blob);
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export const sizeOf = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** A plain uncompressed zip. Video does not compress, so there is nothing to gain from more. */
export function zip(files: [string, Uint8Array][]) {
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let at = 0;
  for (const [name, data] of files) {
    const id = new TextEncoder().encode(name), sum = crc(data);
    const head = (sig: number, extra: number) => { const b = new Uint8Array(extra + id.length), v = new DataView(b.buffer); v.setUint32(0, sig, true); return { b, v }; };
    const l = head(0x04034b50, 30);
    l.v.setUint16(4, 20, true); l.v.setUint16(6, 0x800, true); l.v.setUint16(12, 0x21, true); l.v.setUint32(14, sum, true); l.v.setUint32(18, data.length, true); l.v.setUint32(22, data.length, true); l.v.setUint16(26, id.length, true); l.b.set(id, 30);
    const c = head(0x02014b50, 46);
    c.v.setUint16(4, 20, true); c.v.setUint16(6, 20, true); c.v.setUint16(8, 0x800, true); c.v.setUint16(14, 0x21, true); c.v.setUint32(16, sum, true); c.v.setUint32(20, data.length, true); c.v.setUint32(24, data.length, true); c.v.setUint16(28, id.length, true); c.v.setUint32(42, at, true); c.b.set(id, 46);
    parts.push(l.b, data); central.push(c.b);
    at += l.b.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, size, true); v.setUint32(16, at, true);
  return new Blob([...parts, ...central, end] as Uint8Array<ArrayBuffer>[], { type: "application/zip" });
}
