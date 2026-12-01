import type { CoreApi, FetchPort, FetchResult, Provider } from './contracts';
import { Counselor } from './counselor/index';
import { listProviderModels, testProviderConnection } from './ai/index';
import { createProgrammeDetail, type ProgrammeDetailCache } from './detail/index';
import { createSearchEngine } from './search/index';
import { sourcesFor } from './sources/routing';
import type { RorStore } from './grounding/rorStore';
import type { CoreDeps } from './ports';

/**
 * A `FetchPort` for the Bachelorsportal page: plain HTTP through the app's
 * client, and the Tauri hidden webview loaded only when a BP page is actually
 * opened (so scripts and tests never import the Tauri API).
 */
function defaultFetchPort(deps: CoreDeps): FetchPort {
  return {
    async http(url, init): Promise<FetchResult> {
      const response = await deps.http.fetch(url, init);
      return { status: response.status, url: response.url ?? url, text: await response.text() };
    },
    async webview(url, script, opts) {
      const { tauriFetchPort } = await import('./adapters/fetchPort');
      return tauriFetchPort.webview(url, script, opts);
    },
  };
}

export interface CoreApiOptions {
  deps: CoreDeps;
  ror: RorStore;
  /** Source-first finder transport: Rust HTTP + hidden-webview fetch in the app. */
  fetch: FetchPort;
  /** Webview port for Bachelorsportal programme pages; the Tauri one is loaded lazily by default. */
  fetchPort?: FetchPort;
  /** Programme detail cache (the app passes the Rust-backed one). */
  programmeCache?: ProgrammeDetailCache;
}

export function createCoreApi(options: CoreApiOptions): CoreApi {
  const { ror } = options;
  const deps: CoreDeps = options.deps;

  const counselorStore = deps.counselorStore;
  if (!counselorStore) {
    throw new Error('createCoreApi needs a counselor store');
  }
  const counselor = new Counselor(deps, counselorStore);
  const finder = createSearchEngine({
    deps,
    fetch: options.fetch,
    logger: deps.logger,
    // The app wires its keychain in: the College Scorecard key comes from Settings → Data sources.
    route: (code) => sourcesFor(code, { secrets: deps.secrets }),
  });

  const programmeStore = options.programmeCache;
  const programmeDetail = createProgrammeDetail({
    deps,
    ror,
    cache: programmeStore,
    profile: () => deps.profile.get(),
    fetchPort: options.fetchPort ?? defaultFetchPort(deps),
    now: deps.now,
  });

  return {
    testConnection: (provider: Provider) => testProviderConnection(provider, deps),
    listModels: (provider: Provider) => listProviderModels(provider, deps),
    counselor: {
      start: () => counselor.start(),
      send: (
        sessionId: number,
        text: string,
        onToken?: (token: string) => void,
        opts?: { signal?: AbortSignal },
      ) => counselor.send(sessionId, text, onToken, opts),
      careers: (sessionId, weights, opts) => counselor.careers(sessionId, weights, opts),
    },
    finder: {
      search: (input, onEvent, opts) => finder.search(input, onEvent, opts),
      programme: (row, onEvent, opts) => programmeDetail.programme(row, onEvent, opts),
    },
  };
}
