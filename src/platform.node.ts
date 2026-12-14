// Node: base URL from env, assets cached on disk per user.
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import manifest from './manifest.json' with {type: 'json'};

const {commit} = manifest;
const home = os.homedir();

export const baseUrl =
  process.env.TINYASR_WASM_BASE_URL ??
  `https://raw.githubusercontent.com/dkaraush/tinyasr/${commit}/`;

const cacheBase = () => {
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  }

  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Caches');
  }

  return process.env.XDG_CACHE_HOME ?? path.join(home, '.cache');
};

const root =
  process.env.TINYASR_WASM_CACHE_DIR ?? path.join(cacheBase(), 'tinyasr-wasm');

export const store = {
  get: async (name: string) => {
    try {
      return await fs.readFile(path.join(root, name));
    } catch {
      return undefined;
    }
  },
  // Atomic: write temp, then rename (safe against concurrent processes).
  put: async (name: string, bytes: Uint8Array) => {
    const dest = path.join(root, name);
    const part = `${dest}.${process.pid}.part`;
    await fs.mkdir(path.dirname(dest), {recursive: true});

    try {
      await fs.writeFile(part, bytes);
      await fs.rename(part, dest);
    } finally {
      await fs.rm(part, {force: true});
    }
  },
};
