import { useEffect, useRef, type RefObject } from 'react';
import { countSlowWindows, MIN_WINDOW_FRAMES, SLOW_WINDOWS_TO_SUGGEST, WINDOW_FRAMES } from './perfHint';

interface GlobePerfHintOptions {
  /** The Finder scene root: the globe canvas and the dock are both inside it. */
  target: RefObject<HTMLElement | null>;
  /** Sampling only runs in 3D, while the suggestion is still relevant. */
  enabled: boolean;
  onSuggest: () => void;
}

/** The pointer moving inside the dock or over the mode switch is not a globe interaction. */
const IGNORE_SELECTOR = '[data-finder-dock],[data-map-mode],[data-perf-hint]';
/** Stop a window that has gone quiet; short windows are ignored by the rule. */
const QUIET_MS = 1200;
/** A beat between windows so one long drag cannot be counted twice in a row. */
const COOLDOWN_MS = 700;

/**
 * Watches the first real globe interactions and calls `onSuggest` after two ~60-frame
 * windows whose p95 frame interval is over the budget. It measures; it never switches mode.
 */
export function useGlobePerfHint({ target, enabled, onSuggest }: GlobePerfHintOptions) {
  const suggest = useRef(onSuggest);
  suggest.current = onSuggest;

  useEffect(() => {
    const el = target.current;
    if (!el || !enabled) return;
    let raf = 0;
    let last = 0;
    let lastInput = 0;
    let intervals: number[] = [];
    let slowWindows = 0;
    let done = false;
    let cooldownUntil = 0;

    const finish = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      slowWindows = countSlowWindows(slowWindows, intervals);
      if (slowWindows >= SLOW_WINDOWS_TO_SUGGEST) {
        done = true;
        suggest.current();
      }
      intervals = [];
      last = 0;
      cooldownUntil = performance.now() + COOLDOWN_MS;
    };

    const tick = (now: number) => {
      raf = 0;
      if (last) intervals.push(now - last);
      last = now;
      if (
        intervals.length >= WINDOW_FRAMES ||
        (performance.now() - lastInput > QUIET_MS && intervals.length >= MIN_WINDOW_FRAMES)
      ) {
        finish();
        return;
      }
      raf = requestAnimationFrame(tick);
    };

    const begin = () => {
      if (done || raf || performance.now() < cooldownUntil) return;
      intervals = [];
      last = 0;
      lastInput = performance.now();
      raf = requestAnimationFrame(tick);
    };

    const onInput = (event: Event) => {
      const source = event.target;
      if (source instanceof Element && source.closest(IGNORE_SELECTOR)) return;
      lastInput = performance.now();
      begin();
    };

    el.addEventListener('pointerdown', onInput, { passive: true });
    el.addEventListener('pointermove', onInput, { passive: true });
    el.addEventListener('wheel', onInput, { passive: true });
    el.addEventListener('touchmove', onInput, { passive: true });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      el.removeEventListener('pointerdown', onInput);
      el.removeEventListener('pointermove', onInput);
      el.removeEventListener('wheel', onInput);
      el.removeEventListener('touchmove', onInput);
    };
  }, [target, enabled]);
}
