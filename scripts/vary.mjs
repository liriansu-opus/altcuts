/**
 * Runs after `next build`. `/` is a page or Markdown, depending on Accept (see proxy.ts), and caches have to hear that
 * from both. Next.js replaces the Vary header of a page that was built ahead of time with its own, so the one in
 * next.config.ts only reaches the Markdown. Headers recorded with the page are added after that, so it goes there too.
 */
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../.next/server/app/index.meta", import.meta.url), meta = JSON.parse(readFileSync(file, "utf8"));
if (typeof meta.headers !== "object" || !meta.headers) throw new Error("Next.js records page headers some other way now. Find a new way to send `Vary: Accept` with the page at /.");
meta.headers.vary = "Accept";
writeFileSync(file, JSON.stringify(meta, null, 2));
