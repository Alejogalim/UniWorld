import { afterAll, describe, expect, mock, test } from 'bun:test';

/**
 * The mode store is a thin edge over the settings table, so this test mocks both that table and
 * localStorage. It proves the three promises the Finder makes: first run is 3D, a saved choice is
 * restored, and choosing a mode persists it.
 */

const settingsPath = new URL('../../store/settings.ts', import.meta.url).pathname;
let stored: string | null = null;
mock.module(settingsPath, () => ({
  getSetting: async () => stored,
  setSetting: async (_key: string, value: string) => {
    stored = value;
  },
}));

const memory = new Map<string, string>();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    },
  },
});

// A static import cannot work here: mode.ts reads localStorage at module evaluation, so the fake
// window and the mocked settings table must exist before the module is first loaded.
const { initMapMode, useMapMode } = await import('./mode');

afterAll(() => {
  Reflect.deleteProperty(globalThis, 'window');
});

describe('map mode', () => {
  test('starts in 3D, restores a saved 2D choice, and persists new choices', async () => {
    expect(useMapMode.getState().mode).toBe('3d');
    expect(useMapMode.getState().ready).toBe(false);

    stored = '2d';
    await initMapMode();
    expect(useMapMode.getState().mode).toBe('2d');
    expect(useMapMode.getState().ready).toBe(true);
    expect(memory.get('uniworld.map-mode')).toBe('2d');

    await useMapMode.getState().setMode('3d');
    expect(useMapMode.getState().mode).toBe('3d');
    expect(memory.get('uniworld.map-mode')).toBe('3d');
    expect(stored).toBe('3d');
  });
});
