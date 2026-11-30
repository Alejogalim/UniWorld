import type { CoreApi, FetchPort, Provider } from './contracts';
import { Counselor } from './counselor/index';
import { listProviderModels, testProviderConnection } from './ai/index';
import { createSearchEngine } from './search/index';
import type { RorStore } from './grounding/rorStore';
import type { CoreDeps } from './ports';
import { SqlCounselorStore } from '../store/counselor';

export interface CoreApiOptions {
  deps: CoreDeps;
  ror: RorStore;
  /** Source-first finder transport: Rust HTTP + hidden-webview fetch in the app. */
  fetch: FetchPort;
}

export function createCoreApi(options: CoreApiOptions): CoreApi {
  const deps: CoreDeps = {
    ...options.deps,
    counselorStore:
      options.deps.counselorStore ??
      (options.deps.sql ? new SqlCounselorStore(options.deps.sql) : undefined),
  };

  const counselorStore = deps.counselorStore;
  if (!counselorStore) {
    throw new Error('createCoreApi needs a counselor store or a SqlClient');
  }
  const counselor = new Counselor(deps, counselorStore);
  const finder = createSearchEngine({ deps, fetch: options.fetch, logger: deps.logger });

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
    },
  };
}
