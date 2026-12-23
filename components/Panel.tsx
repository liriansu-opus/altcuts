"use client";
import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { clock, signed } from "@/lib/cut/align.ts";
import { previewProposal, type Proposal } from "@/lib/cut/assemble.ts";
import { commentsOf, optionLabel, slotsOf } from "@/lib/cut/meta.ts";
import { gap } from "@/lib/cut/transcript.ts";
import type { Comment, Line } from "@/lib/cut/types.ts";
import { connect } from "@/lib/mcp/connect.ts";
import { labelOf, openComments, placeOf, room, useRoom, type Tab } from "@/lib/store.ts";
import { Icon } from "./icons.tsx";
import { useTick } from "./useTick.ts";

const TABS: [Tab, string][] = [["transcript", "Transcript"], ["proposals", "Proposals"], ["comments", "Comments"]];

/** The drawer. It stays for a moment after it closes, so it can be seen leaving. */
export const Panel = memo(function Panel() {
  const s = useRoom("g", "film", "drawer", "tab"), n = openComments(s.g).length, [here, setHere] = useState(s.drawer);
  useEffect(() => {
    if (s.drawer) { setHere(true); return; }
    const t = setTimeout(() => setHere(false), 260);
    return () => clearTimeout(t);
  }, [s.drawer]);
  if (!s.drawer && !here) return null;
  return (
    <aside className={`panel${s.drawer ? "" : " leaving"}`} inert={!s.drawer} data-testid="panel">
      <div className="tabs" role="tablist">
        {TABS.map(([id, name]) => <button key={id} role="tab" aria-selected={s.tab === id} onClick={() => room.set({ tab: id })}>{name}{id === "comments" && n > 0 && <span className="num">{n}</span>}</button>)}
        <button className="icon-btn" onClick={() => room.set({ drawer: false })} aria-label="Close" title="Esc"><Icon name="close" size={14} /></button>
      </div>
      <div className="panel-body" key={s.tab}>{s.tab === "transcript" ? <Transcript key={s.film} /> : s.tab === "proposals" ? <Proposals /> : <Comments />}</div>
    </aside>
  );
});

// ---- transcript ----
interface Entry { line: Line; live: boolean }

