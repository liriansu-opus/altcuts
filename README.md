# altcuts

**One `.cut` file. Three models, three edits. Press `1` `2` `3` while it plays.**

| Key | Cut | Length | Bets on |
| --- | --- | --- | --- |
| `1` | **Opus 5.6** | 34 s | Lets the full thesis breathe before the turn. |
| `2` | **GPT 6.3 Astra** | 21 s | Cuts straight to the hook and drops every filler beat. |
| `3` | **Gemini Neon** | 28 s | Leads with visual proof and light-table cutaways. |

![The stage: a film playing above three edits and a dotted map of every way through them](docs/stage.png)

Editing software makes you choose. You pick one take and the others go quiet. Here every version stays alive in one file, and the voice carries on from the word it was on when you switch.

## What you can do

- **Switch cuts while the film plays.** The playhead lands on the same word in the other cut. If that line was cut, it goes to the nearest line that was kept and tells you what it skipped.
- **See every way through.** The map under the picture gives each model a lane and draws all 162 paths between them. Point at a branch to see what it adds and drops, click it to make it live, and mark it Fire, Keep or Kill.
- **Audition three at a time.** Three films run on one clock. Point at one to hear it, take the hook from one and the end from another, and assemble a new cut.
- **Open the drawer when you need it.** The transcript, proposals and comments wait at the side. Click a word to jump there, or bring back a line this cut left out.
- **Comment on the picture.** A comment holds on to the word being said, so it finds its place in every cut that keeps the word.
- **Ask for three bets.** A proposal says what it gambles on before anything is built. Building one adds branches next to yours and never replaces them.
- **Close the tab.** Every change is kept in this browser, video included, and it is all there when you come back. **Reset** returns to the bundled film, and you can take that back too.
- **Leave with real files, and come back with them.** `.cut`, FCPXML for Final Cut Pro and DaVinci Resolve, and MP4. **Open .cut** in the `⋯` menu, or drop one on the window, brings back every branch, cut, comment and verdict.

## Let your own agent cut it

altcuts has two parts: an MCP server that writes cuts, and the Editor that plays them. The thinking happens in the coding agent you already use. There is no key in this repository, none to set up, and nothing to sign in to.

In a terminal, then start a new Claude Code session:

```sh
claude mcp add --transport http altcuts https://altcuts.vercel.app/api/mcp
```

Or inside a session, which brings the skill along:

```
/plugin install altcuts --marketplace liriansu-opus/altcuts
```

Codex: `codex mcp add altcuts --url https://altcuts.vercel.app/api/mcp`. Any other client that speaks Streamable HTTP takes the same address.

Then say what you want:

> Use altcuts to make three different cuts of the film, and give me the link.

Open the link and leave it in view. A new cut appears in two or three seconds, and plays if the film is playing. After two quiet minutes the page asks every five seconds, and after half an hour it rests until you come back. A tab in the background asks for nothing.

| Tool | Does |
| --- | --- |
| `create_film` | Starts a session from the bundled film |
| `get_film` | Slots, options, every filmed line, and the cuts so far |
| `propose_cut` | Adds one cut. Nothing that exists is changed, and mistakes come back as a list of what to fix |
| `check_cut` | Length, segments, transcript and warnings, for any cut |
| `get_cut_guide` | How to write a good cut |

- **The Editor link is read-only.** It holds a share id. Only the film id, which stays with your agent, can add cuts.
- **The permalink needs no server.** It holds the cut itself, a few hundred characters after `#p=`. It also names the bundled film it was made from and what was playing, so after a release with other footage it says so, and never plays something else.
- **A film from a link runs no code.** Live graphics are pages of script inside a `.cut`, so they are switched off there. A film you open yourself runs only the graphics that ship with altcuts, compared byte for byte. A shared film is never saved over your own either.
- **No video is uploaded, and no address is fetched.** Agents work with the bundled footage for now.

