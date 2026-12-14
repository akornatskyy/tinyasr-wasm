# tinyasr-wasm

[![tests](https://github.com/akornatskyy/tinyasr-wasm/actions/workflows/tests.yml/badge.svg)](https://github.com/akornatskyy/tinyasr-wasm/actions/workflows/tests.yml) [![npm version](https://badge.fury.io/js/tinyasr-wasm.svg)](https://www.npmjs.com/package/tinyasr-wasm)

Node.js / browser wrapper for [tinyasr](https://github.com/dkaraush/tinyasr), a
tiny WebAssembly speech recognizer with language identification.

## Features

- Zero runtime dependencies
- Works in Node.js (>=24) and browsers
- Automatic language detection or explicit language
- Streaming token callbacks
- Cancellation via `AbortSignal`
- Assets are downloaded on first use (pinned commit, SHA-256 verified) and cached

## Install

```sh
npm install tinyasr-wasm
```

## Usage

Input must be 16 kHz mono audio (16-bit WAV); it is not resampled.

### Detect language

```ts
import {promises as fs} from 'node:fs';
import {decodeAudio, detectLanguage} from 'tinyasr-wasm';

const pcm = decodeAudio(await fs.readFile('audio.wav'));
const {lang, top} = await detectLanguage(pcm);
console.log(lang, top[0]); // 'en' {l: 'en', q: 0.98}
```

### Transcribe

```ts
import {promises as fs} from 'node:fs';
import {decodeAudio, transcribe} from 'tinyasr-wasm';

const pcm = decodeAudio(await fs.readFile('audio.wav'));
await transcribe(pcm, 'auto', {
  onLanguage: ({lang, top}) => console.error(lang, top),
  onWord: (w) => process.stdout.write(w.text + ' '),
});
```

### Converting other formats with ffmpeg

Convert any audio/video (mp3, webm, mp4, ...) to 16 kHz mono WAV:

```sh
ffmpeg -i input.webm -ar 16000 -ac 1 -c:a pcm_s16le \
  -map_metadata -1 -bitexact audio.wav
```

### CLI

```sh
npx tinyasr-wasm detect-language audio.wav
npx tinyasr-wasm transcribe [-l auto|en|uk|...] [-t txt|srt] audio.wav
npx tinyasr-wasm download [-l en|uk|...]...
```

`download` preloads the shared assets (wasm, VAD, language ID) plus the models
for each `-l` language (repeatable; all languages if omitted) into the cache,
e.g. for offline use or Docker images.

## API Reference

### `decodeAudio(buf: Uint8Array): Float32Array`

Decodes a 16 kHz mono 16-bit WAV (44-byte header) to float PCM. No resampling.

### `detectLanguage(pcm: Float32Array, signal?: AbortSignal): Promise<Lang>`

Detects the spoken language from the first ~20 s of speech.

- **Returns:** `Lang`; `lang` is the best supported language (falls back to `en`).

### `transcribe(pcm, lang = 'auto', options?): Promise<void>`

Transcribes PCM, delivering results through callbacks.

- **Parameters:**
  - `pcm`: 16 kHz mono `Float32Array`
  - `lang`: `'auto'` or a language code (see `languages`)
  - `options`: `TranscribeOptions`
- **Throws:** `unsupported language: <code>`, or `signal.reason` if aborted

Pass `options.signal` to cancel. It is checked between steps and audio chunks
and cancels downloads (a cancelled download is retried on the next call).
Aborting mid-recognition only takes effect at the next
chunk boundary.

### `languages: string[]`

Supported language codes.

### Types

```ts
type Lang = {lang: string; top: {l: string; q: number}[]}; // top sorted by q
type Word = {text: string; start: number; end?: number};
type TranscribeOptions = {
  onLanguage?: (l: Lang) => void; // fires when lang is 'auto'
  onWord?: (w: Word) => void;
  signal?: AbortSignal; // rejects with signal.reason when aborted
};
```

## Environment variables (Node.js)

| Variable | Description |
| - | - |
| `TINYASR_WASM_BASE_URL` | Base URL assets are downloaded from. Default: upstream raw GitHub URL at the pinned commit. |
| `TINYASR_WASM_CACHE_DIR` | Cache directory for downloaded assets. Default: `<user cache>/tinyasr-wasm` (`%LOCALAPPDATA%` on Windows, `~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux). |

## Third-party notices

This package does not redistribute any third-party files. On first use it
downloads them (pinned commit, SHA-256 verified) into a per-user cache; they
remain under their own licenses:

- [tinyasr](https://github.com/dkaraush/tinyasr) (WASM builds and models) - Apache 2.0
- [Silero VAD](https://github.com/snakers4/silero-vad) - MIT
- Models were trained on [YODAS v3](https://huggingface.co/datasets/espnet/yodas3) - CC BY 3.0

Not affiliated with or endorsed by the tinyasr authors.
