/** The slice of `window` the pixel-ratio watcher reads; passed in so it can be tested without a DOM. */
export interface PixelRatioHost {
  readonly devicePixelRatio: number;
  matchMedia(query: string): MediaQueryList;
}

/**
 * Watches the display's pixel ratio across monitor switches.
 *
 * A window moving to a display with a different density changes `devicePixelRatio` while its CSS
 * box stays the same, so a `ResizeObserver` never fires: the canvas would keep the backing store
 * of the old display. `(resolution: Xdppx)` matches exactly one ratio; the query's `change` event
 * fires the moment that ratio stops matching, and the watcher re-arms against the new one.
 *
 * Returns the cleanup that detaches the live listener.
 */
export function watchPixelRatio(host: PixelRatioHost, onChange: () => void): () => void {
  let query: MediaQueryList | null = null;

  const listen = () => {
    query?.removeEventListener('change', handle);
    // The uncapped value: how many pixels are worth rasterising is a separate decision, but the
    // query has to follow the display.
    query = host.matchMedia(`(resolution: ${host.devicePixelRatio || 1}dppx)`);
    query.addEventListener('change', handle, { once: true });
  };

  function handle() {
    // `{ once: true }` removed the old listener; re-arm at the ratio the window is on now.
    listen();
    onChange();
  }

  listen();
  return () => {
    query?.removeEventListener('change', handle);
    query = null;
  };
}
