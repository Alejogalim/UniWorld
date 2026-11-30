import type { CoreApi } from './contracts';
import { createCoreApi } from './coreApi';
import {
  TauriHttpClient,
  TauriSettingsStore,
  createTauriSqlClient,
  tauriProfile,
  tauriSecrets,
} from './adapters/tauri';
import { TauriRegistryStore } from './adapters/tauriRegistry';
import { RorStore } from './grounding/rorStore';
import { SqlPageCache } from '@/store/pageCache';
import { pruneCaches, startPruneTimer } from '@/store/prune';

let ready: Promise<CoreApi> | null = null;

async function initialize(): Promise<CoreApi> {
  const sql = await createTauriSqlClient();
  // The university registry is a read-only SQLite file behind Rust (see
  // src-tauri/src/registry.rs): constructing this store is free, and the first
  // query opens the file off the UI thread. No JSON is fetched or parsed here.
  const ror = new RorStore(new TauriRegistryStore());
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

/** Lazy CoreApi for the Tauri app: the first call opens the SQLite handle, later calls reuse it. */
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
      programme: async (row, onEvent, options) =>
        (await getReady()).finder.programme(row, onEvent, options),
    },
  };
}
