import type { AiJob, AiModel, ModelChoice, Provider } from '../contracts';
import {
  CHAT_MODEL,
  COMMANDCODE_MODEL,
  DEFAULT_MODEL,
  JOB_MODELS,
  OPENCODE_MODEL,
} from '../config';
import type { CoreDeps } from '../ports';
import { CommandCodeClient } from './commandcode';
import { fetchProviderModels } from './models';
import { OpenCodeClient } from './opencode';
import { OpenRouterClient } from './openrouter';
import type { AiClient } from './types';

export class MissingKeyError extends Error {
  constructor(readonly provider: Provider) {
    super(
      provider === 'openrouter'
        ? 'University search needs an OpenRouter key (for verified web search).'
        : provider === 'commandcode'
          ? 'No CommandCode key is configured.'
          : 'No OpenCode Go key is configured.',
    );
    this.name = 'MissingKeyError';
  }
}

export const FINDER_NEEDS_OPENROUTER =
  'University search needs an AI key. Add an OpenRouter key (best, verified web search) or an OpenCode Go key in Settings.';

export async function hasKey(deps: CoreDeps, provider: Provider): Promise<boolean> {
  const key = await deps.secrets.get(provider);
  return Boolean(key && key.trim());
}

export async function resolveModel(
  deps: CoreDeps,
  provider: Provider = 'openrouter',
): Promise<string> {
  const configured = await deps.settings?.getModel(provider);
  const fallback =
    provider === 'opencode'
      ? OPENCODE_MODEL
      : provider === 'commandcode'
        ? COMMANDCODE_MODEL
        : DEFAULT_MODEL;
  return configured?.trim() || fallback;
}

/** Catalogue for the Settings model dropdown. A missing key is not a failure. */
export async function listProviderModels(
  provider: Provider,
  deps: CoreDeps,
): Promise<AiModel[]> {
  const key = await deps.secrets.get(provider).catch(() => null);
  return fetchProviderModels(provider, { http: deps.http, apiKey: key });
}

export interface CreateClientOptions {
  model?: string;
  sessionId?: string | number;
  /** Canceled when the caller (e.g. a stopped finder search) aborts. */
  signal?: AbortSignal;
}

export async function createAiClient(
  provider: Provider,
  deps: CoreDeps,
  options: CreateClientOptions = {},
): Promise<AiClient> {
  const key = await deps.secrets.get(provider);
  if (!key || !key.trim()) throw new MissingKeyError(provider);
  if (provider === 'opencode') {
    // OpenCode Go has its own model ids; use the OpenCode setting, not OpenRouter's slug.
    const model = options.model ?? (await resolveModel(deps, 'opencode'));
    return new OpenCodeClient({
      http: deps.http,
      apiKey: key.trim(),
      model,
      sessionId: options.sessionId,
      signal: options.signal,
    });
  }
  if (provider === 'commandcode') {
    const model = options.model ?? (await resolveModel(deps, 'commandcode'));
    return new CommandCodeClient({
      http: deps.http,
      apiKey: key.trim(),
      model,
      signal: options.signal,
    });
  }
  const model = options.model ?? (await resolveModel(deps));
  return new OpenRouterClient({ http: deps.http, apiKey: key.trim(), model, signal: options.signal });
}

export interface FinderKeyState {
  preferred?: Provider | null;
  hasOpenRouter: boolean;
  hasOpenCode: boolean;
}

/**
 * Finder and university pages (Design §7.3): the user's `default_provider`
 * wins when its key exists, otherwise OpenRouter, otherwise OpenCode Go.
 * Null when neither key is stored.
 */
export function chooseFinderProvider(state: FinderKeyState): Provider | null {
  if (state.preferred === 'opencode' && state.hasOpenCode) return 'opencode';
  if (state.hasOpenRouter) return 'openrouter';
  if (state.hasOpenCode) return 'opencode';
  return null;
}

export async function pickFinderProvider(deps: CoreDeps): Promise<Provider | null> {
  return chooseFinderProvider({
    preferred: (await deps.settings?.getDefaultProvider?.()) ?? null,
    hasOpenRouter: await hasKey(deps, 'openrouter'),
    hasOpenCode: await hasKey(deps, 'opencode'),
  });
}

export async function finderProvider(deps: CoreDeps): Promise<Provider> {
  const provider = await pickFinderProvider(deps);
  if (!provider) throw new MissingKeyError('openrouter');
  return provider;
}

