import type { CoreApi } from '@/core/contracts';
import { createAppCore } from '@/core/app';

/** The single CoreApi the UI talks to; the Tauri-backed core opens SQLite on first use. */
export const core: CoreApi = createAppCore();
