/**
 * Frame-time sampling for the automatic "try 2D" suggestion (master plan W2.A).
 *
 * The WebKitGTK GPU name is unreliable, so the app measures: during the first real globe
 * interactions it watches the frame cadence, takes the p95 of each ~60-frame window, and
 * after two slow windows suggests the 2D map. It never switches by itself.
 *
 * Pure functions only, so the rule can be tested without a browser.
 */

/** A frame slower than this (42 fps) is where dragging starts to feel heavy. */
export const HEAVY_FRAME_MS = 24;
/** Windows with fewer frames say more about the vsync clock than about the device. */
export const MIN_WINDOW_FRAMES = 20;
export const WINDOW_FRAMES = 60;
/** Two slow windows are needed: one hitch or a background tab is not a slow device. */
export const SLOW_WINDOWS_TO_SUGGEST = 2;

/** Nearest-rank percentile; 0 for an empty sample. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

/** p95 of the frame intervals in a window. */
export function windowP95(intervals: readonly number[]): number {
  return percentile(intervals, 95);
}

/** Whether one measurement window is slow enough to count toward the suggestion. */
export function isSlowWindow(intervals: readonly number[]): boolean {
  return intervals.length >= MIN_WINDOW_FRAMES && windowP95(intervals) > HEAVY_FRAME_MS;
}

/** Slow-window count after this window: fast windows leave the count where it was. */
export function countSlowWindows(current: number, intervals: readonly number[]): number {
  return current + (isSlowWindow(intervals) ? 1 : 0);
}
