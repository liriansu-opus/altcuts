import { llmsTxt, siteAtBuild } from "../../lib/mcp/guide.ts";

/**
 * What `/` answers when a reader asks for Markdown. See proxy.ts. The headers a cache needs are named here and not only
 * in next.config.ts: a server that listens on one address reaches this route by a request of its own, and then the
 * rules for `/` are not applied to the answer.
 */
export const dynamic = "force-static";
export const GET = () => new Response(llmsTxt(siteAtBuild()), { headers: { "content-type": "text/markdown; charset=utf-8", vary: "Accept", "cache-control": "public, max-age=0, must-revalidate" } });
