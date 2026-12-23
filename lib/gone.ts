/** What the two old model routes answer. This server calls no model and takes no key, whatever its environment holds. */
export const gone = () => Response.json(
  { error: "This route is gone. altcuts calls no model and takes no API key. Connect your own coding agent, such as Claude Code, to /api/mcp and let it cut the film.", mcp: "/api/mcp", guide: "/llms.txt" },
  { status: 410, headers: { "cache-control": "no-store" } },
);
