import type { Profile, Provider } from '../contracts';
import type { Logger, ProfileStore, SecretStore, SettingsStore } from '../ports';

/** Reads keys from the environment; used by the CLI, never by the app. */
export class EnvSecretStore implements SecretStore {
  async get(provider: Provider): Promise<string | null> {
    const key =
      provider === 'openrouter' ? process.env.OPENROUTER_API_KEY : process.env.OPENCODE_API_KEY;
    return key?.trim() || null;
  }
}

export class StaticSettings implements SettingsStore {
  constructor(
    private readonly model: string | null = process.env.UNIFINDER_MODEL?.trim() || null,
    private readonly defaultProvider: Provider | null = readDefaultProvider(),
    private readonly opencodeModel: string | null =
      process.env.UNIFINDER_OPENCODE_MODEL?.trim() || null,
  ) {}

  async getModel(provider: Provider = 'openrouter'): Promise<string | null> {
    return provider === 'opencode' ? this.opencodeModel : this.model;
  }

  async getDefaultProvider(): Promise<Provider | null> {
    return this.defaultProvider;
  }
}

function readDefaultProvider(): Provider | null {
  const value = process.env.UNIFINDER_DEFAULT_PROVIDER?.trim().toLowerCase();
  return value === 'openrouter' || value === 'opencode' ? value : null;
}

/** A profile held in memory, for the CLI and the eval harness (save keeps it current). */
export class StaticProfile implements ProfileStore {
  constructor(private profile: Profile | null) {}

  async get(): Promise<Profile | null> {
    return this.profile;
  }

  async save(profile: Profile): Promise<void> {
    this.profile = profile;
  }
}

export const consoleLogger: Logger = {
  debug: (message) => console.error(`[debug] ${message}`),
  info: (message) => console.error(`[info] ${message}`),
  warn: (message) => console.error(`[warn] ${message}`),
  error: (message) => console.error(`[error] ${message}`),
};

export const silentLogger: Logger = {};
