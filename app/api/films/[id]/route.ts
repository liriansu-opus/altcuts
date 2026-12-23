import { server } from "@/lib/mcp/server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const GET = async (req: Request, { params }: { params: Promise<{ id: string }> }) => server().film(req, (await params).id);
