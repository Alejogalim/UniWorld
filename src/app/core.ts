import type { CoreApi } from '@/core/contracts';
import { createAppCore } from '@/core/app';
import { createStubCoreApi } from '@/core/stub';

/**
 * VITE_STUB=1 swaps the real core for the layout stub (no keys, no network);
 * otherwise the Tauri-backed core is used. Static import: stub.ts is tiny.
 */
export const core: CoreApi = import.meta.env.VITE_STUB ? createStubCoreApi() : createAppCore();
