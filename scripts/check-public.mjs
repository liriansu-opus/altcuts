/**
 * Fails when something private is about to become public: key-shaped strings,
 * home directory paths, or any word listed in ALTCUTS_PRIVATE_WORDS
 * (comma separated, never committed). Reads every tracked or trackable file,
 * binaries included, plus the whole commit history. The name of the branch is
 * published too, so it may hold none of those, and no ticket number either.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const home = ["Users", "home"].map((d) => `/${d}/[a-z][\\w.-]+/`);
const keys = ["s" + "k-[A-Za-z0-9]", "AI" + "za[A-Za-z0-9]", "gh" + "[pousr]_[A-Za-z0-9]{20}", "-----BEGIN [A-Z ]*PRIVATE"];
const words = (process.env.ALTCUTS_PRIVATE_WORDS ?? "").split(",").map((w) => w.trim()).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const re = new RegExp([...home, ...keys, ...words].join("|"), "gi");

let hits = 0;
const scan = (name, text) => {
  text.split(/\r?\n/).forEach((line, i) => {
    for (const m of line.matchAll(re)) { hits++; console.log(`${name}:${i + 1}: ${line.slice(Math.max(0, m.index - 30), m.index + 50).replace(/[^\x20-\x7e]/g, ".")}`); }
  });
};
// In binaries only printable runs count, so compressed noise cannot raise a false alarm.
const printable = (buf) => (buf.includes(0) ? (buf.toString("latin1").match(/[\x20-\x7e]{7,}/g) ?? []).join("\n") : buf.toString("utf8"));

const files = git("ls-files", "-co", "--exclude-standard", "-z").split("\0").filter(Boolean);
for (const f of files) { scan("(path)", f); scan(f, printable(readFileSync(f)).replace(/"integrity": "[^"]+"/g, "")); }
scan("(git log)", git("log", "--branches", "--tags", "--format=%an <%ae>%n%B"));

// Where this branch is about to go: its own name, where it pushes to, and what a build server calls it.
const ask = (...a) => { try { return git(...a).trim(); } catch { return ""; } };
const branch = ask("symbolic-ref", "--short", "-q", "HEAD");
const names = new Set([branch, branch && ask("for-each-ref", "--format=%(push:short)", `refs/heads/${branch}`), process.env.GITHUB_HEAD_REF, process.env.GITHUB_REF_NAME, process.env.VERCEL_GIT_COMMIT_REF].filter(Boolean));
const ticket = /(?:item|issue|ticket|task|bug|story)s?[-_#]?\d+|(?:^|[/_-])[a-z]{2,6}-\d{2,}(?![\d.])/i;
for (const name of names) {
  scan("(branch)", name);
  const m = ticket.exec(name);
  if (m) { hits++; console.log(`(branch) ${name}: "${m[0]}" looks like a ticket number. Rename the branch before you push it.`); }
}
console.log(`${files.length} files, ${names.size} branch names and ${git("rev-list", "--branches", "--tags", "--count").trim()} commits scanned, ${hits} hits, ${words.length} private words.`);
process.exit(hits ? 1 : 0);
