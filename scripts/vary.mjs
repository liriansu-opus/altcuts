/**
 * Runs after `next build`. `/` is a page or Markdown, depending on Accept (see proxy.ts), and caches have to hear that
 * from both. Next.js replaces the Vary header of a page that was built ahead of time with its own, so the one in
 * next.config.ts does not reach it. Headers recorded with the page are added after that, so it goes there too, next to
 * whatever is recorded already.
 */
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2] ?? new URL("../.next/server/app/index.meta", import.meta.url), meta = JSON.parse(readFileSync(file, "utf8")), { headers } = meta;
if (typeof headers !== "object" || !headers || Array.isArray(headers)) throw new Error("Next.js records page headers some other way now. Find a new way to send `Vary: Accept` with the page at /.");
const names = Object.keys(headers).filter((k) => k.toLowerCase() === "vary"), fields = names.flatMap((k) => String(headers[k]).split(",")).map((f) => f.trim()).filter(Boolean);
if (!fields.some((f) => f === "*" || f.toLowerCase() === "accept")) fields.push("Accept");
for (const k of names) delete headers[k];
headers.vary = fields.join(", ");
writeFileSync(file, JSON.stringify(meta, null, 2));
