/**
 * Every control of the stage, the audition grid, the drawer and the menus, and what has to be
 * visible after it is used. Each group is one round that ends where it began, so it can repeat.
 *
 * `t.click`, `t.key` and `t.hover` measure how soon a press is answered. `t.check`, `t.got` and `t.nothing` then
 * find out whether it did what it said. The two are reported apart. `t.do` only gets things ready.
 */

// ---- signals: which element to look at, and what must be true of it ----
const pressed = (look) => ({ what: `${look} is pressed`, look, ok: (el) => el?.getAttribute("aria-pressed") === "true" });
const released = (look) => ({ what: `${look} is not pressed`, look, ok: (el) => el?.getAttribute("aria-pressed") === "false" });
const selected = (look) => ({ what: `${look} is selected`, look, ok: (el) => el?.getAttribute("aria-selected") === "true" });
const shown = (look, what = `${look} appears`) => ({ what, look, ok: (el) => !!el });
/** The drawer stays for a moment while it leaves, and is inert by then. */
const opened = (look) => ({ what: "the drawer slides in", look, ok: (el) => !!el && !el.inert });
const gone = (look, what = `${look} leaves`) => ({ what, look, ok: (el) => !el || el.inert });
const says = (look, words) => ({ what: `${look} says ${words}`, look, arg: words, ok: (el, was, words) => new RegExp(words, "i").test(`${el?.getAttribute("aria-label") ?? ""} ${el?.textContent ?? ""}`) });
const playing = (on, box) => ({ what: `icon turns to ${on ? "pause" : "play"}`, look: `${box} .round`, arg: on ? "Pause" : "Play", ok: (el, was, name) => el?.getAttribute("aria-label") === name });
const muted = (on) => ({ what: `icon turns to ${on ? "muted" : "sound"}`, look: "[data-testid=sound]", arg: on ? "Turn sound on" : "Mute", ok: (el, was, name) => el?.getAttribute("aria-label") === name });
/** Time moves by itself while the film plays, so a jump has to land where it was sent. */
const jumped = (share, box = ".controls") => ({ what: `clock reads ${share * 100}% of the film`, look: `${box} .time > span`, arg: share, ok: (el, was, share, t) => { const all = t.length() || t.all(".cell-name .num").reduce((m, n) => Math.max(m, parseFloat(n.textContent)), 0), to = share * all; return Math.abs(t.clock() - to) < 0.9 && Math.abs(was.clock - to) > 2; } });
const moved = { what: "clock moves to another line", look: ".controls .time > span", ok: (el, was, _, t) => Math.abs(t.clock() - was.clock) >= 0.09 };
const wider = (more) => ({ what: `map gets ${more ? "wider" : "narrower"}`, look: ".map-pane svg", arg: more, ok: (el, was, more) => { const w = Number(el.getAttribute("width")), box = el.closest(".map-pane").clientWidth; return more ? w > box + 2 : w <= box + 2; } });
const job = (words) => ({ ...says("[data-testid=job]", words), what: `progress note appears: ${words}` });
const fresh = (look, what) => ({ what, look, fresh: true, ok: (el, was) => !!el && el !== was.el });

const CUTS = ["Opus 5.6", "GPT 6.3 Astra", "Gemini Neon"];
const pill = (n) => `[data-testid=cut-${n}]`;
const id = (name) => `[data-testid=${name}]`;
const tab = (n) => `.panel .tabs [role=tab]:nth-child(${n})`;
const view = (n) => `.top .seg button:nth-child(${n})`;
const SOUND = id("sound"), STAGE = ".stage .controls", GRID = ".grid .mixer", MENU = ".menu", DRAWER = id("panel"), ROUND = ".controls .round";
const LEAVE = { settle: 320 };

/** Back to the film as it ships, not timed. */
const bundled = async (t) => {
  await t.do.click(id("more"));
  if (await t.read((p) => p.tools.find("[data-testid=reset]").disabled)) { await t.do.key("Escape"); return; } // it is that film already
  await t.do.click(id("reset"));
  await t.until("the film is back", (p) => !p.tools.find(".boot-bar") && /Back to the bundled/.test(p.tools.find("[data-testid=notice]")?.textContent ?? ""));
  await t.pause(300);
};

/** Which cut plays, by the button that is lit, and how many there are. */
const shelf = (p, want) => {
  const all = p.tools.all("[data-testid^=cut-]"), on = all.filter((x) => x.ariaPressed === "true"), seen = { cuts: all.length, on: on.map((x) => `${x.dataset.testid} ${x.querySelector("b").textContent}`) };
  return (all.length === want.cuts && on.length === 1 && on[0].dataset.testid === `cut-${want.on}` && new RegExp(want.name).test(on[0].textContent) && (!want.bar || p.tools.find(want.bar)?.ariaPressed === "true") && (!want.saved || p.tools.find(".app").dataset.saved === want.saved)) || seen;
};
/** The option of the first slot that a cut plays. */
const firstBar = (p) => p.tools.all(".bar").find((b) => b.ariaPressed === "true").dataset.testid;

