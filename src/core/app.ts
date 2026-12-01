import type { CoreApi } from './contracts';
import { createCoreApi } from './coreApi';
import {
  TauriHttpClient,
  TauriSettingsStore,
  tauriProfile,
  tauriSecrets,
} from './adapters/tauri';
import { tauriFetchPort } from './adapters/fetchPort';
import { TauriRegistryStore } from './adapters/tauriRegistry';
import { RorStore } from './grounding/rorStore';
import { TauriCounselorStore } from '@/store/counselor';
import { TauriPageCache } from '@/store/pageCache';
import { TauriProgrammeDetailStore } from '@/store/programmeDetail';
import { pruneCaches, startPruneTimer } from '@/store/prune';

let ready: Promise<CoreApi> | null = null;

async function initialize(): Promise<CoreApi> {
  // The university registry is a read-only SQLite file behind Rust (see
  // src-tauri/src/registry.rs): constructing this store is free, and the first
  // query opens the file off the UI thread. No JSON is fetched or parsed here.
  const ror = new RorStore(new TauriRegistryStore());
  // Fire-and-forget: prune runs now and every 24h; a failed run must not delay
  // the first render (logged, retried by the next tick).
  startPruneTimer(() => pruneCaches());
  return createCoreApi({
    ror,
    fetch: tauriFetchPort,
    fetchPort: tauriFetchPort,
    programmeCache: new TauriProgrammeDetailStore(),
    deps: {
      http: new TauriHttpClient(),
      secrets: tauriSecrets,
      settings: new TauriSettingsStore(),
      profile: tauriProfile,
      counselorStore: new TauriCounselorStore(),
      pages: new TauriPageCache(),
      logger: {
        warn: (message) => console.warn(message),
        error: (message) => console.error(message),
      },
    },
  });
}

export function createAppCore(): CoreApi {
  return {
    testConnection: async (provider) => (await getReady()).testConnection(provider),
    listModels: async (provider) => (await getReady()).listModels(provider),
    counselor: {
      start: async () => (await getReady()).counselor.start(),
      send: async (sessionId, text, onToken, opts) =>
        (await getReady()).counselor.send(sessionId, text, onToken, opts),
      careers: async (sessionId, weights, opts) =>
        (await getReady()).counselor.careers(sessionId, weights, opts),
    },
    finder: {
      search: async (input, onEvent, opts) => (await getReady()).finder.search(input, onEvent, opts),
      programme: async (row, onEvent, options) =>
        (await getReady()).finder.programme(row, onEvent, options),
    },
  };
}

function getReady(): Promise<CoreApi> {
  if (!ready) {
    const pending = initialize();
    ready = pending.catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}
