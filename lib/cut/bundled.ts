/**
 * The bundled film once named its cuts and options after editing moves. Browsers and downloads still
 * hold copies from then. This says what each of those names is called now, so an old copy opens under
 * the new names with every edit in it. Ids and keys stay as they were: comments and proposals use them.
 */
export const OLD_FILM = "alternate_cuts";
export const TITLE: readonly [string, string] = ["Alternate Cuts", "altcuts"];

const OPUS = "Opus 5.6", GPT = "GPT 6.3 Astra", GEMINI = "Gemini Neon";

/** Cut id to [name then, name now, bet now, finished file now]. */
export const CUTS: Record<string, readonly [string, string, string, string]> = {
  full: ["Full Story", OPUS, "Lets the full thesis breathe before the turn.", "renders/opus-5-6.mp4"],
  punchy: ["Punchy", GPT, "Cuts straight to the hook and drops every filler beat.", "renders/gpt-6-3-astra.mp4"],
  visual: ["Visual Proof", GEMINI, "Leads with visual proof and light-table cutaways.", "renders/gemini-neon.mp4"],
};
/** Slot label then, slot label now. */
export const SLOTS: Record<string, readonly [string, string]> = { sw_ending: ["Ending", "End"] };
/** Option label then to option label now. */
export const OPTIONS: Record<string, string> = {
  "Slow open": OPUS, "Cold open": GPT, "Show the takes": GEMINI,
  "Camera A": OPUS, "Camera B": GPT, "Camera C": GEMINI,
  "Light table": OPUS, "Quick proof": GPT, Macro: GEMINI,
  Invitation: OPUS, "Lights out": `${GPT} + ${GEMINI}`,
};