function Transcript() {
  const s = useRoom("g", "plan", "plans", "cuts", "live"), { g, plan, plans, cuts } = s;
  const groups = useMemo(() => slotsOf(g).map((slot) => {
    const live = plan.lines.filter((l) => l.slot === slot.switch), out: Entry[] = live.map((line) => ({ line, live: true })), said = new Set(plan.lines.map((l) => l.id));
    // Lines other cuts say here, so what this cut leaves out stays readable.
    for (const c of cuts) for (const line of plans.get(c.id)?.lines ?? []) {
      if (line.slot !== slot.switch || said.has(line.id)) continue;
      said.add(line.id);
      const before = plans.get(c.id)!.lines.filter((l) => l.slot === slot.switch && l.start < line.start).map((l) => l.id), i = out.findLastIndex((e) => before.includes(e.line.id));
      out.splice(i + 1, 0, { line, live: false });
    }
    return { slot, out };
  }), [g, plan, plans, cuts]);
  const tags = useMemo(() => {
    const m = new Map<string, { roll: string[]; notes: { c: Comment; n: number }[] }>(), get = (k: string) => m.get(k) ?? m.set(k, { roll: [], notes: [] }).get(k)!;
    for (const o of plan.overlays) if (o.event) get(o.event).roll.push(labelOf(o.meta, o.id));
    openComments(g).forEach((c, i) => { const at = placeOf(plan, c), k = at === null ? c.line : plan.lines.flatMap((l) => l.words).find((w) => w.start === at)?.event ?? c.line; if (k) get(k).notes.push({ c, n: i + 1 }); });
    return m;
  }, [g, plan]);

  const root = useRef<HTMLDivElement>(null), now = useRef<{ word: Element | null; line: Element | null }>({ word: null, line: null }), touched = useRef(0);
  const index = useMemo(() => plan.lines.flatMap((l, li) => (l.words.length ? l.words.map((w, wi) => ({ start: w.start, id: `${li}.${wi}`, line: li })) : [{ start: l.start, id: `${li}`, line: li }])), [plan]);
  useTick((t) => {
    let hit = index[0];
    for (const w of index) if (w.start <= t + 0.03) hit = w;
    if (!hit || !root.current) return;
    if (now.current.word?.getAttribute("data-w") === hit.id && now.current.word.isConnected) return;
    now.current.word?.classList.remove("now"); now.current.line?.classList.remove("now");
    const word = root.current.querySelector(`[data-w="${hit.id}"]`), line = root.current.querySelector(`[data-l="${hit.line}"]`);
    word?.classList.add("now"); line?.classList.add("now");
    if (line && line !== now.current.line && performance.now() - touched.current > 4000) {
      const box = root.current.parentElement!, r = line.getBoundingClientRect(), b = box.getBoundingClientRect();
      if (r.top < b.top + 40 || r.bottom > b.bottom - 60) box.scrollTo({ top: box.scrollTop + r.top - b.top - b.height * 0.35, behavior: "smooth" });
    }
    now.current = { word, line };
  });
  const text = plan.lines.some((l) => l.words.length);

  return (
    <div className="script" ref={root} onWheel={() => { touched.current = performance.now(); }}>
      {!text && plan.lines.length > 0 && (
        <div className="note-box"><p>These phrases were found by listening for pauses. Double-click one to give it a name.</p></div>
      )}
      {groups.map(({ slot, out }) => out.length > 0 && (
        <section key={slot.switch}>
          <h3>{slot.label}<span>{optionLabel(g, slot.switch, s.live[slot.switch])}</span></h3>
          {out.map(({ line, live }) => {
            const li = live ? plan.lines.indexOf(line) : -1, mine = tags.get(line.id);
            return live ? (
              <p key={`${line.asset}${line.id}${line.start}`} data-l={li}>
                {line.words.length ? line.words.map((w, wi) => { const t = tags.get(w.event); return (
                  <Fragment key={wi}><button className="word" data-w={`${li}.${wi}`} onClick={() => room.seek(w.start + 0.005)}>{w.text}</button>
                    {t?.roll.map((r) => <span className="roll" key={r} title="Picture anchored to this word">{r}</span>)}
                    {t?.notes.map(({ c, n }) => <button className="badge" key={c.id} title={c.text} onClick={() => room.set({ tab: "comments", focusComment: c.id })}>{n}</button>)}{gap(w.text, line.words[wi + 1]?.text)}</Fragment>); })
                  : <Phrase line={line} index={li} />}
                {mine?.notes.map(({ c, n }) => <button className="badge" key={c.id} title={c.text} onClick={() => room.set({ tab: "comments", focusComment: c.id })}>{n}</button>)}
              </p>
            ) : (
              <p key={`x${line.asset}${line.id}`} className="gone"><s>{line.text}</s><button className="link" onClick={() => room.bringBack(slot.switch, line.id)}>Bring back</button></p>
            );
          })}
        </section>
      ))}
    </div>
  );
}

/** A stretch between two pauses. It can carry any title its owner gives it. The title is for the film that was open when the field was. */
function Phrase({ line, index }: { line: Line; index: number }) {
  const [name, setName] = useState<string | null>(null), [film] = useState(() => room.state.film), save = () => { if (name !== null && name.trim() && name !== line.text) room.renameLine(line.asset, line.id, name, film); setName(null); };
  if (name !== null) return <form className="rename" onSubmit={(e) => { e.preventDefault(); save(); }}><input autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setName(null); } }} aria-label="Phrase title" data-testid="phrase-name" /></form>;
  return <><button className="word phrase" data-w={`${index}`} onClick={() => room.seek(line.start + 0.005)} onDoubleClick={() => setName(line.text)}>{line.text}<span className="num">{clock(line.start)}</span></button><button className="link rename-it" onClick={() => setName(line.text)} data-testid="rename-phrase">Rename</button></>;
}

