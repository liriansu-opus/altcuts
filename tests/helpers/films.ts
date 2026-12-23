/** The bundled film for tests, and a count of every film that is open. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import initSqlJs from "sql.js";
import { CutDoc } from "../../lib/cut/doc.ts";

export const SQL = await initSqlJs();
const Real = SQL.Database;
/** Films that are open right now, on both sides of the network. sql.js hands out one engine per process, so this sees all of them. */
export const open = new Set<object>();
SQL.Database = class extends Real {
  constructor(data?: ArrayLike<number> | null) { super(data); open.add(this); }
  close() { super.close(); open.delete(this); }
} as typeof Real;

export const root = new URL("../../", import.meta.url), read = (p: string) => readFileSync(new URL(p, root));
export const film = new Uint8Array(read("public/samples/default/film.cut"));
/** Open a film for one job, and close it. The bundled one by default. */
export async function withFilm<T>(job: (doc: CutDoc) => T | Promise<T>, bytes: Uint8Array = film): Promise<T> {
  const doc = CutDoc.open(SQL, bytes);
  try { return await job(doc); } finally { doc.close(); }
}
/** A directory of its own for each test file. */
export function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "altcuts-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  return () => join(dir, String(n++));
}
