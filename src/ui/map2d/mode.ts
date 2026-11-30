import { create } from 'zustand';
import { getSetting, setSetting } from '@/store/settings';

export type MapMode = '3d' | '2d';

interface MapModeState {
  mode: MapMode;
  /** True once the saved choice has been read (or the read failed). */
  ready: boolean;
  setMode(mode: MapMode): Promise<void>;
}

const CACHE_KEY = 'uniworld.map-mode';

function isMode(value: unknown): value is MapMode {
  return value === '3d' || value === '2d';
}

/** Cached synchronously so the first Finder paint already has the chosen mode; database is authoritative. */
function readCachedMode(): MapMode {
  try {
    const value = window.localStorage.getItem(CACHE_KEY);
    return isMode(value) ? value : '3d';
  } catch {
    return '3d';
  }
}

function cacheMode(mode: MapMode): void {
  try {
    window.localStorage.setItem(CACHE_KEY, mode);
  } catch {
    // Storage can be blocked; the database row is still written.
  }
}

/** The app starts in 3D on first run and remembers the student's choice afterwards. */
export const useMapMode = create<MapModeState>((set) => ({
  mode: readCachedMode(),
  ready: false,

  async setMode(mode) {
    cacheMode(mode);
    set({ mode, ready: true });
    try {
      await setSetting('map_mode', mode);
    } catch {
      // The choice is already applied and cached; a failed database write must not break the UI.
    }
  },
}));

let initStarted = false;

/** Reads the saved mode once per session and applies it unless the student already toggled. */
export async function initMapMode(): Promise<void> {
  if (initStarted) return;
  initStarted = true;
  const before = useMapMode.getState();
  try {
    const saved = await getSetting('map_mode');
    if (isMode(saved) && useMapMode.getState().mode === before.mode) {
      cacheMode(saved);
      useMapMode.setState({ mode: saved, ready: true });
    } else {
      useMapMode.setState({ ready: true });
    }
  } catch {
    useMapMode.setState({ ready: true });
  }
}