// ---- proposals ----
function Proposals() {
  const s = useRoom("g", "proposals", "proposalFor", "proposalNote"), [intent, setIntent] = useState(""), [agent, setAgent] = useState(false);
  const comment = s.proposalFor ? commentsOf(s.g).find((c) => c.id === s.proposalFor) : null;
  return (
    <div className="proposals">
      <form onSubmit={(e) => { e.preventDefault(); room.propose(intent); }}>
        <textarea rows={2} value={intent} onChange={(e) => setIntent(e.target.value)} placeholder="What should the next cut try? Leave empty for three bets." data-testid="intent"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); room.propose(intent); } }} />
        <button type="submit" className="btn solid wide" data-testid="propose">Propose 3 Alternate Cuts</button>
        <p className="who">
          <span>Local Composer</span>
          <button type="button" className="link" onClick={() => setAgent(!agent)} aria-expanded={agent} data-testid="agent">Use Claude Code</button>
        </p>
      </form>
      {agent && <Agent />}
      {comment && <blockquote><b>{comment.author}</b>{comment.text}</blockquote>}
      {s.proposalNote && <p className="note-box">{s.proposalNote}</p>}
      {s.proposals.map((p) => <ProposalCard key={p.id} p={p} />)}
      {!s.proposals.length && !s.proposalNote && (
        <div className="empty"><p>A proposal is a bet, not an edit. You see what each one gambles on first, then decide which to build.</p><p>Building one adds new branches next to the old ones. Nothing you have is changed.</p></div>
      )}
    </div>
  );
}
const ProposalCard = memo(function ProposalCard({ p }: { p: Proposal }) {
  const s = useRoom("g", "applied", "cuts", "plans"), built = s.applied[p.id], cut = s.cuts.find((c) => c.id === built), making = built === "", base = s.plans.get(p.base), view = useMemo(() => { try { return previewProposal(s.g, p); } catch { return null; } }, [s.g, p]);
  if (!view) return null;
  return (
    <article className={`proposal${cut ? " done" : ""}`} aria-busy={making} data-testid="proposal">
      <h3>{p.title}<span className="num">{clock(view.duration)}{base && <em>{signed(view.duration - base.duration)}</em>}</span></h3>
      <p className="label">What this cut bets on</p>
      <p className="bet">{p.bet}</p>
      <ul>{view.parts.map((x, i) => <li key={i}><span>{x.slot}</span>{x.text}{x.isNew && <em>new</em>}</li>)}</ul>
      {cut ? <button className="btn wide" onClick={() => room.playCut(cut)}><Icon name="check" size={14} />On the shelf, play it</button>
        : making ? <button className="btn wide" disabled data-testid="creating">Creating</button>
        : <button className="btn wide" onClick={() => room.accept(p)} data-testid="create">Create Alternate Cut</button>}
    </article>
  );
});
/** Models do not run here. The person's own coding agent does the thinking, and this says how it gets in. */
function Agent() {
  return (
    <div className="agent" data-testid="agent-setup">
      <p>Your own Claude Code can cut the bundled film. There is no key to enter here. In a terminal:</p>
      <code>{connect(location.origin).claude}</code>
      <p>Then ask it: &ldquo;Use altcuts to make three different cuts of the film, and give me the link.&rdquo;</p>
    </div>
  );
}

// ---- comments ----
function Comments() {
  const s = useRoom("g", "focusComment"), all = commentsOf(s.g), open = all.filter((c) => !c.resolved), done = all.filter((c) => c.resolved), root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector(".thread.open")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [s.focusComment]);
  return (
    <div className="comments" ref={root}>
      {!all.length && <div className="empty"><p>Press C, then click anything in the picture.</p><p>A comment holds on to the word being said, so it finds its place in every cut that keeps the word.</p></div>}
      {open.map((c, i) => <Thread key={c.id} c={c} n={i + 1} />)}
      {done.length > 0 && <><h3 className="resolved">Resolved</h3>{done.map((c) => <Thread key={c.id} c={c} n={0} />)}</>}
    </div>
  );
}
const Thread = memo(function Thread({ c, n }: { c: Comment; n: number }) {
  const s = useRoom("plan", "cuts", "focusComment"), at = placeOf(s.plan, c), home = s.cuts.find((x) => x.id === c.cut);
  return (
    <article className={`thread${s.focusComment === c.id ? " open" : ""}${c.resolved ? " resolved" : ""}`} data-testid="thread">
      <button className="thread-main" onClick={() => room.jumpToComment(c)}>
        <i className="badge">{n || "✓"}</i>
        <span><b>{c.author}</b>{c.text}</span>
      </button>
      <p className="where"><span className="num">{at === null ? "Not in this cut" : clock(at)}</span>{c.quote && <span>{`on \u201c${c.quote.replace(/[.,]+$/, "")}\u201d`}</span>}{home && <span>from {home.name}</span>}<span className="num">x {Math.round(c.x * 100)} y {Math.round(c.y * 100)}</span></p>
      {!c.resolved && <div className="card-row"><button className="link strong" onClick={() => room.propose("", c)} data-testid="turn">Turn comment into 3 cut proposals</button><button className="link" onClick={() => room.resolveComment(c.id, true)}>Resolve</button></div>}
      {c.resolved && <div className="card-row"><button className="link" onClick={() => room.resolveComment(c.id, false)}>Reopen</button></div>}
    </article>
  );
});
