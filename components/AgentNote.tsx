import type { CSSProperties } from "react";
import { SUMMARY, connect, siteAtBuild } from "@/lib/mcp/guide.ts";

/** Out of sight, but in the page: a reader that does not run scripts would otherwise find an empty room. */
const UNSEEN: CSSProperties = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap", border: 0 };

export function AgentNote() {
  const home = siteAtBuild(), c = connect(home);
  return (
    <aside aria-label="For coding agents" style={UNSEEN}>
      <h1>altcuts</h1>
      <p>{SUMMARY}</p>
      <h2>Connect your agent</h2>
      <ul>
        <li>MCP endpoint, no authentication: <code>{home}/api/mcp</code></li>
        <li>Claude Code, in a terminal: <code>{c.claude}</code></li>
        <li>Claude Code, with the skill, typed by the person: <code>{c.plugin}</code></li>
        <li>Codex: <code>{c.codex}</code></li>
        <li>Cursor and others: <code>{c.json}</code></li>
      </ul>
      <p>Then call create_film, give the person the editorUrl it returns, read the film with get_film, and add cuts with propose_cut. A new cut reaches an Editor tab that is in view in two or three seconds.</p>
      <p>Full guide: <a href="/llms.txt" tabIndex={-1}>{home}/llms.txt</a>. How to write a cut: <a href="/skill.md" tabIndex={-1}>{home}/skill.md</a>.</p>
    </aside>
  );
}
