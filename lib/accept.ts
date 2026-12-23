/**
 * Whether a reader would rather have Markdown than the page, from its Accept header (RFC 9110, section 12.5.1).
 * Markdown has to be asked for by name: a browser that takes anything gets the page.
 */
export function wantsMarkdown(accept: string | null): boolean {
  const asked = new Map<string, number>();
  for (const part of (accept ?? "").toLowerCase().split(",")) {
    const [type, ...params] = part.split(";").map((s) => s.trim()), weight = params.find((p) => /^q\s*=/.test(p))?.replace(/^q\s*=\s*/, "");
    const q = weight === undefined ? 1 : /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(weight) ? Number(weight) : 0;
    if (type) asked.set(type, Math.max(q, asked.get(type) ?? 0));
  }
  const page = asked.get("text/html") ?? asked.get("text/*") ?? asked.get("*/*") ?? 0, markdown = asked.get("text/markdown") ?? 0;
  return markdown > 0 && markdown >= page;
}
