# cutroom

**A cutting room where every version of the edit stays alive.**

Editing software makes you choose. You pick one take and the others go quiet. In cutroom the film keeps playing while you press `1`, `2` or `3`, and each key is a different cut of the same story: another hook, another camera, another ending. The voice carries on from the word it was on.

![The stage: a film playing above a map of every branch](docs/stage.png)

## What you can do

- **Switch cuts while the film plays.** The playhead lands on the same word in the other cut. If that line was cut, it goes to the nearest line that was kept and tells you what it skipped.
- **See every option at once.** The map under the picture draws each branch to scale. Click one to make it live. Mark it Fire, Keep or Kill, with a reason.
- **Audition three at a time.** Three films run on one clock. Point at one to hear it, take the hook from one and the ending from another, and assemble a new cut.
- **Comment on the picture.** A comment holds on to the word being said, so it finds its place in every cut that keeps the word.
- **Ask for three bets.** A proposal says what it gambles on before anything is built. Building one adds branches next to yours and never replaces them.
- **Leave with real files.** `.cut`, FCPXML for Final Cut Pro and DaVinci Resolve, and MP4.

## Run it

```sh
npm install
npm run dev
```

Open http://localhost:3000. Node 22 or newer. Keep [ffmpeg](https://ffmpeg.org) on your `PATH` if you want to render new mixes to MP4.

cutroom is made for a desktop screen, 1280 pixels wide or more.

## Keys

| Key | Does |
| --- | --- |
| `1` to `9` | Switch to that cut |
| `Space` | Play or pause |
| `←` `→` | Previous or next line |
| `S` / `G` | Stage / Audition Grid |
| `C` | Pin a comment to the picture |
| `M` | Sound on or off |

## The file is the project

Everything you do is written to a `.cut` file, the open format from [internetvin/cutfile](https://github.com/internetvin/cutfile). It is an ordinary SQLite 3 database with eight tables, and you can download it at any moment:

```sh
sqlite3 alternate-cuts.cut "select id, active_option from nodes where kind = 'switch'"
```

- Cuts are `switch` nodes. The bundled film has 5 switches and 162 possible films in one file.
- Comments are `revisions` rows, and verdicts use cutfile's own `human_signal`, so other cutfile tools can read both.
- What cutroom adds (named cuts, labels, verdict reasons, pin positions) lives in `meta` under `io.cutroom.*`. No table or column is changed.

Click **Inspect .cut** to see the tables, the tree and a JSON Patch log of each edit.

## Live AI, if you want it

Without a key, proposals come from the **Local Composer**: a set of classic editing moves that recombine lines and cameras already in the film. It is not a model, and the interface says so.

For live proposals, set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` on the server (see `.env.example`), or add your own key in **AI Settings**. A key added in the browser stays in that tab unless you tick "Remember in this browser". It goes to this app's own `/api/propose`, is used for that request, and is never stored or logged there. The model receives the transcript and the structure of the film. It never receives video.

If you put your own key on a public deployment, anyone who can open the page can spend it.

## Your own footage

Drop a video on the window. cutroom finds the phrases between the silences and starts you off with three cuts. The video stays on your machine. Phrases have no words yet: uploads are not transcribed.

To replace the bundled film with several real takes and word-level transcripts, see [SAMPLES.md](SAMPLES.md).

## Deploy to Vercel

Import the repository and deploy. There is nothing to configure. The bundled cuts download as finished MP4s. Vercel functions have no ffmpeg, so rendering a new mix to MP4 is for local runs, and the export menu says that. Everything else works the same.

## How switching stays seamless

Sound and picture are handled apart. Every take's audio is decoded ahead of time and scheduled on the Web Audio clock, so a switch inside one take continues on the exact sample. The picture follows that clock with two `<video>` elements: one plays, the other loads the next frame, and they trade places only once that frame is decoded. There is never a black frame, because the old picture stays until the new one is ready.

## Development

```sh
npm run typecheck
npm test
npm run build
npm run sample          # rebuild the bundled film from its takes
npm run check:public    # look for keys and private paths before you push
```

| Path | Holds |
| --- | --- |
| `lib/cut` | The `.cut` file: schema, resolving, aligning, proposals, FCPXML, MP4 |
| `lib/player` | Clock, decks and sound |
| `components` | The interface |
| `samples` | Source of the bundled film |

## Credit

The `.cut` format, its schema and its resolution rules are the work of [internetvin/cutfile](https://github.com/internetvin/cutfile) (MIT). cutroom is an independent project built on that format.

MIT licensed. See [LICENSE](LICENSE).
