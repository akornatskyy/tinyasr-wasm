// Library: no side effects on import.
import {fetchAsset, gunzip, modelFor, wasmAsset} from './assets.ts';

export {languages} from './assets.ts';

type Wasm = {memory: WebAssembly.Memory; [fn: string]: any};

interface Runtime {
  wasm: Wasm;
  str: (ptr: number) => string | null;
  put: (bytes: Uint8Array) => number;
  cstr: (s: string) => number;
  err: number;
  vad: Uint8Array;
}

/**
 * Decode a 16-bit mono WAV with a 44-byte header (see README for ffmpeg) to
 * Float32Array.
 */
export const decodeAudio = (buf: Uint8Array) => pcm16(buf.subarray(44));

const pcm16 = (bytes: Uint8Array): Float32Array => {
  const length = bytes.length & ~1;
  const samples = new DataView(bytes.buffer, bytes.byteOffset, length);
  const output = new Float32Array(length / 2);
  for (let i = 0; i < output.length; i++) {
    output[i] = samples.getInt16(i * 2, true) / 32768;
  }

  return output;
};

/**
 * Stream a 16-bit mono WAV (44-byte header) as Float32Array chunks via
 * `read(into, offset)` (fills `into`, returns bytes read; fewer at EOF),
 * optionally only the first `seconds`. Never holds more than one chunk.
 */
export async function* decodeAudioStream(
  read: (into: Uint8Array, offset: number) => Promise<number>,
  seconds = Infinity,
): AsyncGenerator<Float32Array> {
  const end = 44 + seconds * 32000;
  const buf = new Uint8Array(CHUNK * 2); // reused; only the Float32 is fresh
  for (let offset = 44; offset < end; offset += buf.length) {
    const n = await read(
      buf.subarray(0, Math.min(buf.length, end - offset)),
      offset,
    );
    if (n < 2) return;

    yield pcm16(buf.subarray(0, n));

    if (n < buf.length) return;
  }
}

/** 16 kHz mono float32 PCM: whole buffer or a stream of chunks. */
export type Pcm = Float32Array | AsyncIterable<Float32Array>;

/**
 * Detect language of `Pcm`. A Float32Array is analysed whole. A chunk stream
 * is read 60 s at a time (doubling) until it holds 20 s of speech or ends,
 * so the noise floor is estimated from that prefix only.
 */
export async function detectLanguage(
  chunks: Pcm,
  signal?: AbortSignal,
): Promise<Lang> {
  if (chunks instanceof Float32Array) return detectPcm(chunks, signal);

  const buf: Float32Array[] = [];
  const run = () => {
    const all = new Float32Array(buf.reduce((n, c) => n + c.length, 0));
    buf.reduce((o, c) => (all.set(c, o), o + c.length), 0);
    return detectPcm(all, signal);
  };

  let limit = 60 * 16000;
  let n = 0;
  let last: Lang | undefined;
  let lastN = -1;
  for await (const c of chunks) {
    buf.push(c);
    n += c.length;
    if (n >= limit) {
      last = await run();
      lastN = n;

      if (last.speech >= 20) return last;
      limit *= 2;
    }
  }

  return lastN === n ? last! : run();
}

/**
 * Top language of the first 20 s of speech (30 ms frames 12 dB over the
 * 10th-percentile noise floor, min -55 dBFS, padded by 7 frames (~210 ms)
 * each side).
 * Top language if q >= 0.4 and supported; else the likeliest supported with
 * q >= 0.1; else en.
 * Returns {lang, top: [{l, q}, ...]} (top sorted by probability).
 */
