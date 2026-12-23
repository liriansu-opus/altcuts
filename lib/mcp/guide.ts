/** Everything an agent can read about altcuts. The craft comes from SKILL.md, the rest is how to connect. */
import { SKILL } from "./skill.generated.ts";

export { SKILL };
/** SKILL.md without its front matter. Clients cut server instructions off at 4,096 characters, so it has to fit. */
export const INSTRUCTIONS = SKILL.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

export const SUMMARY = "altcuts keeps every version of a film in one .cut file. Your own coding agent makes the cuts over MCP, and this page plays them. There is no key to set up and nothing to sign in to.";

export const connect = (home: string) => ({
  claude: `claude mcp add --transport http altcuts ${home}/api/mcp`,
  plugin: "/plugin install altcuts --marketplace liriansu-opus/altcuts",
  codex: `codex mcp add altcuts --url ${home}/api/mcp`,
  json: `{ "mcpServers": { "altcuts": { "url": "${home}/api/mcp" } } }`,
});

export function llmsTxt(home: string) {
  const c = connect(home);
  return `# altcuts

> ${SUMMARY}

If someone gave you this link, they want you to cut a film with it. Connect the MCP server below, ask for their approval if your client needs it, and start with \`create_film\`.

## Connect

Endpoint: ${home}/api/mcp (Streamable HTTP, no authentication)

Claude Code, in a terminal, then start a new session:

\`\`\`sh
${c.claude}
\`\`\`

Claude Code, inside a session, with the skill included. The person types this one:

\`\`\`
${c.plugin}
\`\`\`

Codex:

\`\`\`sh
${c.codex}
\`\`\`

Cursor and other clients:

\`\`\`json
${c.json}
\`\`\`

## Then ask for a cut

"Use altcuts to make three different cuts of the film, and give me the link."

The answer holds an Editor link. Keep it open: each new cut appears and plays within about three seconds.

## Tools

- create_film: start a session from the bundled film. Returns a film id that can write, and a read-only Editor link.
- get_film: slots, options, every filmed line, and the cuts so far.
- propose_cut: add one cut. Nothing that exists is changed. Mistakes come back as a list of what to fix.
- check_cut: length, segments, transcript and warnings of one cut.
- get_cut_guide: how to write a good cut, the same text as skill.md.

## Good to know

- You bring the model. altcuts never calls one for these tools, and never asks for a key.
- No video is uploaded and no address is fetched. Films here are made from the bundled footage.
- Films are kept for up to seven days. A permalink holds the cut itself and does not expire.

## More

- [How to write a cut](${home}/skill.md): the full instructions, also a Claude Code skill
- [Source](https://github.com/liriansu-opus/altcuts): MIT
- [The .cut format](https://github.com/internetvin/cutfile): SQLite, by internetvin
`;
}

/** The address for pages that are built ahead of time. */
export const siteAtBuild = (env: Record<string, string | undefined> = process.env) => {
  try { if (env.NEXT_PUBLIC_SITE_URL) return new URL(env.NEXT_PUBLIC_SITE_URL).origin; } catch { /* not an address */ }
  return env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "https://altcuts.vercel.app";
};
