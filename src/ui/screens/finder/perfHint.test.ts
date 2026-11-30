import { describe, expect, test } from 'bun:test';
import {
  countSlowWindows,
  HEAVY_FRAME_MS,
  isSlowWindow,
  MIN_WINDOW_FRAMES,
  percentile,
  SLOW_WINDOWS_TO_SUGGEST,
  windowP95,
} from './perfHint';

const frames = (count: number, ms: number): number[] => Array.from({ length: count }, () => ms);

describe('percentile', () => {
  test('nearest rank picks the expected values', () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5);
    expect(percentile([], 95)).toBe(0);
  });

  test('p95 reports the slow tail', () => {
    const intervals = [...frames(10, 16), ...frames(10, 40)];
    expect(windowP95(intervals)).toBe(40);
  });
});

describe('slow window rule', () => {
  test('a fast 60-frame window is not slow', () => {
    expect(isSlowWindow(frames(60, 16.7))).toBe(false);
  });

  test('a window whose p95 exceeds the budget is slow', () => {
    expect(isSlowWindow(frames(60, HEAVY_FRAME_MS + 1))).toBe(true);
    expect(isSlowWindow(frames(60, HEAVY_FRAME_MS))).toBe(false);
  });

  test('short windows are never counted', () => {
    expect(isSlowWindow(frames(MIN_WINDOW_FRAMES - 1, 80))).toBe(false);
  });

  test('two slow windows are needed, and fast windows do not take them back', () => {
    let count = countSlowWindows(0, frames(60, 40));
    expect(count).toBe(1);
    expect(count >= SLOW_WINDOWS_TO_SUGGEST).toBe(false);
    count = countSlowWindows(count, frames(60, 16.7));
    expect(count).toBe(1);
    count = countSlowWindows(count, frames(60, 40));
    expect(count).toBe(SLOW_WINDOWS_TO_SUGGEST);
  });

  test('a single hitch inside an otherwise fast window is not enough', () => {
    const intervals = [...frames(59, 16), 400];
    // One 400 ms frame in 60 is below the 95th percentile rank.
    expect(isSlowWindow(intervals)).toBe(false);
  });
});