async function detectPcm(
  pcm: Float32Array,
  signal?: AbortSignal,
): Promise<Lang> {
  signal?.throwIfAborted();
  const {wasm, str, put, err} = await init(signal);
  const hop = 480;
  const frames = Math.floor(pcm.length / hop);
  const db = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let energy = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      energy += pcm[i] * pcm[i];
    }

    db[f] = 10 * Math.log10(energy / hop + 1e-12);
  }

  const floor = [...db].sort((a, b) => a - b)[Math.floor(frames * 0.1)];
  const threshold = Math.max(floor + 12, -55);
  const keep = new Uint8Array(frames);
  for (let f = 0; f < frames; f++) {
    if (db[f] > threshold) {
      keep.fill(1, Math.max(0, f - 7), Math.min(frames, f + 8));
    }
  }

  const kept = keep.reduce((sum, k) => sum + k, 0);
  const speech = new Float32Array(Math.min(320000, kept * hop));
  for (let f = 0, pos = 0; f < frames && pos < speech.length; f++) {
    if (keep[f]) {
      const frame = pcm.subarray(f * hop, (f + 1) * hop);
      speech.set(frame.subarray(0, speech.length - pos), pos);
      pos += hop;
    }
  }

  const lid = await gunzip(await fetchAsset('models/tinylid.bin.gz', signal));
  signal?.throwIfAborted();
  const lidPtr = put(lid);
  const handle = wasm.tinylid_load(lidPtr, lid.length, err, ERR_SIZE);
  wasm.tinyasr_dealloc(lidPtr, lid.length);
  if (!handle) {
    throw new Error(str(err)!);
  }

  const count = wasm.tinylid_num_languages(handle);
  const outPtr = wasm.tinylid_alloc(count * 4);
  const inPtr = put(new Uint8Array(speech.buffer));
  let top: Lang['top'];
  try {
    if (wasm.tinylid_predict(handle, inPtr, speech.length, 16000, 0, outPtr)) {
      throw new Error('tinylid failed');
    }

    const probs = new Float32Array(wasm.memory.buffer, outPtr, count);
    top = [...probs]
      .map((q, i) => ({l: str(wasm.tinylid_language(handle, i))!, q}))
      .sort((a, b) => b.q - a.q);
  } finally {
    wasm.tinylid_dealloc(outPtr, count * 4);
    wasm.tinyasr_dealloc(inPtr, speech.byteLength);
    wasm.tinylid_free(handle);
  }

  const best =
    top[0].q >= 0.4 && modelFor(top[0].l)
      ? top[0]
      : top.find((t) => modelFor(t.l) && t.q >= 0.1);

  return {lang: best?.l ?? 'en', top, speech: speech.length / 16000};
}

export type Lang = {
  lang: string;
  top: {l: string; q: number}[];
  speech: number; // seconds of speech used (max 20)
};

export type Word = {text: string; start: number; end?: number};
export type TranscribeOptions = {
  onLanguage?: (l: Lang) => void;
  onWord?: (w: Word) => void;
  signal?: AbortSignal;
};

/**
 * Transcribe 16 kHz mono float32 PCM. `lang` = 'auto' or a code.
 * Resolves to void: words are delivered via `onWord`; `onLanguage` fires
 * after detection when `lang` is 'auto'.
 */
export async function transcribe(
  pcm: Pcm,
  lang = 'auto',
  {onLanguage, onWord, signal}: TranscribeOptions = {},
) {
  signal?.throwIfAborted();
  let language = lang;
  if (language === 'auto') {
    let detected: Lang;
    if (pcm instanceof Float32Array) {
      detected = await detectLanguage(pcm, signal);
    } else {
      // record what detection consumes, then replay it ahead of the rest
      const it = pcm[Symbol.asyncIterator]();
      const seen: Float32Array[] = [];
      detected = await detectLanguage(
        (async function* () {
          for (let r; !(r = await it.next()).done;) {
            seen.push(r.value);
            yield r.value;
          }
        })(),
        signal,
      );
      pcm = (async function* () {
        for (let c; (c = seen.shift());) yield c; // release replayed chunks
        for (let r; !(r = await it.next()).done;) yield r.value;
      })();
    }

    onLanguage?.(detected);
    language = detected.lang;
  }

  const name = modelFor(language);
  if (!name) {
    throw new Error('unsupported language: ' + language);
  }

  const rt = await init(signal);
  const model = await load(rt, name, signal);
  try {
    signal?.throwIfAborted();
    await run(rt, model, language, pcm, (w) => onWord?.(w), signal);
  } finally {
    rt.wasm.tinyasr_free(model);
  }
}

