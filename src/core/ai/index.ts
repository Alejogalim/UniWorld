import type { AiJob, AiModel, ModelChoice, Provider } from '../contracts';
import {
  CHAT_FALLBACK_MODEL,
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

/** Counselor prefers CommandCode (plan 43/W4.1: chat runs there), then OpenRouter, then OpenCode Go. */
export async function counselorProvider(deps: CoreDeps): Promise<Provider> {
  const preferred = await deps.settings?.getDefaultProvider?.();
  // OpenCode Go keeps its own catalogue, so an explicit choice stays there.
  if (preferred === 'opencode' && (await hasKey(deps, 'opencode'))) return 'opencode';
  if (await hasKey(deps, 'commandcode')) return 'commandcode';
  if (preferred && (await hasKey(deps, preferred))) return preferred;
  if (await hasKey(deps, 'openrouter')) return 'openrouter';
  if (await hasKey(deps, 'opencode')) return 'opencode';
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
 * The provider/model for one job (plan 43, W4.1). Chat runs on CommandCode with
 * the bake-off winner whenever a CommandCode key exists, and only falls back to
 * the fast OpenRouter model (reasoning off) when none does. Every JSON job goes
 * to CommandCode first too. A model picked in Settings overrides the default for
 * the provider that session already uses.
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
  // A CommandCode session (the counselor's default) keeps every job on the plan's models.
  if (preferred === 'commandcode' && commandcode) return { ...JOB_MODELS[job] };

  if (job === 'chat') {
    // CommandCode wins whenever its key exists (W4.1). No Settings field stores a
    // CommandCode model, so the OpenRouter `model` key is never sent to this gateway.
    if (commandcode) return { ...JOB_MODELS.chat };
    if (openrouter) {
      const configured = (await deps.settings?.getModel('openrouter'))?.trim();
      if (configured && configured !== CHAT_MODEL) {
        return { provider: 'openrouter', model: configured, reasoning: 'off' };
      }
      return {
        provider: 'openrouter',
        model: CHAT_MODEL,
        reasoning: 'off',
        fallbacks: [CHAT_FALLBACK_MODEL],
      };
    }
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
  if (openrouter) {
    // The judge's CommandCode id is not an OpenRouter slug; without CommandCode it
    // keeps the OpenRouter chat model the eval used before W4.1.
    const model = job === 'judge' ? CHAT_MODEL : JOB_MODELS[job].model;
    return { provider: 'openrouter', model, reasoning };
  }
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
