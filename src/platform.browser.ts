// Browser: fixed CDN base URL; persistence is left to the HTTP cache.
import manifest from './manifest.json' with {type: 'json'};

export const baseUrl = `https://raw.githubusercontent.com/dkaraush/tinyasr/${
  manifest.commit
}/`;

export const store = {
  get: async (_name: string): Promise<Uint8Array | undefined> => undefined,
  put: async (_name: string, _bytes: Uint8Array) => {},
};