/**
 * Why the grid keeps its answers short, and that it still does. Two videos that play on the page are enough for the browser
 * to slow all of it down, but not every time, so the presses alone could miss it if they came back.
 */
const calm = (p) => {
  const cells = p.tools.all(".cell"), videos = p.tools.all(".grid video"), seen = { cells: cells.length, playing: videos.filter((v) => !v.paused).length, onThePage: videos.filter((v) => getComputedStyle(v).visibility === "visible").length, pictured: cells.filter(p.tools.pictured).length };
  return (seen.cells === 3 && seen.playing >= 2 && !seen.onThePage && seen.pictured === 3) || seen;
};

export const groups = [
  { name: "Stage, paused", round: async (t) => {
    await t.play(false);
    for (const n of [2, 3, 1]) await t.click(`Cut ${n}, ${CUTS[n - 1]} (paused)`, pill(n), pressed(pill(n)));
    for (const n of [2, 3, 1]) await t.key(`Key ${n} (paused)`, String(n), pressed(pill(n)));
    await t.do.click(".screen .scrub", [0.4, 0.5]);
    await t.click("Timeline, jump ahead (paused)", ".screen .scrub", jumped(0.7), { at: [0.7, 0.5] });
    await t.click("Timeline, jump back (paused)", ".screen .scrub", jumped(0.2), { at: [0.2, 0.5] });
    await t.key("Key →, next line", "ArrowRight", moved);
    await t.key("Key ←, previous line", "ArrowLeft", moved);
  } },
  { name: "Stage, playing", round: async (t) => {
    await t.play(true);
    for (const n of [2, 3, 1]) await t.click(`Cut ${n}, ${CUTS[n - 1]} (playing)`, pill(n), pressed(pill(n)));
    for (const n of [2, 3, 1]) await t.key(`Key ${n} (playing)`, String(n), pressed(pill(n)));
    await t.do.click(".screen .scrub", [0.4, 0.5]);
    await t.click("Timeline, jump ahead (playing)", ".screen .scrub", jumped(0.7), { at: [0.7, 0.5] });
    await t.click("Timeline, jump back (playing)", ".screen .scrub", jumped(0.2), { at: [0.2, 0.5] });
    await t.click("Pause button", ROUND, playing(false, ".controls"));
    await t.click("Play button", ROUND, playing(true, ".controls"));
    await t.key("Key Space, pause", "Space", playing(false, ".controls"));
    await t.key("Key Space, play", "Space", playing(true, ".controls"));
    await t.click("Picture, click to pause", id("screen"), playing(false, ".controls"), { at: [0.3, 0.4] });
    await t.click("Picture, click to play", id("screen"), playing(true, ".controls"), { at: [0.3, 0.4] });
    await t.click("Mute button", SOUND, muted(true));
    await t.click("Unmute button", SOUND, muted(false));
    await t.key("Key M, mute", "m", muted(true));
    await t.key("Key M, unmute", "m", muted(false));
  } },
  { name: "Cut map", round: async (t) => {
    await t.play(false);
    const bars = await t.read((p) => { const col = p.tools.all(".bar"), sw = col[0].dataset.testid.split("-")[1], own = col.filter((b) => b.dataset.testid.split("-")[1] === sw), last = col.at(-1).dataset.testid.split("-")[1], end = col.filter((b) => b.dataset.testid.split("-")[1] === last); return { on: own.find((b) => b.ariaPressed === "true").dataset.testid, off: own.filter((b) => b.ariaPressed !== "true").map((b) => b.dataset.testid), end: end.find((b) => b.ariaPressed !== "true").dataset.testid, endOn: end.find((b) => b.ariaPressed === "true").dataset.testid }; });
    await t.click("Branch, first slot", id(bars.off[0]), pressed(id(bars.off[0])));
    await t.click("Branch, back to the first", id(bars.on), pressed(id(bars.on)));
    await t.click("Branch, last slot", id(bars.end), pressed(id(bars.end)));
    await t.click("Live branch, jump inside it", id(bars.end), moved, { at: [0.8, 0.5] });
    await t.do.click(id(bars.endOn));
    await t.do.key("3");
    const lanes = await t.read((p) => p.tools.all(".lane").length);
    // The number itself is already bright under the pointer, so the button of its cut is what has to answer.
    if (lanes === 3) for (let n = 1; n <= 3; n++) await t.click(`Lane number ${n}`, `.lane:nth-of-type(${n}) rect`, pressed(pill(n)));
    await t.do.key("1");
    await t.click("Map, zoom in", id("zoom-in"), wider(true));
    await t.click("Map, zoom out", "[aria-label='Zoom out']", wider(false));
    // Verdicts live on a card that opens when the pointer rests on a branch.
    const bar = id(bars.off[1] ?? bars.off[0]), card = id("branch-card"), slot = bars.off[0].split("-")[1];
    await t.do.hover(bar, card);
    await t.click("Verdict, Fire", id("fire"), pressed(id("fire")));
    await t.click("Verdict, Keep", id("keep"), pressed(id("keep")));
    await t.click("Verdict, clear", id("keep"), released(id("keep")));
    await t.do.hover(bar, card); // the card has just become shorter, so the pointer may have slipped off it
    await t.click("Verdict, Kill asks first", id("kill"), shown(id("why"), "the reason field appears"));
    await t.click("Verdict, Kill it", ".branch-card .why button", gone(bar, "the branch leaves the map"));
    await t.click("Killed branches, open", id(`tray-${slot}`), shown(".axis .card"));
    await t.click("Killed branch, bring back", ".axis .card .link", shown(bar, "the branch is on the map again"));
  } },
  { name: "Views and grid", round: async (t) => {
    await t.play(true);
    await t.click("Grid tab", view(2), shown(GRID, "the grid is on screen"));
    await t.click("Stage tab", view(1), shown(STAGE, "the stage is on screen"));
    await t.key("Key G, grid", "g", shown(GRID, "the grid is on screen"));
    await t.key("Key S, stage", "s", shown(STAGE, "the stage is on screen"));
    // Half a second in, all three films play. That is when a browser may slow the whole page down, so this one does not wait for full rate.
    await t.do.key("g"); await t.pause(400);
    await t.key("Key Space in the grid", "Space", playing(false, ".mixer"), { now: true });
    await t.play(true, GRID);
    await t.check("Grid, playing: three pictures, and no video on the page itself", calm);
    await t.hover("Grid film, point at it to hear it", id("cell-1"), { what: "the film lights up", look: ".cell:nth-of-type(2) .cell-screen", ok: (el) => !!el?.closest(".solo") });
    await t.hover("Grid film, point at another", id("cell-0"), { what: "the film lights up", look: ".cell:nth-of-type(1) .cell-screen", ok: (el) => !!el?.closest(".solo") });
    await t.click("Grid film, click to pause", ".cell:nth-of-type(1) .cell-screen", playing(false, ".mixer"));
    await t.click("Grid film, click to play", ".cell:nth-of-type(1) .cell-screen", playing(true, ".mixer"));
    await t.click("Grid pause button", ".mixer .round", playing(false, ".mixer"));
    await t.click("Grid play button", ".mixer .round", playing(true, ".mixer"));
    await t.do.click(".mixer .scrub", [0.4, 0.5]);
    await t.click("Grid timeline, jump ahead", ".mixer .scrub", jumped(0.7, ".mixer"), { at: [0.7, 0.5] });
    await t.click("Grid timeline, jump back", ".mixer .scrub", jumped(0.2, ".mixer"), { at: [0.2, 0.5] });
    const slot = await t.read((p) => p.tools.find(".tiles button").dataset.testid.slice(5));
    await t.click("Grid part, take it from film 2", id(`use-1-${slot}`), pressed(id(`use-1-${slot}`)));
    await t.click("Grid part, take it from film 1", id(`use-0-${slot}`), pressed(id(`use-0-${slot}`)));
    await t.click("Grid tile, compare one part", id(`slot-${slot}`), pressed(id(`slot-${slot}`)));
    await t.click("Grid tile, back to whole films", id(`slot-${slot}`), released(id(`slot-${slot}`)));
    await t.click("Grid, play the mix", id("assemble"), shown(STAGE, "the stage is on screen"));
    await t.check("Grid, play the mix: that cut plays, and no cut is added", shelf, { on: 1, cuts: 3, name: CUTS[0] });
    await t.do.key("g");
    await t.key("Key 2 in the grid", "2", pressed(pill(2)));
    await t.do.key("1");
  } },
  { name: "Drawer and transcript", round: async (t) => {
    await t.play(false);
    await t.click("Drawer button, open", id("drawer"), opened(DRAWER));
    await t.do.click(tab(1));
    await t.click("Drawer tab, Proposals", tab(2), selected(tab(2)));
    await t.click("Drawer tab, Comments", tab(3), selected(tab(3)));
    await t.click("Drawer tab, Transcript", tab(1), selected(tab(1)));
    const word = (line) => ({ what: "the word is marked", look: `[data-w='${line}.0']`, ok: (el) => el?.classList.contains("now") });
    await t.click("Transcript, click a word", "[data-w='3.0']", word(3));
    await t.click("Transcript, click an earlier word", "[data-w='1.0']", word(1));
    await t.do.key("2");
    const lost = await t.read((p) => p.tools.find(".gone s").textContent);
    await t.do.hover(".gone");
    await t.click("Transcript, bring a line back", ".gone .link", { what: "the line is in the film again", look: ".gone s", arg: lost, ok: (el, was, lost, t) => !t.all(".gone s").some((s) => s.textContent === lost) });
    await t.key("Undo it with key 2", "2", { what: "the line is struck out again", look: ".gone s", arg: lost, ok: (el, was, lost, t) => t.all(".gone s").some((s) => s.textContent === lost) });
    await t.do.key("1");
    await t.click("Drawer button, close", id("drawer"), gone(DRAWER, "the drawer slides out"), LEAVE);
    await t.key("Key T, transcript", "t", opened(DRAWER));
    await t.click("Drawer, close button", ".panel .tabs .icon-btn", gone(DRAWER, "the drawer slides out"), LEAVE);
    await t.key("Key P, proposals", "p", opened(DRAWER));
    await t.click("AI Settings, open", ".who > .link", shown(id("ai-settings")));
    await t.click("AI Settings, other provider", "[role=radio]:nth-child(2)", { what: "the provider is chosen", look: "[role=radio]:nth-child(2)", ok: (el) => el?.ariaChecked === "true" });
    await t.click("AI Settings, remember box", ".settings input[type=checkbox]", { what: "the box is ticked", look: ".settings input[type=checkbox]", ok: (el) => el?.checked });
    await t.click("AI Settings, cancel", ".settings .card-row .btn:last-child", gone(id("ai-settings")));
    await t.key("Key Esc, close the drawer", "Escape", gone(DRAWER, "the drawer slides out"), LEAVE);
  } },
  { name: "Comments", round: async (t) => {
    await t.play(false);
    const COMMENT = id("comment"), DRAFT = id("draft"), open = ".thread:not(.resolved)", written = (words) => ({ what: "the comment is in the drawer", look: ".thread.open .thread-main", arg: words, ok: (el, was, words) => !!el && el.textContent.endsWith(words) }), write = async (n) => { await t.do.click(COMMENT); await t.do.click(id("screen"), [0.3 + n / 5, 0.3], DRAFT); };
    await t.click("Comment button, on", COMMENT, pressed(COMMENT));
    await t.click("Comment, place it on the picture", id("screen"), shown(DRAFT, "the comment box appears"), { at: [0.4, 0.3] });
    await t.key("Comment, type a letter", "a", { what: "the letter shows", look: DRAFT, ok: (el) => el?.value === "a" });
    await t.key("Comment, save with Enter", "Enter", written("a"));
    await t.do.key("Escape");
    await t.do.key("ArrowRight");
    await write(1);
    await t.do.key("b");
    await t.click("Comment, save button", ".draft button", written("b"));
    const first = `.comments > ${open}:first-child`;
    await t.click("Comment, open a thread", `${first} .thread-main`, { what: "the thread is marked", look: `${first} .badge`, ok: (el) => !!el?.closest(".open") });
    await t.do.click(tab(1));
    await t.click("Transcript, comment badge", ".script .badge", selected(tab(3)));
    await t.do.key("Escape"); await t.pause(320);
    await t.click("Pin on the picture", ".pin[data-on=true]:not(:has(~ .pin[data-on=true])) i", opened(DRAWER));
    await t.click("Comment, turn into proposals", id("turn"), selected(tab(2)));
    await t.do.click(tab(3));
    await t.click("Comment, resolve", `${first} .link:not(.strong)`, { what: "it leaves the open ones", look: open, ok: (el, was, _, t) => t.all(".thread:not(.resolved)").length === was.count - 1 });
    await t.click("Comment, reopen", ".thread.resolved .link", { what: "it leaves the resolved ones", look: ".thread.resolved", ok: (el, was, _, t) => t.all(".thread.resolved").length === was.count - 1 });
    for (let i = 0; i < 2; i++) await t.do.click(`${first} .link:not(.strong)`);
    await t.do.key("Escape"); await t.pause(320);
    await t.key("Key C, start a comment", "c", pressed(COMMENT));
    await t.key("Key Esc, stop commenting", "Escape", released(COMMENT));
    await t.key("Key C, start again", "c", pressed(COMMENT));
    await t.key("Key C, stop and close", "c", gone(DRAWER, "the drawer slides out"), LEAVE);
    await t.do.click(COMMENT); await t.do.click(id("screen"), [0.4, 0.3], DRAFT);
    await t.key("Key Esc, drop a draft", "Escape", gone(DRAFT, "the comment box leaves"));
  } },
  { name: "Menus and file", round: async (t) => {
    await t.play(false);
    await t.do.key("2"); await t.do.key("1"); // so that the log has an entry
    const MORE = id("more"), LOG = ".inspector .seg button:nth-child(2)", TREE = ".inspector .seg button:nth-child(1)", BRANCH = ".tree > div > div:nth-of-type(1) > button";
    await t.click("Menu ⋯, open", MORE, shown(MENU));
    await t.click("Menu ⋯, close", MORE, gone(MENU));
    await t.do.click(MORE);
    await t.key("Key Esc, close the menu", "Escape", gone(MENU));
    await t.do.click(MORE);
    await t.click("Click away, close the menu", ".tagline", gone(MENU));
    await t.do.click(MORE);
    await t.click("Menu ⋯, Open .cut", `${MENU} button:nth-of-type(2)`, gone(MENU));
    await t.do.click(MORE);
    await t.click("Menu ⋯, Upload video", `${MENU} button:nth-of-type(3)`, gone(MENU));
    await t.do.click(MORE);
    await t.click("Menu ⋯, Inspect .cut", id("inspect"), shown(id("inspector")));
    await t.click("Inspector, patch log", LOG, selected(LOG));
    await t.click("Inspector, one log entry", ".log details:first-child summary", shown(".log details[open] pre"));
    await t.click("Inspector, film tree", TREE, selected(TREE));
    await t.click("Inspector, fold a branch", BRANCH, { what: "the branch folds", look: `.tree > div > div:nth-of-type(1)`, ok: (el) => el?.querySelector("button")?.ariaExpanded === "false" });
    await t.click("Inspector, download", ".inspector footer .btn", job("Writing the .cut|film|KB|MB"));
    await t.got("Inspector, download: one good file", "^altcuts\\.cut$", "^SQLite format 3");
    await t.click("Inspector, close button", ".inspector header button", gone(id("inspector")));
    await t.do.click(MORE); await t.do.click(id("inspect"));
    await t.key("Key Esc, close the inspector", "Escape", gone(id("inspector")));
  } },
  { name: "Export", once: async (t) => {
    // The two real renders take many seconds, so each runs to its end once. The rounds below only time how they start and stop.
    await t.play(false);
    const other = await t.read((p) => p.tools.all(".bar").find((b) => b.ariaPressed !== "true").dataset.testid);
    await t.do.click(id(other)); await t.do.click(id("export")); await t.do.click(id("export-mp4"));
    await t.got("MP4 rendered in the browser, to the end", "^altcuts-mix\\.mp4$", "ftyp", 150_000);
    await t.do.click(id("export"));
    if (await t.has(id("export-ffmpeg"))) { await t.do.click(id("export-ffmpeg")); await t.got("MP4 rendered by ffmpeg, to the end", "^altcuts-mix\\.mp4$", "ftyp", 150_000); }
    else await t.do.key("Escape");
    await t.do.key("1");
  }, round: async (t) => {
    await t.play(false);
    const EXPORT = id("export");
    await t.click("Export button, open", EXPORT, shown(MENU));
    await t.click("Export button, close", EXPORT, gone(MENU));
    // A finished note from the last export may still be up, so each one has to replace it with its own words.
    for (const [name, sel, words, file, head] of [
      ["Export FCPXML", "export-fcpxml", "FCPXML", "^altcuts-opus-5-6\\.fcpxml$", "Opus 5\\.6"], ["Export .cut", "export-cut", "the \\.cut|\\.cut,", "^altcuts\\.cut$", "^SQLite format 3"],
      ["Export MP4, finished file", "export-mp4", "MP4", "^altcuts-opus-5-6\\.mp4$", "ftyp"], ["Export bundle", "export-bundle", "bundle", "^altcuts-bundle\\.zip$", "^PK"],
    ]) {
      await t.do.click(EXPORT);
      await t.click(name, id(sel), job(words));
      await t.got(`${name}: one good file`, file, head);
    }
    // A mix has no finished file, so this one really renders. It is stopped straight away.
    const other = await t.read((p) => p.tools.all(".bar").find((b) => b.ariaPressed !== "true").dataset.testid);
    await t.do.click(id(other)); await t.do.click(EXPORT);
    await t.click("Export MP4, render in the browser", id("export-mp4"), job("Rendering in this"));
    await t.click("Export, stop", `${id("job")} button`, gone(id("job")));
    await t.nothing("Export, stop: no file comes of it");
    await t.do.click(EXPORT);
    if (await t.has(id("export-ffmpeg"))) {
      await t.click("Export MP4, ffmpeg on the server", id("export-ffmpeg"), job("ffmpeg"));
      await t.do.click(`${id("job")} button`);
      await t.nothing("Export with ffmpeg, stop: no file comes of it");
    } else { t.skip("Export MP4, ffmpeg on the server", "no ffmpeg on this server"); await t.do.key("Escape"); }
    await t.do.key("1");
  } },
  { name: "Shelf", round: async (t) => {
    await t.play(false);
    await t.do.key("2");
    const second = await t.read(firstBar); // what the grid will take from film 2
    await t.do.key("1");
    const bar = await t.read((p) => p.tools.all(".bar").find((b) => b.ariaPressed !== "true").dataset.testid);
    await t.do.click(id(bar));
    await t.click("Mix, keep it as a cut", id("keep-mix"), pressed(pill(4)));
    await t.check("Mix, keep it as a cut: it plays and is kept", shelf, { on: 4, cuts: 4, name: "Assembled", bar: id(bar), saved: "saved" });
    await t.do.hover(pill(4), ".pill-box .card");
    await t.click("Cut card, rename", ".pill-box .card .link", shown(".pill-box .card input"));
    await t.do.key("x");
    await t.key("Cut card, save the name", "Enter", { what: "the button has the new name", look: `${pill(4)} b`, ok: (el, was) => !!el && el.textContent !== was.text });
    await t.do.hover(pill(4), ".pill-box .card");
    await t.click("Cut card, take off the shelf", ".pill-box .card .link:last-child", gone(pill(4), "the cut leaves the shelf"));
    await t.do.key("1");
    await t.do.key("g");
    const slot = await t.read((p) => p.tools.find(".tiles button").dataset.testid.slice(5));
    await t.do.click(id(`use-1-${slot}`));
    await t.click("Grid, assemble a new cut", id("assemble"), shown(STAGE, "the stage is on screen"));
    await t.check("Grid, assemble a new cut: the new cut plays, with the part from film 2, and is kept", shelf, { on: 4, cuts: 4, name: "Assembled", bar: id(second), saved: "saved" });
    await t.do.hover(pill(4), ".pill-box .card"); await t.do.click(".pill-box .card .link:last-child");
    await t.do.key("1");
  } },
  { name: "Reset", round: async (t) => {
    await t.play(false);
    await t.do.key("2");
    await t.do.click(id("more"));
    await t.click("Reset", id("reset"), { what: "the room shows it is busy, or is already back", look: ".boot-bar, .toast[data-testid=notice]", ok: (el) => !!el });
    await t.until("the film is back", (p) => /Back to the bundled/.test(p.tools.find("[data-testid=notice]")?.textContent ?? ""));
    await t.pause(300);
    await t.check("Reset: the bundled film, untouched", shelf, { on: 1, cuts: 3, name: CUTS[0], saved: "clean" });
    await t.click("Notice, Go back", id("notice-action"), { what: "the room shows it is busy, or is already back", look: ".boot-bar, .toast[data-testid=notice]", ok: (el) => !el || el.matches(".boot-bar") });
    await t.until("the last film is back", (p) => !p.tools.find("[data-testid=notice], .boot-bar") && p.tools.find("[data-testid=cut-2]")?.ariaPressed === "true");
    await t.check("Notice, Go back: the last film as it was left, kept again", shelf, { on: 2, cuts: 3, name: CUTS[1], saved: "saved" });
    await bundled(t);
    await t.click("Notice, dismiss", "[data-testid=notice] [aria-label=Dismiss]", gone(id("notice")));
    await t.play(false);
  } },
  { name: "Proposals", round: async (t) => {
    // The composer knows a handful of moves, so every round starts from the bundled film, with all of them left.
    const NEW = fresh(id("proposal"), "new proposals appear");
    await bundled(t);
    await t.play(false);
    await t.do.key("p", id("propose"));
    await t.click("Propose 3 Alternate Cuts", id("propose"), NEW);
    const title = await t.read((p) => p.tools.find(".proposal h3").firstChild.textContent);
    await t.click("Create Alternate Cut", id("create"), { what: "the card says it is being created", look: ".proposal .btn", ok: (el) => /Creating|On the shelf/.test(el?.textContent) });
    await t.check("Create Alternate Cut: it is on the shelf, plays and is kept", shelf, { on: 4, cuts: 4, name: title, saved: "saved" });
    await t.check("Create Alternate Cut: only its own card says so", (p) => { const done = p.tools.all(".proposal.done"); return (done.length === 1 && done[0] === p.tools.find(".proposal") && /On the shelf/.test(done[0].textContent)) || done.map((x) => x.textContent); });
    await t.do.key("1");
    await t.click("Proposal, play it", ".proposal.done .btn", fresh(".pill.on", "another cut lights up"));
    await t.check("Proposal, play it: that cut plays", shelf, { on: 4, cuts: 4, name: title });
    await t.do.key("1");
    await t.do.click(id("intent"));
    await t.key("Proposals, send with Enter", "Enter", NEW);
    for (let n = 0; n < 3 && !(await t.has(id("unfold"))); n++) await t.do.click(id("create"));
    await t.play(false);
    await t.do.click(id("drawer")); await t.pause(320);
    await t.click("Map, unfold every branch", id("unfold"), says(id("unfold"), "Fold"));
    await t.click("Map, fold it again", id("unfold"), says(id("unfold"), "All"));
    await t.click("Map, +N more", ".more", says(id("unfold"), "Fold"));
    await t.do.click(id("unfold"));
  } },
  { name: "Own footage", once: async (t) => { await t.upload(); }, round: async (t) => {
    await t.play(false);
    const LINE = ".word.phrase", FIELD = id("phrase-name");
    if (!(await t.has(`${DRAWER} .script`))) await t.do.key("t", LINE);
    await t.do.hover(".script p[data-l]");
    await t.click("Phrase, rename", id("rename-phrase"), shown(FIELD));
    await t.do.key("x");
    await t.key("Phrase, save the name", "Enter", gone(FIELD));
    await t.click("Phrase, click to jump", "[data-w='1']", { what: "the phrase is marked", look: "[data-w='1']", ok: (el) => el?.classList.contains("now") });
    await t.do.click("[data-w='0']");
    await t.click("Add a key to get every word", id("transcribe-key"), selected(tab(2)));
    await t.do.click(".settings .card-row .btn:last-child"); await t.do.click(tab(1), undefined, LINE);
  } },
];

