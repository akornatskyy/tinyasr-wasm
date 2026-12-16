# tinyasr-wasm

[![tests](https://github.com/akornatskyy/tinyasr-wasm/actions/workflows/tests.yml/badge.svg)](https://github.com/akornatskyy/tinyasr-wasm/actions/workflows/tests.yml) [![npm version](https://badge.fury.io/js/tinyasr-wasm.svg)](https://www.npmjs.com/package/tinyasr-wasm)

Node.js / browser wrapper for [tinyasr](https://github.com/dkaraush/tinyasr), a
tiny WebAssembly speech recognizer with language identification.

## Features

- Zero runtime dependencies
- Works in Node.js (>=24) and browsers
- Automatic language detection or explicit language
- Streaming token callbacks
- Streams large WAV files in chunks instead of loading them into memory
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

### Large files (streaming)

`detectLanguage` and `transcribe` also accept an `AsyncIterable<Float32Array>`.
`decodeAudioStream` produces one from a WAV, reading through
`read(into, offset)`, which fills `into` and returns the bytes read. Memory
stays flat regardless of file size:

```ts
import {promises as fs} from 'node:fs';
import {decodeAudioStream, transcribe} from 'tinyasr-wasm';

const fh = await fs.open('audio.wav');
try {
  const chunks = decodeAudioStream(async (into, pos) => {
    const {bytesRead} = await fh.read(into, 0, into.length, pos);
    return bytesRead;
  });
  await transcribe(chunks, 'auto', {
    onWord: (w) => process.stdout.write(w.text + ' '),
  });
} finally {
  await fh.close();
}
```

In a browser, read from a `Blob`:
`async (into, o) => { const b = new Uint8Array(await file.slice(o, o + into.length).arrayBuffer()); into.set(b); return b.length; }`.

A stream is consumed once, so create a new one per call.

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

### `decodeAudioStream(read, seconds?): AsyncGenerator<Float32Array>`

Streams a 16 kHz mono 16-bit WAV (44-byte header) as float chunks (5 s each),
optionally only the first `seconds`. `read(into, offset)` fills `into` with
bytes at `offset` and resolves to the count read (fewer at EOF).

### `detectLanguage(pcm: Pcm, signal?: AbortSignal): Promise<Lang>`

Detects the spoken language from the first ~20 s of speech. For a stream, reads
60 s at a time (doubling) until it holds 20 s of speech or ends; the noise
floor is then estimated from that prefix only.

- **Returns:** `Lang`; `lang` is the best supported language (falls back to `en`).

### `transcribe(pcm, lang = 'auto', options?): Promise<void>`

Transcribes PCM, delivering results through callbacks.

- **Parameters:**
  - `pcm`: `Pcm` (16 kHz mono `Float32Array` or stream of chunks)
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
type Pcm = Float32Array | AsyncIterable<Float32Array>;
type Lang = {
  lang: string;
  top: {l: string; q: number}[]; // sorted by q
  speech: number; // seconds of speech analysed (max 20)
};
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
