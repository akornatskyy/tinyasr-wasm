#!/usr/bin/env node
// Usage: tinyasr-wasm detect-language <audio>
//        tinyasr-wasm download [-l lang]... (default: all languages)
//        tinyasr-wasm transcribe [-l lang] [-t txt|srt] <audio>
// audio: 16 kHz mono .wav (not resampled)
import {promises as fs} from 'node:fs';
import {parseArgs} from 'node:util';
import {languages, preload} from './assets.ts';
import {
  decodeAudioStream,
  detectLanguage,
  transcribe,
  type Word,
} from './index.ts';

const usage =
  `usage:
  tinyasr-wasm detect-language <audio.wav>
  tinyasr-wasm transcribe [-l, --language auto|en|uk|...] ` +
  `[-t, --output-format txt|srt] <audio.wav>
  tinyasr-wasm download [-l, --language en|uk|...]... (default: all)`;

const ts = (s: number) => {
  const ms = Math.round(s * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(
    Math.floor(ms / 1000) % 60,
  )},${p(ms % 1000, 3)}`;
};

// cues break after sentence-ending punctuation or 10 words; printed as they
// complete
const srtWriter = () => {
  let cur: Word[] = [];
  let held: Word[] | undefined; // finished cue still waiting for an end time
  let n = 0;
  const out = (c: Word[], end: number) =>
    process.stdout.write(
      `${++n}
${ts(c[0].start)} --> ${ts(end)}
${c.map((w) => w.text).join(' ')}

`,
    );
  const cue = (c: Word[]) => {
    const end = c[c.length - 1].end;
    if (end !== undefined) out(c, end);
    else held = c;
  };
  return {
    word(w: Word) {
      if (held) {
        out(held, w.start);
        held = undefined;
      }

      cur.push(w);
      if (cur.length >= 10 || /[.!?]$/.test(w.text)) {
        cue(cur);
        cur = [];
      }
    },
    done() {
      if (cur.length) cue(cur);
      if (held) out(held, held[held.length - 1].start + 1);
    },
  };
};

const txtWriter = () => ({
  word: (w: Word) => process.stdout.write(w.text + ' '),
  done: () => process.stdout.write('\n'),
});

async function withAudioStream<T>(
  file: string,
  fn: (chunks: ReturnType<typeof decodeAudioStream>) => Promise<T>,
) {
  const fh = await fs.open(file);
  try {
    return await fn(
      decodeAudioStream(async (into, pos) => {
        const {bytesRead} = await fh.read(into, 0, into.length, pos);
        return bytesRead;
      }),
    );
  } finally {
    await fh.close();
  }
}

async function detectLanguageCmd(file: string) {
  const {top} = await withAudioStream(file, detectLanguage);
  console.log(JSON.stringify({language: top[0].l, probability: top[0].q}));
}

async function transcribeCmd(
  file: string,
  language: string,
  fmt: 'txt' | 'srt',
) {
  const w = fmt === 'srt' ? srtWriter() : txtWriter();
  await withAudioStream(file, (chunks) =>
    transcribe(chunks, language, {
      onLanguage: ({lang}) => console.error('language:', lang),
      onWord: w.word,
    }),
  );
  w.done();
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const {values, positionals} = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      language: {type: 'string', short: 'l', multiple: true},
      'output-format': {type: 'string', short: 't', default: 'txt'},
    },
  });
  if (cmd === 'download') {
    await preload(values.language ?? languages);
    return;
  }

  const [file] = positionals;
  const fmt = values['output-format'];
  if (
    !file ||
    (cmd !== 'detect-language' && cmd !== 'transcribe') ||
    (fmt !== 'txt' && fmt !== 'srt')
  ) {
    console.error(usage);
    process.exit(1);
  }

  if (cmd === 'detect-language') {
    await detectLanguageCmd(file);
  } else {
    await transcribeCmd(file, values.language?.at(-1) ?? 'auto', fmt);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