/** Someone in a hurry. Nothing may end up in the wrong state, and no single press may take longer than the others. */
export const bursts = [
  { name: "Keys 1 2 3, thirty presses in a row (playing)", run: async (t) => { await t.play(true); for (let i = 0; i < 30; i++) await t.raw.key(String((i % 3) + 1)); }, holds: (p) => p.tools.all(".pill[aria-pressed=true]").map((x) => x.dataset.testid).join() === "cut-3" && p.tools.all(".lane.on").length <= 1 },
  { name: "Drawer, twelve quick toggles", run: async (t) => { await t.play(false); await t.raw.key("1"); for (let i = 0; i < 12; i++) await t.raw.click(id("drawer")); }, holds: (p) => !p.tools.find(".app").matches("[data-drawer=true]") && !p.tools.find("[data-testid=panel]") },
  // The key is taken before the export has begun to read anything. What comes out must still be the cut of the press.
  { name: "Export the finished MP4, then key 2 at once", run: async (t) => { await t.play(false); await t.raw.key("1"); await t.pause(200); await t.do.click(id("export")); await t.raw.click(id("export-mp4")); await t.raw.key("2"); await t.pause(1500); }, count: "saved", holds: async (p, n) => { const size = Number((await fetch("/samples/default/renders/opus-5-6.mp4", { method: "HEAD" })).headers.get("content-length")), last = p.saved.at(-1); return n === 1 && last.name === "altcuts-opus-5-6.mp4" && last.size === size && p.tools.find("[data-testid=cut-2]").ariaPressed === "true"; } },
  { name: "Export FCPXML, then key 2 at once", run: async (t) => { await t.raw.key("1"); await t.pause(200); await t.do.click(id("export")); await t.raw.click(id("export-fcpxml")); await t.raw.key("2"); await t.pause(500); }, count: "saved", holds: (p, n) => n === 1 && p.saved.at(-1).name === "altcuts-opus-5-6.fcpxml" && /Opus 5\.6/.test(p.saved.at(-1).head) && !/Astra/.test(p.saved.at(-1).head) && p.tools.find("[data-testid=cut-2]").ariaPressed === "true" },
  // Keys that come while the films change do nothing. The first ones after that already belong to the new film.
  { name: "Reset, then keys 2, 3 and G at once", run: async (t) => { await t.raw.key("3"); await t.do.click(id("more")); await t.raw.click(id("reset")); for (const k of ["2", "3", "g"]) await t.raw.key(k); await t.until("the film is back", (p) => /Back to the bundled/.test(p.tools.find("[data-testid=notice]")?.textContent ?? "")); await t.pause(1200); }, holds: (p) => { const free = p.heard.slice(-3).filter((k) => !k.busy).map((k) => k.key), cut = free.filter((k) => k !== "g").at(-1) ?? "1", grid = free.includes("g"); return p.tools.find(".app").matches(grid ? ".view-grid" : ".view-stage") && (grid || p.tools.find(`[data-testid=cut-${cut}]`).ariaPressed === "true") && (p.tools.find(".app").dataset.saved === "clean") === (cut === "1"); } },
  { name: "Export .cut, pressed twice", run: async (t) => { await t.raw.click(id("export")); await t.raw.click(id("export-cut"), 2); }, count: "saved", holds: (p, n) => n === 1 && p.tools.all("[data-testid=job]").length === 1 },
  { name: "Bring a line back and undo, five times", run: async (t) => { await t.raw.key("2"); await t.raw.key("t"); await t.pause(400); for (let i = 0; i < 5; i++) { await t.raw.click(".gone .link"); await t.raw.key("2"); } }, holds: (p) => p.tools.find("[data-testid=cut-2]").ariaPressed === "true" && p.tools.all(".gone").length > 0 },
  { name: "Stage and grid, ten quick swaps", run: async (t) => { await t.raw.key("1"); for (let i = 0; i < 5; i++) { await t.raw.key("g"); await t.raw.key("s"); } }, holds: (p) => !!p.tools.find(".stage .controls") && !p.tools.find(".grid") && p.tools.all(".stage .deck video").length === 4 },
  { name: "Stage and grid, ten quick swaps (playing)", run: async (t) => { await t.play(true); for (let i = 0; i < 5; i++) { await t.raw.key("g"); await t.raw.key("s"); } }, holds: (p) => !!p.tools.find(".stage .controls") && !p.tools.find(".grid") && p.tools.all(".stage .deck video").length === 4 },
  { name: "Assemble a cut, then back to the grid at once", run: async (t) => { await t.play(false); await t.raw.key("g"); await t.pause(500); await t.do.hover("[data-testid^=use-1-]"); await t.pause(250); await t.raw.click("[data-testid^=use-1-]"); await t.do.hover(id("assemble")); await t.raw.click(id("assemble")); await t.raw.key("g"); }, holds: (p) => !p.tools.find(".stage .controls") && p.tools.all(".cell").length === 3 && p.tools.all(".cell").every(p.tools.pictured) },
  { name: "Create a proposed cut, then key 2 at once", run: async (t) => { await t.raw.key("s"); await t.play(false); await t.raw.key("p"); await t.pause(400); await t.do.click(id("propose")); await t.do.hover(id("create")); await t.pause(250); await t.raw.click(id("create")); await t.raw.key("2"); }, holds: (p) => p.tools.all(".pill[aria-pressed=true]").map((x) => x.dataset.testid).join() === "cut-2" && p.tools.all(".proposal.done").length === 1 && p.tools.all(".pill").length === 5 },
];