[/llms.txt](https://altcuts.vercel.app/llms.txt) is the guide for agents and [/skill.md](https://altcuts.vercel.app/skill.md) is the craft. Both come from [`skills/altcuts/SKILL.md`](skills/altcuts/SKILL.md).

## Run it

```sh
npm install
npm run dev
```

Open http://localhost:3000. Node 22.13 or newer. Nothing else is needed.

altcuts is at its best on a desktop screen, 1280 pixels wide or more. It works on a phone too.

## Keys

| Key | Does |
| --- | --- |
| `1` to `9` | Switch to that cut |
| `Space` | Play or pause |
| `←` `→` | Previous or next line |
| `S` / `G` | Stage / Audition Grid |
| `T` / `P` | Transcript / Proposals |
| `C` | Comments, and pin a new one to the picture |
| `Esc` | Close what is open |
| `M` | Sound on or off |

## The file is the project

Everything you do is written to a `.cut` file, the open format from [internetvin/cutfile](https://github.com/internetvin/cutfile). It is an ordinary SQLite 3 database with eight tables, and you can download it at any moment:

```sh
sqlite3 altcuts.cut "select id, active_option from nodes where kind = 'switch'"
```

- Cuts are `switch` nodes. The bundled film has 5 switches, and 162 possible films in one file. GPT 6.3 Astra and Gemini Neon share an ending, so that switch has two options and the rest have three.
- Comments are `revisions` rows, and verdicts use cutfile's own `human_signal`, so other cutfile tools can read both.
- What altcuts adds (named cuts, labels, verdict reasons, pin positions) lives in `meta` under `io.altcuts.*`. No table or column is changed.

Choose **Inspect .cut** in the `⋯` menu to see the tables, the tree and a JSON Patch log of each edit.

## Proposals in the room

The Proposals tab works without a model. The **Local Composer** is a set of classic editing moves that recombine lines and cameras already in the film, and the interface says so. For bets that take some thought, press **Use Claude Code** in that tab. It shows the one command that connects your own agent.

altcuts calls no model and takes no key. `/api/propose` and `/api/transcribe`, which once did, answer `410 Gone`.

## Your own footage

Drop a video on the window: MP4, MOV or WebM, wide or tall. altcuts listens for the pauses, finds the phrases and starts you off with three cuts. Give any phrase a title by double-clicking it.

To replace the bundled film with several takes of your own, put them in a folder and run one command:

```sh
npm run takes -- ~/Movies/my-shoot --title "My Film"
```

[SAMPLES.md](SAMPLES.md) says how to name the files and where the words come from.

## MP4

The three bundled cuts download as finished files. Any other cut is rendered in your browser with WebCodecs, frame by frame, B-roll and graphics included, and nothing is uploaded. It needs a browser that can encode H.264 and AAC, such as Chrome or Edge. When altcuts runs on a machine with [ffmpeg](https://ffmpeg.org) on its `PATH`, the menu offers that as well.

## Deploy to Vercel

Import the repository and deploy. There is nothing you have to configure. Editing and MP4 export run in the browser, so they work there as they do on your machine. How long a film made by an agent can be followed depends on the variables below.

| Variable | Does |
| --- | --- |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Keeps the films agents make for seven days after the last change, shared by every server. Recommended once other people use it. The Vercel Marketplace names the same two `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and those work as they are. |
| `ALTCUTS_REDIS_TTL_SECONDS` | How long Redis keeps a film after its last change, from 60 to 2592000 seconds. Seven days (604800) by default. |
| `NEXT_PUBLIC_SITE_URL` | The address in links and previews, if it is not the production domain. |

What following a film can promise depends on the first two:

| | With Upstash Redis | Without a database |
| --- | --- | --- |
| Who can follow | Every server instance reads the same film | Only the instance that made the film has it, so it is best effort |
| How long | Seven days after the last change, or as long as you set | No promise: until that instance goes, which can be minutes |
| `#p=` permalinks | Work | Work |

To see which one a deployment has, let an agent call `create_film` and read `kept` in the answer. Upstash bills a script as one command and one more for each call inside it, so an open page that finds nothing new costs two and a new cut costs six. Leave read regions off: each one adds to the bill of every write.

When a film is gone the agent is told to start a new one, and whoever opens its link is told as well.

The endpoint is made to stay inside a free plan. Each address gets 240 requests and 30 new cuts a minute per instance. An unchanged film is an empty `304`, and a page that is told to wait waits. For a public deployment, add a rate limit rule for `/api/mcp` in the Vercel Firewall as well, since blocked requests never reach the app.

## How switching stays seamless

Sound and picture are handled apart. Every take's audio is decoded ahead of time and scheduled on the Web Audio clock, so a switch inside one take continues on the exact sample. The picture follows that clock with two `<video>` elements: one plays, the other loads the next frame, and they trade places only once that frame is decoded. There is never a black frame, because the old picture stays until the new one is ready.

## Development

```sh
npm run typecheck
npm test
npm run build
npm run sample          # rebuild the bundled film from its takes
npm run takes -- <dir>  # build a film from a folder of your own takes
npm run skill           # after editing SKILL.md
npm run check:public    # look for keys and private paths before you push
npm run perf:editor     # time every control, after a build
```

To try the whole loop on your machine, run `npm run dev` and point a throwaway Claude Code session at it. None of this touches your own settings:

```sh
echo '{"mcpServers":{"altcuts":{"type":"http","url":"http://localhost:3000/api/mcp"}}}' > /tmp/altcuts-mcp.json
claude -p "Use altcuts to make one shorter cut. Give me both links." \
  --mcp-config /tmp/altcuts-mcp.json --strict-mcp-config --setting-sources project \
  --no-session-persistence --allowedTools "mcp__altcuts__*"
```

On your own machine films are kept in one SQLite file in the temporary directory: for a week at most, the newest 500, and only until the system empties that directory. `npm test` covers the rest: cuts written at once from several processes, forged origins, limits, damaged files and links, and the real room with a slow network. The Redis tests use a small stand-in, and run once more against the real thing when `redis-server` is installed.

### Timing every control

```sh
npm run build
npm run perf:editor
npm run perf:editor -- --url https://altcuts.example.com --runs 7 --budget 50 --out report.json
npm run perf:editor -- --only "map|drawer" --runs 3
```

The script serves the production build on a free port and opens it at 1440 × 900 in [ego lite](https://lite.ego.app), a browser that works in the background. It presses each control with real input, on the stage, in the drawer, the menus and the Audition Grid. Every press gets two numbers, both counted from the moment of the input: the browser's own Event Timing, and the second frame after a change a person could see. The worse one counts, and no press is left out.

How soon a control answers and whether it then did what it said are two separate questions. The second has its own list of checks: the file that was saved and its first bytes, the cut that plays after Assemble, no file at all after Stop. The run passes, with exit code 0, when:

- p95 and max stay within the budget for every control
- keys pressed in a hurry end in the right place
- every check holds
- no page reported an error, including the pages the script has already left
- no request for a paid model was made. This app has none, and the script blocks such requests, so `--url` is safe with an older copy that does
- nothing the run created is left: its saved film, its keys, its browser space and its server

The report also says what the numbers rest on: how many presses Event Timing reported and how many it missed, whether the page was visible, and how long presses were held back. The script waits for the browser to draw at full rate before each press, because while a film plays the browser at times draws the whole page at the film's 30 frames a second. `Key Space in the grid` is judged without that wait, half a second after three films begin to play. Chromium takes two or more playing videos on a page for a video call and slows the page down to about 30 frames a second, so the grid draws its films on canvases and keeps the videos hidden. A check of its own makes sure that it still does. The report has more presses without the wait under `unscreened`; they are not judged. A slow press from before a burst is listed as `prepSlowest` and does not count against the burst. What the script does not cover is listed under `unmeasured`.

The last lines give the time an empty page takes to answer on that machine, since nothing can be faster than that. Other heavy work on the computer slows every number, so close it first.

| Path | Holds |
| --- | --- |
| `lib/cut` | The `.cut` file: schema, resolving, aligning, proposals, FCPXML, MP4 |
| `lib/player` | Clock, decks and sound |
| `lib/export` | MP4 in the browser |
| `lib/mcp` | The MCP server: tools, stores, limits, and what agents can read |
| `lib/follow.ts` | Opening a link and watching a film change |
| `lib/store.ts`, `lib/persist.ts` | The room, and keeping its film in this browser |
| `proxy.ts`, `lib/accept.ts` | Markdown at `/` for agents that ask for it |
| `components` | The interface |
| `skills`, `.claude-plugin` | The skill and the Claude Code plugin |
| `samples` | Source of the bundled film |
| `scripts/perf` | What `perf:editor` presses, and how it times it |

## Credit

The `.cut` format, its schema and its resolution rules are the work of [internetvin/cutfile](https://github.com/internetvin/cutfile) (MIT). MP4 files are written with [Mediabunny](https://mediabunny.dev) (MPL-2.0). altcuts is an independent project built on that format.

MIT licensed. See [LICENSE](LICENSE).
