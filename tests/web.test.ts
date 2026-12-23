import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as propose from "../app/api/propose/route.ts";
import * as transcribe from "../app/api/transcribe/route.ts";
import * as markdown from "../app/index.md/route.ts";
import { wantsMarkdown } from "../lib/accept.ts";
import { diagnoseProposal } from "../lib/cut/assemble.ts";
import { INSTRUCTIONS, SKILL, connect, llmsTxt } from "../lib/mcp/guide.ts";
import { FileDriver } from "../lib/mcp/store.ts";
import { agent, request, type Answer } from "./helpers/agent.ts";
import { read, root, scratch, withFilm } from "./helpers/films.ts";

const place = scratch();

test("the two old model routes are gone: no key is read and nothing is sent, whatever the environment holds", async () => {
  const real = globalThis.fetch, before = process.env, touched: string[] = [];
  let sent = 0;
  globalThis.fetch = (async () => { sent++; return new Response("{}"); }) as typeof fetch;
  process.env = new Proxy({ ...before, OPENAI_API_KEY: "placeholder", ANTHROPIC_API_KEY: "placeholder", OPENAI_BASE_URL: "http://127.0.0.1:9/v1" }, { get: (env, k: string) => { touched.push(k); return (env as Record<string, string | undefined>)[k]; } });
  try {
    for (const route of [propose, transcribe]) for (const [method, answer] of [["GET", route.GET], ["POST", route.POST]] as const) {
      const res = await (answer as (r: Request) => Response)(new Request("http://localhost:3000/", { method, headers: { "x-model-key": "placeholder", authorization: "Bearer placeholder" }, ...(method === "POST" ? { body: '{"intent":"shorter"}' } : {}) }));
      const body = (await res.json()) as Answer;
      assert.deepEqual([res.status, res.headers.get("cache-control"), body.mcp], [410, "no-store", "/api/mcp"]);
      assert.match(body.error, /no API key.*Claude Code/);
    }
  } finally { globalThis.fetch = real; process.env = before; }
  assert.equal(sent, 0);
  assert.deepEqual(touched.filter((k) => /KEY|MODEL|BASE|TOKEN/.test(k)), []);
});

