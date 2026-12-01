/**
 * AI configuration changes (default provider, model choice, API key) and their listeners.
 *
 * The stores that write a setting or an API key announce the change here; the counselor
 * subscribes and drops the clients it cached, so the next job reads the new provider, model and
 * key instead of reusing a stale client for the rest of the session.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Subscribes to AI configuration changes; the return value unsubscribes. */
export function onAiConfigChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Announces an AI setting or key change. Call it after the write succeeded. */
export function notifyAiConfigChanged(): void {
  for (const listener of [...listeners]) listener();
}
