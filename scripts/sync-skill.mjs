/**
 * skills/altcuts/SKILL.md is the only place the instructions are written. This copies it into a module, so the server
 * can send it without reading files. A test fails when the two differ.
 */
import { readFileSync, writeFileSync } from "node:fs";

const read = new URL("../skills/altcuts/SKILL.md", import.meta.url), write = new URL("../lib/mcp/skill.generated.ts", import.meta.url);
const text = readFileSync(read, "utf8");
writeFileSync(write, `// Made from skills/altcuts/SKILL.md by \`npm run skill\`. Do not edit.\nexport const SKILL = ${JSON.stringify(text)};\n`);
console.log(`${text.length} characters`);