test("Markdown is served to whoever asks for it by name, at the weight they give it", () => {
  for (const yes of ["text/markdown", "TEXT/MARKDOWN", "text/markdown;q=0.5", "text/markdown, text/html;q=0.9", "text/html;q=0.9, text/markdown", "text/html, text/markdown", "text/markdown, */*", "text/markdown; charset=utf-8", "text/markdown ; Q=0.8 , text/html;q=0.3", "text/plain, text/markdown;q=1.000"]) assert.equal(wantsMarkdown(yes), true, yes);
  for (const no of [null, "", "*/*", "text/*", "text/html", "text/markdown;q=0", "text/markdown;q=0.0", "text/markdown;q=0, */*", "text/markdownx", "xtext/markdown", "text/x-markdown", "application/text/markdown", "text/html, text/markdown;q=0.5", "text/markdown;q=0.5, text/html", "text/markdown;q=0.2, */*;q=0.8", "text/markdown;q=2", "text/markdown;q=nope", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"]) assert.equal(wantsMarkdown(no), false, String(no));
});

test("the Markdown names what a cache needs by itself, and the page gets it next to what is recorded already", () => {
  const { headers } = markdown.GET();
  assert.deepEqual([headers.get("content-type"), headers.get("vary"), headers.get("cache-control")], ["text/markdown; charset=utf-8", "Accept", "public, max-age=0, must-revalidate"]);
  const dir = place(), file = `${dir}/index.meta`, script = fileURLToPath(new URL("scripts/vary.mjs", root));
  mkdirSync(dir);
  const after = (meta: unknown) => { writeFileSync(file, JSON.stringify(meta)); const { status } = spawnSync(process.execPath, [script, file]); return status ? null : (JSON.parse(readFileSync(file, "utf8")) as Answer); };
  for (const [had, want] of [[{}, "Accept"], [{ vary: "RSC, Next-Url" }, "RSC, Next-Url, Accept"], [{ Vary: "RSC", vary: "accept" }, "RSC, accept"], [{ vary: "Accept-Encoding" }, "Accept-Encoding, Accept"], [{ vary: "*" }, "*"]] as const) {
    const once = after({ headers: { "x-other": "1", ...had }, postponed: 1 });
    assert.deepEqual(once, { headers: { "x-other": "1", vary: want }, postponed: 1 });
    assert.deepEqual(after(once), once, "twice changes nothing more");
  }
  for (const odd of [{}, { headers: null }, { headers: [] }]) assert.equal(after(odd), null, "a build that records headers some other way stops here");
});

test("a branch with a ticket number in its name does not get out", () => {
  const at = place(), env = { PATH: process.env.PATH, HOME: at, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", NODE_ENV: "test" as const }, git = (...a: string[]) => execFileSync("git", a, { cwd: at, env, stdio: "pipe" });
  mkdirSync(at);
  copyFileSync(new URL("scripts/check-public.mjs", root), `${at}/check.mjs`);
  git("init", "-q", "-b", "main"); git("add", "."); git("-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "-qm", "one");
  const check = (more = {}) => { const r = spawnSync(process.execPath, ["check.mjs"], { cwd: at, env: { ...env, ...more }, encoding: "utf8" }); return [r.status, r.stdout] as const; };
  const on = (name: string) => { git("checkout", "-q", "-B", name); return check(); };
  for (const ok of ["main", "feat/cloud-mcp-editor", "release/2.0", "fix/utf-8.1-names", "feat/h264-export"]) assert.equal(on(ok)[0], 0, `${ok}: ${check()[1]}`);
  for (const no of ["me/item42-cloud", "Item-42", "fix/issue_7", "ticket42", "me/abc-123-title", "ABC-123"]) { const [status, out] = on(no); assert.equal(status, 1, no); assert.match(out, /looks like a ticket number/); }
  git("checkout", "-q", "main");
  assert.equal(check({ GITHUB_HEAD_REF: "me/item42-x" })[0], 1, "a build server checks out a commit, and says the name elsewhere");
  assert.equal(check({ VERCEL_GIT_COMMIT_REF: "me/item42-x" })[0], 1);
  assert.equal(check({ ALTCUTS_PRIVATE_WORDS: "secretname" })[0], 0);
  git("checkout", "-q", "-B", "feat/secretname");
  assert.equal(check({ ALTCUTS_PRIVATE_WORDS: "secretname" })[0], 1);
});

test("the skill is written once: file, module, instructions and pages agree", async () => {
  const file = read("skills/altcuts/SKILL.md").toString();
  assert.equal(SKILL, file, "run `npm run skill`");
  assert.ok(file.endsWith(`${INSTRUCTIONS}\n`));
  assert.ok(INSTRUCTIONS.length <= 4096, String(INSTRUCTIONS.length));
  assert.match(file, /^---\nname: altcuts\ndescription: .{40,1000}\n---\n/);
  const example = JSON.parse(/`(\{"switch": "sw_hook", "build".*\})`/.exec(INSTRUCTIONS)![1]);
  await withFilm((doc) => assert.deepEqual(diagnoseProposal(doc.graph(), { title: "T", bet: "b", changes: [example, { switch: "sw_proof", use: "gpt" }] }, "ai", "opus").problems, []));
  // The limits it states are the limits the tool has.
  const { tools } = ((await (await agent(new FileDriver(place())).mcp(request("tools/list"))).json()) as Answer).result, { properties: p } = tools.find((t: Answer) => t.name === "propose_cut").inputSchema, { label, note, lines } = p.changes.items.properties.build.properties;
  assert.ok(INSTRUCTIONS.includes(`\`title\` ${p.title.maxLength}, \`bet\` ${p.bet.maxLength}, \`label\` ${label.maxLength}, \`note\` ${note.maxLength}.`));
  assert.deepEqual([p.changes.minItems, p.changes.maxItems, lines.minItems, lines.maxItems], [1, 4, 1, 12]);
  assert.ok(INSTRUCTIONS.includes("One to four changes") && INSTRUCTIONS.includes("one to twelve lines"));

  const guide = llmsTxt("https://altcuts.vercel.app"), mcp = JSON.parse(read(".mcp.json").toString()), plugin = JSON.parse(read(".claude-plugin/plugin.json").toString()), market = JSON.parse(read(".claude-plugin/marketplace.json").toString());
  for (const tool of ["create_film", "get_film", "propose_cut", "check_cut", "get_cut_guide"]) assert.ok(guide.includes(tool), tool);
  assert.ok(guide.includes(`claude mcp add --transport http altcuts ${mcp.mcpServers.altcuts.url}`));
  const readme = read("README.md").toString();
  for (const line of Object.values(connect("https://altcuts.vercel.app")).slice(0, 3)) assert.ok(readme.includes(line) && guide.includes(line), line);
  assert.deepEqual([plugin.name, market.plugins[0].name, market.plugins[0].source], ["altcuts", "altcuts", "./"]);
});

test("no model key is asked for anywhere a person sets this up", () => {
  const env = read(".env.example").toString();
  assert.ok(!/ANTHROPIC|OPENAI|_API_KEY/.test(env));
  for (const line of env.split("\n").filter((l) => /^[A-Z]/.test(l))) assert.match(line, /^\w+=$/);
  for (const file of ["README.md", "SAMPLES.md", ...readdirSync(new URL("scripts", root)).filter((f) => f.endsWith(".mjs")).map((f) => `scripts/${f}`)]) assert.doesNotMatch(read(file).toString(), /OPENAI_|ANTHROPIC_|AI Settings|api\.openai\.com|api\.anthropic\.com/, file);
});
