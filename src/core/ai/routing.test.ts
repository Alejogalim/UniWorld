import { describe, expect, it } from 'bun:test';
import {
  CHAT_FALLBACK_MODEL,
  CHAT_MODEL,
  COMMANDCODE_CHAT_FALLBACKS,
  COMMANDCODE_CHAT_MODEL,
  COMMANDCODE_JUDGE_MODEL,
  COMMANDCODE_MODEL,
  JOB_MODELS,
  OPENCODE_MODEL,
} from '../config';
import type { Provider } from '../contracts';
import type { CoreDeps } from '../ports';
import { counselorProvider, resolveJobChoice } from './index';

/** Deps with keys only: the resolver never touches the network. */
function deps(
  keys: Partial<Record<Provider, string | null>>,
  settings: { model?: string | null; provider?: Provider | null } = {},
): CoreDeps {
  return {
    http: {
      fetch: async () => {
        throw new Error('network is not expected in a routing test');
      },
    },
    secrets: { get: async (provider: Provider) => keys[provider] ?? null },
    settings: {
      getModel: async () => settings.model ?? null,
      getDefaultProvider: async () => settings.provider ?? null,
    },
    profile: { get: async () => null },
  } as CoreDeps;
}

describe('resolveJobChoice: chat', () => {
  it('runs chat on CommandCode with the bake-off winner and its fallback chain', async () => {
    const choice = await resolveJobChoice(deps({ commandcode: 'cc-key' }), 'chat');
    expect(choice.provider).toBe('commandcode');
    expect(choice.model).toBe(COMMANDCODE_CHAT_MODEL);
    expect(choice.reasoning).toBe('off');
    expect(choice.fallbacks).toEqual(COMMANDCODE_CHAT_FALLBACKS);
  });

  it('keeps chat on CommandCode even when an OpenRouter key also exists', async () => {
    const choice = await resolveJobChoice(
      deps({ openrouter: 'or-key', commandcode: 'cc-key' }, { provider: 'openrouter' }),
      'chat',
    );
    expect(choice.provider).toBe('commandcode');
    expect(choice.model).toBe(COMMANDCODE_CHAT_MODEL);
  });

  it('falls back to OpenRouter with the fast chat model when only that key exists', async () => {
    const choice = await resolveJobChoice(deps({ openrouter: 'or-key' }), 'chat');
    expect(choice.provider).toBe('openrouter');
    expect(choice.model).toBe(CHAT_MODEL);
    expect(choice.reasoning).toBe('off');
    expect(choice.fallbacks).toEqual([CHAT_FALLBACK_MODEL]);
  });

  it('honours a model picked in Settings on the OpenRouter path', async () => {
    const choice = await resolveJobChoice(deps({ openrouter: 'or-key' }, { model: 'openai/gpt-6-luna' }), 'chat');
    expect(choice.provider).toBe('openrouter');
    expect(choice.model).toBe('openai/gpt-6-luna');
  });

  it('uses OpenCode Go when that is the only key', async () => {
    const choice = await resolveJobChoice(deps({ opencode: 'oc-key' }), 'chat');
    expect(choice.provider).toBe('opencode');
    expect(choice.model).toBe(OPENCODE_MODEL);
  });
});

describe('resolveJobChoice: JSON jobs and the judge', () => {
  it('keeps every JSON job on CommandCode when its key exists', async () => {
    for (const job of ['careers', 'notes', 'plan', 'rank', 'extract'] as const) {
      const choice = await resolveJobChoice(deps({ openrouter: 'or-key', commandcode: 'cc-key' }), job);
      expect(choice.provider).toBe('commandcode');
      expect(choice.model).toBe(COMMANDCODE_MODEL);
    }
  });

  it('runs the judge on the fixed CommandCode judge model', async () => {
    const choice = await resolveJobChoice(deps({ commandcode: 'cc-key' }), 'judge');
    expect(choice.provider).toBe('commandcode');
    expect(choice.model).toBe(COMMANDCODE_JUDGE_MODEL);
  });

  it('keeps the judge off an OpenRouter slug when only OpenRouter exists', async () => {
    const choice = await resolveJobChoice(deps({ openrouter: 'or-key' }), 'judge');
    expect(choice.provider).toBe('openrouter');
    // The CommandCode judge id is not an OpenRouter slug.
    expect(choice.model).toBe(CHAT_MODEL);
  });
});

describe('counselorProvider', () => {
  it('prefers CommandCode so the session matches where chat runs', async () => {
    expect(await counselorProvider(deps({ openrouter: 'or-key', commandcode: 'cc-key' }))).toBe('commandcode');
  });

  it('keeps an explicit OpenCode Go choice', async () => {
    const choice = await counselorProvider(deps({ opencode: 'oc-key', commandcode: 'cc-key' }, { provider: 'opencode' }));
    expect(choice).toBe('opencode');
  });

  it('falls back to OpenRouter without a CommandCode key', async () => {
    expect(await counselorProvider(deps({ openrouter: 'or-key' }, { provider: 'openrouter' }))).toBe('openrouter');
  });
});

describe('JOB_MODELS', () => {
  it('sends chat and judge to CommandCode, never OpenRouter', () => {
    expect(JOB_MODELS.chat.provider).toBe('commandcode');
    expect(JOB_MODELS.judge.provider).toBe('commandcode');
  });
});
