/** How each client is pointed at the server at `home`. Small enough for the page to carry. */
export const connect = (home: string) => ({
  claude: `claude mcp add --transport http altcuts ${home}/api/mcp`,
  plugin: "/plugin install altcuts --marketplace liriansu-opus/altcuts",
  codex: `codex mcp add altcuts --url ${home}/api/mcp`,
  json: `{ "mcpServers": { "altcuts": { "url": "${home}/api/mcp" } } }`,
});
