/**
 * Test one provider end to end.
 *
 *   bun run provider                # OpenCode Go by default (reads .env)
 *   bun run provider opencode
 *   bun run provider openrouter
 *   bun run provider commandcode    # one call with `reasoning_effort: "off"`, and checks the reply
 *
 * Bun loads .env automatically, so OPENCODE_API_KEY / OPENROUTER_API_KEY / COMMANDCODE_API_KEY can
 * live there instead of in the shell. A missing CommandCode key falls back to the app's keychain
 * entry (`secret-tool`, never printed).
 *
 * The CommandCode path answers the open question of plan 41 W1.C2: reasoning is really off. It
 * checks both ends — the request body carries the top-level `reasoning_effort: "off"` CommandCode
 * documents, and the reply carries no reasoning field (`reasoning_content` / `reasoning`) and no
 * `reasoning_tokens`.
 */
import type { Provider } from '../src/core/contracts';
import type { HttpClient, HttpRequestInit, HttpResponseLike } from '../src/core/ports';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import { EnvSecretStore, StaticProfile, StaticSettings, consoleLogger } from '../src/core/adapters/env';
import { createAiClient, hasKey, testProviderConnection } from '../src/core/ai/index';
import { readKeychainKey } from './eval/keys';

const PROVIDERS: Provider[] = ['opencode', 'openrouter', 'commandcode'];
const providerArg = (process.argv[2] ?? 'opencode').toLowerCase();
if (!PROVIDERS.includes(providerArg as Provider)) {
  console.error(`Unknown provider "${providerArg}". Use one of: ${PROVIDERS.join(', ')}.`);
  process.exit(1);
}
const provider = providerArg as Provider;

/** The environment first, then the app's keychain entry (CommandCode has no .env by default). */
const secrets = {
  async get(wanted: Provider): Promise<string | null> {
    const fromEnv = await new EnvSecretStore().get(wanted);
    if (fromEnv?.trim()) return fromEnv.trim();
    return readKeychainKey(wanted) || null;
  },
};

/** Passes requests through and keeps the last request body and reply payload for inspection. */
class CapturingHttp implements HttpClient {
  lastBody: string | null = null;
  lastPayload: string | null = null;

  constructor(private readonly inner: HttpClient) {}

  async fetch(url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    this.lastBody = init?.body ?? null;
    const response = await this.inner.fetch(url, init);
    // A streamed body cannot be read twice; only the buffered path is inspected.
    if (response.body) return response;
    const text = await response.text();
    this.lastPayload = text;
    return { ...response, text: async () => text, json: async () => JSON.parse(text) as unknown };
  }
}

const capturing = new CapturingHttp(new FetchHttpClient());
const deps = {
  http: capturing,
  secrets,
  settings: new StaticSettings(),
  profile: new StaticProfile(null),
  logger: consoleLogger,
};

const envName = `${provider.toUpperCase()}_API_KEY`;
if (!(await hasKey(deps, provider))) {
  console.error(`Missing ${envName} (environment or the app keychain entry).`);
  process.exit(1);
}

console.log(`Checking ${provider}…`);
const check = await testProviderConnection(provider, deps);
if (!check.ok) {
  console.error(`Connection failed: ${check.error ?? 'unknown error'}`);
  process.exit(1);
}
console.log('Connection OK.');

const client = await createAiClient(provider, deps);
const messages = [
  { role: 'system' as const, content: 'Answer in one short sentence.' },
  { role: 'user' as const, content: 'Say hello and confirm you can read this message.' },
];

let reply: string;
if (provider === 'commandcode') {
  // One non-streamed call: the whole reply object stays readable, including any reasoning fields.
  reply = await client.chat(messages, { maxTokens: 200, reasoning: 'off' });
} else {
  process.stdout.write('Reply: ');
  reply = await client.stream(messages, {
    maxTokens: 120,
    onToken: (token) => process.stdout.write(token),
  });
  process.stdout.write('\n');
}
if (!reply.trim()) {
  console.error('The provider returned an empty reply.');
  process.exit(1);
}

if (provider === 'commandcode') {
  console.log(`Reply: ${reply.trim()}`);

  const sent = capturing.lastBody ? (JSON.parse(capturing.lastBody) as Record<string, unknown>) : null;
  const effort = sent?.reasoning_effort ?? null;
  console.log(`reasoning_effort sent: ${effort === null ? 'NOT SENT' : JSON.stringify(effort)}`);

  const payload = capturing.lastPayload ? (JSON.parse(capturing.lastPayload) as Record<string, unknown>) : null;
  const choices = (payload?.choices ?? []) as { message?: Record<string, unknown> }[];
  const message = choices[0]?.message ?? {};
  const usage = (payload?.usage ?? {}) as Record<string, unknown>;
  const details = (usage.completion_tokens_details ?? {}) as Record<string, unknown>;
  const fields = ['reasoning', 'reasoning_content', 'reasoning_details']
    .filter((key) => message[key] !== undefined && message[key] !== null && message[key] !== '')
    .map((key) => `${key}=${JSON.stringify(message[key]).slice(0, 60)}`);
  const reasoningTokens = details.reasoning_tokens ?? usage.reasoning_tokens ?? 0;
  console.log(
    `reasoning in reply: ${fields.length > 0 ? fields.join(', ') : 'none'} · reasoning tokens: ${
      typeof reasoningTokens === 'number' ? reasoningTokens : JSON.stringify(reasoningTokens)
    }`,
  );
  // The OpenAI shape is prompt/completion_tokens; some lanes report the Anthropic names instead.
  const promptTokens = usage.prompt_tokens ?? usage.input_tokens;
  const completionTokens = usage.completion_tokens ?? usage.output_tokens;
  console.log(
    Object.keys(usage).length === 0
      ? 'usage: none reported on this endpoint'
      : `tokens: ${promptTokens ?? '?'} prompt + ${completionTokens ?? '?'} completion ` +
          `(total ${usage.total_tokens ?? '?'})`,
  );

  const failures: string[] = [];
  if (effort !== 'off') failures.push('the request did not carry reasoning_effort: "off"');
  if (fields.length > 0) failures.push('the reply carried a reasoning field');
  if (typeof reasoningTokens === 'number' && reasoningTokens > 0) {
    failures.push(`the reply used ${reasoningTokens} reasoning tokens`);
  }
  if (failures.length > 0) {
    console.error(`\nFAILED:\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log('\nReasoning is off: the request asked for it and the provider answered without it.');
}
