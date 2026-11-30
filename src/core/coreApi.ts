import type { CoreApi, CounselorWeights, FetchPort, FetchResult, Provider } from './contracts';
import { Counselor } from './counselor/index';
import { listProviderModels, testProviderConnection } from './ai/index';
import { createProgrammeDetail, type ProgrammeDetailCache } from './detail/index';
import { createFinder, type FinderApi } from './finder/index';
import type { RorStore } from './grounding/rorStore';
import type { CoreDeps } from './ports';
import { SqlSearchCache } from '../store/search';
import { SqlDetailCache } from '../store/detailCache';
import { SqlCounselorStore } from '../store/counselor';
import {
  SqlProgrammeDetailStore,
  loadProfileAnswers,
  mergeProfileAnswers,
} from '../store/programmeDetail';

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
  /** Webview port for Bachelorsportal programme pages; the Tauri one is loaded lazily by default. */
  fetchPort?: FetchPort;
  /** Programme detail cache; a SQL-backed one is created when `deps.sql` exists. */
  programmeCache?: ProgrammeDetailCache;
}

export function createCoreApi(options: CoreApiOptions): CoreApi {
  const { ror } = options;
  const deps: CoreDeps = {
    ...options.deps,
    searches:
      options.deps.searches ??
      (options.deps.sql ? new SqlSearchCache(options.deps.sql, options.deps.profile) : undefined),
    details:
      options.deps.details ?? (options.deps.sql ? new SqlDetailCache(options.deps.sql) : undefined),
    counselorStore:
      options.deps.counselorStore ??
      (options.deps.sql ? new SqlCounselorStore(options.deps.sql) : undefined),
  };

  const counselorStore = deps.counselorStore;
  if (!counselorStore) {
    throw new Error('createCoreApi needs a counselor store or a SqlClient');
  }
  const counselor = new Counselor(deps, counselorStore);
  const finder: FinderApi = createFinder({ deps, ror });

  const programmeStore =
    options.programmeCache ??
    (deps.sql ? new SqlProgrammeDetailStore(deps.sql) : undefined);
  // Inline "one more answer" fields live beside the profile; both are read here.
  const loadProfile = async () => {
    const profile = await deps.profile.get();
    if (!profile || !deps.sql) return profile;
    return mergeProfileAnswers(profile, await loadProfileAnswers(deps.sql));
  };
  const programmeDetail = createProgrammeDetail({
    deps,
    ror,
    cache: programmeStore,
    profile: loadProfile,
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
      careers: (sessionId: number, weights: CounselorWeights) =>
        counselor.careers(sessionId, weights),
      updateNotes: (sessionId: number) => counselor.updateNotes(sessionId),
    },
    finder: {
      search: (input, onEvent, opts) => finder.search(input, onEvent, opts),
      detail: (rorId: string, program: string, opts) => finder.detail(rorId, program, opts),
      programme: (row, onEvent, opts) => programmeDetail.programme(row, onEvent, opts),
    },
  };
}
