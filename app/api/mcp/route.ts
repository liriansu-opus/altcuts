import { server } from "@/lib/mcp/server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30; // the same as /api/films, so a host can serve both from one instance

const handle = (req: Request) => server().mcp(req);
export { handle as DELETE, handle as GET, handle as POST };
