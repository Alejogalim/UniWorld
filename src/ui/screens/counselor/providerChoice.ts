import type { Provider } from '@/core/contracts';

export const SESSION_PROVIDERS: readonly Provider[] = ['openrouter', 'opencode', 'commandcode'];

/**
 * The provider a session should use, given the user's `default_provider` setting and which keys
 * exist. Returns null when the setting is unset, unknown, or its key is missing (then the session keeps its provider).
 */
export function chooseSessionProvider(
  setting: string | null,
  hasKey: (provider: Provider) => boolean,
): Provider | null {
  if (!setting || !(SESSION_PROVIDERS as readonly string[]).includes(setting)) return null;
  return hasKey(setting as Provider) ? (setting as Provider) : null;
}

/** The provider a failed call can switch to. CommandCode has no web search, so it falls back to OpenRouter. */
export function otherProvider(provider: Provider): Provider {
  return provider === 'openrouter' ? 'opencode' : 'openrouter';
}
