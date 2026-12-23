import { NextResponse, type NextRequest } from "next/server.js";
import { wantsMarkdown } from "./lib/accept.ts";

/** An agent that asks for Markdown gets the guide instead of the room, at the same address. Only `/` comes through here. */
export function proxy(req: NextRequest) {
  return wantsMarkdown(req.headers.get("accept")) ? NextResponse.rewrite(new URL("/index.md", req.url)) : NextResponse.next();
}
export const config = { matcher: "/" };
