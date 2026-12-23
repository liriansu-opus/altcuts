import { SKILL } from "@/lib/mcp/guide.ts";

export const dynamic = "force-static";
export const GET = () => new Response(SKILL, { headers: { "content-type": "text/markdown; charset=utf-8" } });