const ERR_SIZE = 512;
const CHUNK = 80000;

let runtime: Promise<Runtime> | undefined; // lazily initialised wasm runtime

// concurrent callers share one init, so they can see another's abort;
// per-caller signal if it matters
const init = (signal?: AbortSignal) =>
  (runtime ??= (async (): Promise<Runtime> => {
    const [wasmBytes, vadGz] = await Promise.all([
      fetchAsset(wasmAsset(), signal),
      fetchAsset('models/silero_vad.onnx.gz', signal),
    ]);
    const {instance} = await WebAssembly.instantiate(wasmBytes, {
      env: {now: () => performance.now() / 1000},
    });
    signal?.throwIfAborted();
    const wasm = instance.exports as Wasm;
    const mem = () => new Uint8Array(wasm.memory.buffer);

    const str = (ptr: number) => {
      if (!ptr) {
        return null;
      }

      const bytes = mem();
      let end = ptr;

      while (bytes[end]) {
        end++;
      }

      return new TextDecoder().decode(bytes.subarray(ptr, end));
    };

    const put = (bytes: Uint8Array) => {
      const ptr = wasm.tinyasr_alloc(bytes.length);
      mem().set(bytes, ptr);
      return ptr;
    };

    const vad = await gunzip(vadGz);
    signal?.throwIfAborted();

    return {
      wasm,
      str,
      put,
      cstr: (s: string) => put(new TextEncoder().encode(s + '\0')),
      err: wasm.tinyasr_alloc(ERR_SIZE),
      vad,
    };
  })().catch((e) => {
    runtime = undefined; // failed/aborted init must not be cached
    throw e;
  }));

async function load(
  {wasm, str, put, err, vad}: Runtime,
  name: string,
  signal?: AbortSignal,
): Promise<number> {
  const asr = await gunzip(await fetchAsset(name, signal));
  const asrPtr = put(asr);
  const vadPtr = put(vad);
  const model: number = wasm.tinyasr_load(
    asrPtr,
    asr.length,
    vadPtr,
    vad.length,
    err,
    ERR_SIZE,
  );
  wasm.tinyasr_dealloc(asrPtr, asr.length);
  wasm.tinyasr_dealloc(vadPtr, vad.length);
  if (!model) {
    throw new Error(str(err)!);
  }

  return model;
}

async function run(
  {wasm, str, cstr, err}: Runtime,
  model: number,
  lang: string,
  pcm: Pcm,
  emit: (w: Word) => void,
  signal?: AbortSignal,
): Promise<void> {
  const file = wasm.tinyasr_file_new(model, cstr(lang), 1, err, ERR_SIZE);
  if (!file) {
    throw new Error(str(err)!);
  }

  const drain = () => {
    let result: number;
    while ((result = wasm.tinyasr_file_next(file))) {
      for (const word of JSON.parse(str(result)!) as Word[]) {
        emit(word);
      }
    }
  };

  try {
    for await (const chunk of pcm instanceof Float32Array ? slices(pcm) : pcm) {
      signal?.throwIfAborted();
      // alloc may grow memory (detaching old buffers): create the view after it
      const ptr = wasm.tinyasr_alloc(chunk.length * 4);
      new Float32Array(wasm.memory.buffer, ptr, chunk.length).set(chunk);
      wasm.tinyasr_file_push(file, ptr, chunk.length);
      wasm.tinyasr_dealloc(ptr, chunk.length * 4);
      drain();
    }

    wasm.tinyasr_file_finish(file);
    drain();
  } finally {
    wasm.tinyasr_file_free(file);
  }
}

function* slices(pcm: Float32Array) {
  for (let o = 0; o < pcm.length; o += CHUNK) {
    yield pcm.subarray(o, o + CHUNK);
  }
}
