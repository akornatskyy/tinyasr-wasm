// Portable (browser + Node >=24) asset loading: fetch, sha256 verify, gunzip.
// Environment specifics (base URL, persistent cache) live in the "#platform"
import {baseUrl, store} from '#platform';
import manifest from './manifest.json' with {type: 'json'};

const files: Record<string, string> = manifest.files;
const langs: Record<string, string> = manifest.langs;

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

// Verified bytes of a manifest file (e.g. 'models/ko.tzf.gz'), downloaded on
// first use.
export async function fetchAsset(name: string, signal?: AbortSignal) {
  const want = files[name];
  if (!want) {
    throw new Error('unknown asset: ' + name);
  }

  const dot = name.lastIndexOf('.');
  const key = `${name.slice(0, dot)}.${want.slice(0, 8)}${name.slice(dot)}`;
  const cached = await store.get(key);
  if (cached && (await sha256(cached)) === want) {
    return cached;
  }

  const res = await fetch(baseUrl + name, {signal});
  if (!res.ok) {
    throw new Error(`download ${name}: HTTP ${res.status}`);
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  if ((await sha256(bytes)) !== want) {
    throw new Error(`download ${name}: sha256 mismatch`);
  }

  await store.put(key, bytes);
  return bytes;
}

export const gunzip = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer(),
  );

// Model bundle file for a language code (e.g. 'uk', 'uz-Latn'), or undefined.
export const modelFor = (lang: string) =>
  langs[lang] && 'models/' + langs[lang];
export const languages = Object.keys(langs);

// relaxed-simd probe (same as wasm-feature-detect); falls back to plain
// SIMD128 build.
const relaxed = WebAssembly.validate(
  new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1,
    13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11,
  ]),
);
export const wasmAsset = () =>
  relaxed ? 'web/tinyasr-relaxed.wasm' : 'web/tinyasr.wasm';

// Download (and cache) the shared assets plus models for the given languages.
export async function preload(langCodes: string[], signal?: AbortSignal) {
  const names = new Set([
    wasmAsset(),
    'models/silero_vad.onnx.gz',
    'models/tinylid.bin.gz',
  ]);
  for (const l of langCodes) {
    const m = modelFor(l);
    if (!m) throw new Error('unknown language: ' + l);
    names.add(m);
  }

  for (const n of names) {
    console.error('fetching', n);
    await fetchAsset(n, signal);
  }
}
