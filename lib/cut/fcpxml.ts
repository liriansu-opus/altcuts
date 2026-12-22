/** Final Cut Pro XML 1.10, which Final Cut Pro, DaVinci Resolve and Premiere (via converters) can open. */
import { KEY, commentsOf } from "./meta.ts";
import { add, cmp, div, r, sec, sub, type R } from "./rational.ts";
import type { Graph, Plan, Segment } from "./types.ts";

const esc = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const time = (t: R) => (t[0] === 0 ? "0s" : t[1] === 1 ? `${t[0]}s` : `${t[0]}/${t[1]}s`);

export function toFcpxml(g: Graph, plan: Plan, name: string, mediaBase = "./") {
  const { width: w, height: h, fps } = g.film, ids = new Map<string, string>(), assets: string[] = [];
  const known = w === 1280 && h === 720 ? "720" : w === 1920 && h === 1080 ? "1080" : null, whole = fps[1] === 1;
  // Media times must sit on frame boundaries, so sound-only assets are rounded to the film's frame grid.
  const snap = (x: number) => r(Math.round((x * fps[0]) / fps[1]) * fps[1], fps[0]);
  const use = (asset: string) => {
    if (ids.has(asset)) return ids.get(asset)!;
    const a = g.assets.get(asset)!, id = `r${ids.size + 2}`, video = a.kind !== "audio", audio = a.kind === "av" || a.kind === "audio";
    ids.set(asset, id);
    const attrs = [`id="${id}"`, `name="${esc(String(a.meta[KEY.label] ?? a.id))}"`, `start="0s"`, `duration="${time(snap(a.duration ? sec(a.duration) : plan.duration))}"`, ...(video ? [`hasVideo="1"`, `format="r1"`] : []), ...(audio ? [`hasAudio="1"`, `audioSources="1"`, `audioChannels="2"`, `audioRate="${g.film.sampleRate}"`] : [])];
    assets.push(`    <asset ${attrs.join(" ")}>\n      <media-rep kind="original-media" src="${esc(mediaBase + encodeURI(a.uri ?? a.id))}"/>\n    </asset>`);
    return id;
  };
  const label = (a: string) => esc(String(g.assets.get(a)?.meta[KEY.label] ?? a));
  const inside = (s: Segment, t: R) => cmp(t, s.startR) >= 0 && cmp(t, add(s.startR, s.durationR)) < 0;
  const comments = commentsOf(g);

  const spine = plan.segments.map((s) => {
    const main = s.picture ?? s.sound;
    if (!main) return `            <gap name="Gap" offset="${time(s.startR)}" start="0s" duration="${time(s.durationR)}"/>`;
    const from = snap(main.in), kids: string[] = [], local = (t: R) => add(from, sub(t, s.startR));
    if (s.sound && s.picture && s.sound.asset !== s.picture.asset) kids.push(`<asset-clip ref="${use(s.sound.asset)}" lane="-1" offset="${time(from)}" name="${label(s.sound.asset)}" start="${time(snap(s.sound.in))}" duration="${time(s.durationR)}" audioRole="dialogue"/>`);
    for (const o of plan.overlays) {
      const at = snap(sec(o.startR)), n = o.leaves[0];
      if (!inside(s, at) || !n) continue;
      if (n.kind === "media" && n.asset) kids.push(`<asset-clip ref="${use(n.asset)}" lane="${o.layer >= 20 ? 2 : 1}" offset="${time(local(at))}" name="${esc(String(o.meta[KEY.label] ?? o.id))}" start="${time(snap(n.in ? sec(n.in) : 0))}" duration="${time(snap(sec(o.durationR)))}" videoRole="B-roll"/>`);
    }
    // Markers must come after clips in the FCPXML DTD.
    for (const o of plan.overlays) if (o.leaves[0]?.kind === "code" && inside(s, snap(sec(o.startR)))) kids.push(`<marker start="${time(local(snap(sec(o.startR))))}" duration="${time(div([1, 1], fps))}" value="${esc(`Live graphic: ${String(o.meta[KEY.label] ?? o.id)}`)}"/>`);
    for (const c of comments) {
      const word = c.event && plan.lines.flatMap((l) => l.words).find((x) => x.event === c.event);
      if (word && inside(s, snap(word.start))) kids.push(`<marker start="${time(local(snap(word.start)))}" duration="${time(div([1, 1], fps))}" value="${esc(c.text)}" note="${esc(c.author)}"/>`);
    }
    const attrs = `ref="${use(main.asset)}" offset="${time(s.startR)}" name="${label(main.asset)}" start="${time(from)}" duration="${time(s.durationR)}" format="r1" tcFormat="NDF"`;
    return kids.length ? `            <asset-clip ${attrs}>\n${kids.map((k) => `              ${k}`).join("\n")}\n            </asset-clip>` : `            <asset-clip ${attrs}/>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1"${known && whole ? ` name="FFVideoFormat${known}p${fps[0]}"` : ""} frameDuration="${time(div([1, 1], fps))}" width="${w}" height="${h}" colorSpace="1-1-1 (Rec. 709)"/>
${assets.join("\n")}
  </resources>
  <library>
    <event name="${esc(String(g.film.meta.title ?? "cutroom"))}">
      <project name="${esc(name)}">
        <sequence format="r1" duration="${time(plan.durationR)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
${spine.join("\n")}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}
