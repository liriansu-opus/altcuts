# Replacing the bundled film

The film you see first stars a robot drawn for this project. Yours can take its place with one command.

## The short way

1. Record on anything. Say the opening two or three times, each time differently. Do one main take. Try two endings. Film a few silent shots.
2. Put the files in one folder and name them by what they are:

   | Name | Is | How many |
   | --- | --- | --- |
   | `hook-calm.mov`, `hook-loud.mov` | The same opening, said again | Two or more |
   | `main-1.mov` | The main take | One or more |
   | `end-soft.mov`, `end-hard.mov` | Endings | Optional |
   | `broll-hands.mov` | Silent shots | Optional |

3. Say where the words come from. The first one that exists is used:
   - `hook-calm.json` next to `hook-calm.mov`, in any of the forms under [Transcripts](#transcripts)
   - `whisper-cli` on your machine (`brew install whisper-cpp`), with `WHISPER_MODEL` set to a model file
   - `OPENAI_API_KEY`, which sends the sound to OpenAI
4. Run it. It needs [ffmpeg](https://ffmpeg.org).

   ```sh
   WHISPER_MODEL=~/models/ggml-small.bin npm run takes -- ~/Movies/my-shoot --title "My Film"
   npm run dev
   ```

The command makes every take the same size and frame rate, writes down the words, gives a sentence the same id in every take that says it, hangs the silent shots on the longest sentences, writes `film.cut` and renders one MP4 per named cut. That shared id is what lets `1`, `2` and `3` land on the same word.

Tall footage makes a tall film. `--size 1920x1080` sets another size, `--language zh` helps the transcriber, and `--plan` stops before any video is made.

Now read `samples/mine/words/*.json` and fix what the transcriber misheard. Then change labels, bets and B-roll in `samples/mine/manifest.json`, and build again:

```sh
npm run sample -- samples/mine/manifest.json
```

`samples/mine` is ignored by git. The takes in `public/samples/default` are not: they are what your visitors watch. To bring the robot back, run `git checkout -- public/samples/default && git clean -f public/samples/default`.

Pressing a key feels instant once the takes are in memory, so keep the film short: a minute or two in all, and `public/samples/default/media` under about 15 MB. A higher `"crf"` in the manifest makes smaller files.

## The manifest

Write one by hand when you want more than the short way gives, such as several cameras on one sound take. `samples/default/manifest.json` is a complete example.

```json
{
  "id": "my_film",
  "title": "My Film",
  "argument": "The one thing it says.",
  "width": 1280, "height": 720, "fps": 24,
  "out": "public/samples/default",
  "assets": [
    { "id": "hook_a", "label": "Calm open", "kind": "av", "file": "takes/hook_a.mov", "words": "words/hook_a.json" },
    { "id": "hook_b", "label": "Loud open", "kind": "av", "file": "takes/hook_b.mov", "words": "words/hook_b.json" },
    { "id": "main", "label": "Main take", "kind": "av", "file": "takes/main.mov", "words": "words/main.json" },
    { "id": "hands", "label": "Hands", "kind": "video", "file": "takes/hands.mov" }
  ],
  "slots": [
    { "switch": "sw_hook", "label": "Hook", "options": [
      { "key": "calm", "label": "Calm open", "sound": "hook_a", "picture": "hook_a" },
      { "key": "loud", "label": "Loud open", "sound": "hook_b", "picture": "hook_b" }
    ] },
    { "switch": "sw_body", "label": "Body", "options": [
      { "key": "full", "label": "Everything", "sound": "main", "picture": "main" },
      { "key": "short", "label": "First ten seconds", "sound": "main", "picture": "main", "in": 0, "out": 10 }
    ] }
  ],
  "overlays": [
    { "id": "hands", "label": "Hands", "options": ["sw_body/full"], "asset": "hands", "line": "l2", "word": 3, "duration": 2 }
  ],
  "cuts": [
    { "id": "full", "name": "Full", "bet": "Let it breathe.", "switches": { "sw_hook": "calm", "sw_body": "full" }, "render": "renders/full.mp4" },
    { "id": "fast", "name": "Fast", "bet": "Say it once.", "switches": { "sw_hook": "loud", "sw_body": "short" }, "render": "renders/fast.mp4" }
  ]
}
```

- **Options** take a time range with `in` and `out` in seconds, or a list of transcript `lines`, or the whole take.
- **Overlays** hang on a word. When a cut drops the word, the overlay goes with it.
- **Trunk slots** (`"trunk": true`) are for several cameras on one sound take. Record the sound as its own `audio` asset and give each option a different `picture`.

## Transcripts

`words` accepts word timings in any of these forms:

- whisper.cpp JSON: `whisper-cli -m model.bin -f take.wav -ojf`
- OpenAI `verbose_json` with word timestamps
- altcuts's own files, as in `samples/default/words`

Lines from the first two are numbered `l1`, `l2` and so on.

## About the bundled film

Its three cuts, **Opus 5.6**, **GPT 6.3 Astra** and **Gemini Neon**, were edited by hand and named after models. The names are labels in the manifest, not a claim about what those models produced.

It is original. The presenter and the sets are drawn with three.js in `scripts/footage`, and the script was written for this project. The voice is a macOS system voice rendered on a Mac. Check that its terms fit your use before you reuse the audio, or record your own: the manifest above is all it takes.
