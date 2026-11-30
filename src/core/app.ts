import universitiesMeta from '../../data/universities.meta.json';
import type { CoreApi } from './contracts';
import { createCoreApi } from './coreApi';
import {
  TauriHttpClient,
  TauriSettingsStore,
  createTauriSqlClient,
  tauriProfile,
  tauriSecrets,
} from './adapters/tauri';
import { RorStore } from './grounding/rorStore';
import { SqlPageCache } from '@/store/pageCache';
import { pruneCaches, startPruneTimer } from '@/store/prune';

let ready: Promise<CoreApi> | null = null;

interface UniversitiesMeta {
  splits: Record<string, { file: string; records: number }>;
}

// Static map so Vite emits each split file as a hashed build asset; the keys
// resolve to runtime URLs only for the files meta actually lists. bun's test
// runner has no import.meta.glob, so fall back to an empty map there (loadRor
// is not exercised under bun test).
type SplitLoader = () => Promise<string>;
const splitUrls: Record<string, SplitLoader> =
  typeof import.meta.glob === 'function'
    ? import.meta.glob<string>('/data/universities-*.json', {
        query: '?url',
        import: 'default',
        eager: false,
      })
    : {};

// Parses the meta JSON inline (394 B) and fetches only the split files it
// lists, all in parallel, so startup parses N smaller JSON arrays concurrently
// instead of one 11 MB file (and future rounds can lazy-load continents). A
// failed split fetch throws, same as the monolithic load did.
async function loadRor(): Promise<RorStore> {
  const meta = universitiesMeta as UniversitiesMeta;
  const parts = await Promise.all(
    Object.entries(meta.splits).map(async ([continent, split]) => {
      const key = `/data/${split.file}`;
      const loader = splitUrls[key];
      if (!loader) {
        throw new Error(`No build asset for the ROR split file ${split.file}.`);
      }
      return fetch(await loader()).then(async (response) => {
        if (!response.ok) {
          throw new Error(`Could not load the ROR split file ${split.file} (${response.status}).`);
        }
        return { continent, data: await response.json() };
      });
    }),
  );
  return RorStore.fromParts(parts);
}

async function initialize(): Promise<CoreApi> {
  const [ror, sql] = await Promise.all([loadRor(), createTauriSqlClient()]);
  // Fire-and-forget: prune runs now and every 24h; a failed run must not delay
  // the first render (logged, retried by the next tick).
  startPruneTimer(() => pruneCaches(sql));
  return createCoreApi({
    ror,
    deps: {
      http: new TauriHttpClient(),
      secrets: tauriSecrets,
      settings: new TauriSettingsStore(),
      profile: tauriProfile,
      sql,
      pages: new SqlPageCache(sql),
      logger: {
        warn: (message) => console.warn(message),
        error: (message) => console.error(message),
      },
    },
  });
}

function getReady(): Promise<CoreApi> {
  if (!ready) {
    ready = initialize().catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

/**
 * Lazy CoreApi for the Tauri app. The first call loads the ROR file and the
 * SQLite handle; later calls reuse them.
 */
export function createAppCore(): CoreApi {
  return {
    testConnection: async (provider) => (await getReady()).testConnection(provider),
    listModels: async (provider) => (await getReady()).listModels(provider),
    counselor: {
      start: async () => (await getReady()).counselor.start(),
      send: async (sessionId, text, onToken, opts) =>
        (await getReady()).counselor.send(sessionId, text, onToken, opts),
      careers: async (sessionId, weights) =>
        (await getReady()).counselor.careers(sessionId, weights),
      updateNotes: async (sessionId) => (await getReady()).counselor.updateNotes(sessionId),
    },
    finder: {
      search: async (input, onEvent, opts) => (await getReady()).finder.search(input, onEvent, opts),
      detail: async (rorId, program, options) =>
        (await getReady()).finder.detail(rorId, program, options),
    },
  };
}