/** Counselor prefers OpenRouter, then OpenCode Go (Design §5.1). */
export async function counselorProvider(deps: CoreDeps): Promise<Provider> {
  const preferred = await deps.settings?.getDefaultProvider?.();
  if (preferred) {
    if (await hasKey(deps, preferred)) return preferred;
  }
  if (await hasKey(deps, 'openrouter')) return 'openrouter';
  if (await hasKey(deps, 'opencode')) return 'opencode';
  if (await hasKey(deps, 'commandcode')) return 'commandcode';
  throw new Error(
    'No AI key configured. Add OPENROUTER_API_KEY, OPENCODE_API_KEY or a CommandCode key to .env (or Settings).',
  );
}

export async function testProviderConnection(
  provider: Provider,
  deps: CoreDeps,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = await createAiClient(provider, deps);
    return await client.testConnection();
  } catch (error) {
    if (error instanceof MissingKeyError) return { ok: false, error: error.message };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface JobClient {
  client: AiClient;
  choice: ModelChoice;
}

/**
 * The provider/model for one job (plan 43). Chat prefers the fast OpenRouter
 * model with reasoning off; JSON jobs prefer CommandCode and fall back to
 * OpenRouter with the same model slug when its key is missing. A model picked in
 * Settings overrides the default for the provider that session already uses.
 *
 * `preferred` is the session's provider: OpenCode Go has its own model ids, so a
 * session on it keeps using that catalogue instead of an OpenRouter slug.
 */
export async function resolveJobChoice(
  deps: CoreDeps,
  job: AiJob,
  preferred: Provider | null = null,
): Promise<ModelChoice> {
  const [openrouter, opencode, commandcode] = await Promise.all([
    hasKey(deps, 'openrouter'),
    hasKey(deps, 'opencode'),
    hasKey(deps, 'commandcode'),
  ]);
  const reasoning = JOB_MODELS[job].reasoning;

  if (preferred === 'opencode' && opencode) {
    const model = (await deps.settings?.getModel('opencode'))?.trim() || OPENCODE_MODEL;
    return { provider: 'opencode', model, reasoning };
  }
  if (preferred === 'commandcode' && commandcode) {
    // No Settings field stores a CommandCode model: `getModel('commandcode')` reads the
    // OpenRouter `model` key, which would send an OpenRouter slug to another gateway.
    return { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning };
  }

  if (job === 'chat') {
    const configured = openrouter ? (await deps.settings?.getModel('openrouter'))?.trim() : null;
    if (openrouter) {
      if (configured && configured !== CHAT_MODEL) {
        return { provider: 'openrouter', model: configured, reasoning: 'off' };
      }
      return JOB_MODELS.chat;
    }
    if (commandcode) return { provider: 'commandcode', model: COMMANDCODE_MODEL, reasoning: 'off' };
    if (opencode) return { provider: 'opencode', model: OPENCODE_MODEL, reasoning: 'off' };
    throw new MissingKeyError('openrouter');
  }

  const configured = openrouter ? (await deps.settings?.getModel('openrouter'))?.trim() : null;
  // A model the student picked keeps working for the JSON jobs too (today's behaviour).
  if (configured) {
    // The student chose this model; do not ask it for a reasoning level it may not support.
    if (openrouter) return { provider: 'openrouter', model: configured, reasoning: 'off' };
    if (opencode) return { provider: 'opencode', model: configured, reasoning: 'off' };
  }
  if (commandcode) return JOB_MODELS[job];
  if (openrouter) return { provider: 'openrouter', model: JOB_MODELS[job].model, reasoning };
  if (opencode) {
    return { provider: 'opencode', model: OPENCODE_MODEL, reasoning };
  }
  throw new MissingKeyError('openrouter');
}

/** Builds the client for one job from its resolved model choice. */
export async function createJobClient(
  deps: CoreDeps,
  job: AiJob,
  preferred: Provider | null = null,
  sessionId?: string | number,
  signal?: AbortSignal,
): Promise<JobClient> {
  const choice = await resolveJobChoice(deps, job, preferred);
  const client = await createAiClient(choice.provider, deps, {
    model: choice.model,
    sessionId,
    signal,
  });
  return { client, choice };
}

export type { AiClient } from './types';