/**
 * The same presses with nobody waiting for a good moment. While a film plays the browser at times draws the whole page
 * at the film's own 30 frames a second. These numbers are reported and not judged. The one that used to suffer most,
 * Space in the grid, is judged above, and does not wait either.
 */
export const unscreened = async (t) => {
  const loose = { loose: true };
  await t.do.key("s"); await t.play(true); await t.do.key("1");
  await t.key("Key G, grid", "g", shown(GRID, "the grid is on screen"), loose);
  await t.pause(400);
  await t.do.key("Space");
  await t.key("Key Space in the grid, again", "Space", playing(true, ".mixer"), loose);
  await t.key("Key S, stage", "s", shown(STAGE, "the stage is on screen"), loose);
  await t.key("Key 2, just after the grid", "2", pressed(pill(2)), loose);
  await t.key("Key 1, just after the grid", "1", pressed(pill(1)), loose);
};

/** Left out on purpose. The report says so instead of staying silent. */
export const unmeasured = [
  "Presses while the browser draws the page at less than full rate are not judged, except for `Key Space in the grid`, which never waits: every other press above waits for full rate first, and says how long it waited. `unscreened` holds the same kind of presses without that wait.",
  "Cards that open while the pointer rests on a cut or a branch: they wait 130 to 450 ms by design, so that they do not flash by.",
  "The film picker under a grid film: a native select, drawn by the operating system.",
  "Native file choosers and dropping files: the menu closing is measured, the system dialog is not.",
  "Writing down words and live proposals: somebody would pay for them. The page is told that the server has no key, and any request for a model is refused and fails the run. The Local Composer answers instead, behind the same buttons.",
  "Errors inside a live graphic: each one is a page of its own, closed off from this one.",
  "Try again, on the page that shows when nothing could be loaded: it reloads the page.",
];
