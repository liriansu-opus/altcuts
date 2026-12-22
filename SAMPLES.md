# Replacing the bundled film

The film you see first is built from a manifest. Point the manifest at your own takes, run one command, and cutroom opens on your film.

```sh
npm run sample -- samples/mine/manifest.json
```

The command makes every take the same size and frame rate, reads the transcripts, writes a real `film.cut`, and renders one MP4 per named cut. It needs [ffmpeg](https://ffmpeg.org).

To replace the film the app opens with, set `"out": "public/samples/default"` in your manifest.

## What to record

- The same opening said two or three different ways. These become the options of the first slot.
- One main take, ideally from more than one camera.
- Two endings.
- A few silent shots to use as B-roll.

## The manifest

`samples/default/manifest.json` is a complete example.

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

- whisper.cpp JSON: `whisper-cli -m model.bin -f take.wav -oj -ml 1`
- OpenAI `verbose_json` with word timestamps
- cutroom's own files, as in `samples/default/words`

Lines from the first two are numbered `l1`, `l2` and so on.

## About the bundled film

It is original. The presenter and the sets are drawn with three.js in `scripts/footage`, and the script was written for this project. The voice is a macOS system voice rendered on a Mac. Check that its terms fit your use before you reuse the audio, or record your own: the manifest above is all it takes.
