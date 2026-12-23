import { llmsTxt, siteAtBuild } from "@/lib/mcp/guide.ts";

/** What `/` answers when a reader asks for Markdown. See the rewrite in next.config.ts. */
export const dynamic = "force-static";
export const GET = () => new Response(llmsTxt(siteAtBuild()), { headers: { "content-type": "text/markdown; charset=utf-8" } });
