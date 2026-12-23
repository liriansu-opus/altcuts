/** A coding agent, as far as the server can tell. */
import { makeServer } from "../../lib/mcp/server.ts";
import { newLimits } from "../../lib/mcp/guard.ts";
import type { Driver } from "../../lib/mcp/store.ts";

export type Answer = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
export const request = (method: string, params: object = {}, headers: Record<string, string> = {}) => new Request("http://localhost:3000/api/mcp", {
  method: "POST", headers: { host: "localhost:3000", accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...("name" in params ? { "mcp-name": String(params.name) } : {}), ...headers },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
});
export function agent(store: Driver, limits = newLimits(), env: Record<string, string | undefined> = {}) {
  const server = makeServer(() => store, limits, env);
  const call = async (name: string, args: object = {}): Promise<Answer> => {
    const res = await server.mcp(request("tools/call", { name, arguments: args })), { result } = (await res.json()) as Answer, text = result.content[0].text;
    return { failed: !!result.isError, ...(text.startsWith("{") ? JSON.parse(text) : { text }) };
  };
  const films = (id: string, tag?: string) => server.film(new Request(`http://localhost:3000/api/films/${id}`, { headers: tag ? { "if-none-match": tag } : {} }), id);
  return { ...server, call, films, store };
}
export const answerFirst = (title: string, key = "gpt") => ({ title, bet: "The last line makes people stay.", changes: [{ switch: "sw_hook", build: { label: "Answer first", note: "Opens on the end.", lines: [{ sound: "end_slam", line: "deleted" }, { sound: "hook_cold", line: "survived" }] } }, { switch: "sw_proof", use: key }] });
