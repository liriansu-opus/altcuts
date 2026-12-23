---
name: altcuts
description: Make alternate cuts of a film with altcuts, where every version stays alive in one .cut file. Use when someone gives an altcuts link, mentions a .cut file, or asks for different versions of a video edit.
---

# altcuts

altcuts keeps every version of a film in one `.cut` file. You are the editor: you read what was filmed, make a bet about why someone keeps watching, and add a cut. The person watches it in the Editor. Nothing is ever replaced.

You do the thinking. altcuts has no model and needs no API key.

## Steps

1. `create_film` starts a session from the bundled film. Keep `filmId` to yourself, since it grants the right to write. Give the person `editorUrl` right away. That page is read-only and follows along.
2. `get_film` lists the slots, the options in each, every filmed line, and the cuts so far.
3. `propose_cut` adds one cut. The open Editor plays it within about three seconds.
4. If the answer has `problems`, fix exactly those and call again. Nothing was written.
5. Finish by giving the person `editorUrl` and `permalinkUrl`, copied character for character. The permalink holds the cut itself and never expires.

For several versions, call `propose_cut` once for each. Make each one a different bet, not a different length.

## How a film is built

- A **slot** is a `switch`: Hook, Body, Proof, Turn, End. They play in that order.
- An **option** is one way to fill a slot. A cut picks one option per slot.
- A **line** is one filmed sentence. Name it with `sound` and `line`. `picture` is a camera that covers it.

A proposal starts from an existing cut (`base`, the first one by default) and changes one to four slots. Each change is one of these:

- `{"switch": "sw_proof", "use": "gpt"}` picks an option that exists.
- `{"switch": "sw_hook", "build": {"label": "Answer first", "note": "Opens on the last line.", "lines": [{"sound": "end_slam", "line": "deleted"}, {"sound": "hook_cold", "line": "survived"}]}}` makes a new option out of filmed lines, in that order.

Slots you leave out stay as they are in the base. A line may come from any slot.

## Rules

- Use only ids that `get_film` returned. Do not invent lines, times or cameras.
- A `picture` must be listed under that same line. Leave it out to get the default camera.
- At most one change per slot, and at most twelve lines per option.
- `title`: three words or fewer, not used yet. `bet`: one concrete sentence under 110 characters.
- Do not send times. Cuts land on frames and keep natural pauses by themselves.

## What makes a cut good

- Read the whole transcript in order. It has to make sense when it is heard once.
- Do not say a line twice unless the repetition is the bet. If the hook uses a line from Proof, change Proof as well.
- Open on the strongest line. The first three seconds decide everything.
- Change the camera when two lines from one take are joined. It hides the cut.
- Shorter is not a bet. Say what the viewer gains.

## Check and repair

- `check_cut` gives the length, every segment, the transcript and any warnings.
- `version_conflict` means someone wrote first. Call `get_film`, look at what is new, and propose again. Leave out `expectedVersion` to have this handled for you.
- An unknown film has expired. Call `create_film` and send the same proposal again.
- Films last seven days after the last change.
