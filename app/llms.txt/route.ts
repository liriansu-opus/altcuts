import { llmsTxt, siteAtBuild } from "@/lib/mcp/guide.ts";

export const dynamic = "force-static";
export const GET = () => new Response(llmsTxt(siteAtBuild()), { headers: { "content-type": "text/plain; charset=utf-8" } });
