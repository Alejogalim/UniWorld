import type { Provider } from '../../src/core/contracts';
import type { SecretStore } from '../../src/core/ports';

/**
 * API key bootstrap for the eval. `OPENROUTER_API_KEY`, `OPENCODE_API_KEY` and
 * `COMMANDCODE_API_KEY` win; otherwise the app's keychain entry is read through
 * `secret-tool`, piped into the environment of the run. The value is never
 * printed, logged or put in a report.
 */

/** The environment variable each provider's key is read from. */
export const PROVIDER_ENV: Record<Provider, string> = {
  openrouter: 'OPENROUTER_API_KEY',
  opencode: 'OPENCODE_API_KEY',
  commandcode: 'COMMANDCODE_API_KEY',
};

export interface KeychainEntry {
  username: string;
  secret: string;
}

/** Parses `secret-tool search --all` output: groups of `key = value` lines. */
export function parseKeychainSearch(output: string): KeychainEntry[] {
  const entries: KeychainEntry[] = [];
  for (const block of output.split(/\n\s*\n/)) {
    let username: string | null = null;
    let secret: string | null = null;
    for (const line of block.split(/\r?\n/)) {
      const match = /^(attribute\.username|secret)\s*=\s*(.+)$/.exec(line.trim());
      if (!match) continue;
      if (match[1] === 'attribute.username') username = match[2]!.trim();
      else secret = match[2]!.trim();
    }
    if (username && secret) entries.push({ username, secret });
  }
  return entries;
}

/** The stored secret for one provider username, or null. Never logs it. */
export function keychainKeyFor(output: string, provider: Provider): string | null {
  const entry = parseKeychainSearch(output).find((candidate) => candidate.username === provider);
  return entry?.secret ?? null;
}

function runSecretTool(args: string[]): string {
  try {
    const proc = Bun.spawnSync(['secret-tool', ...args], { stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) return '';
    return proc.stdout.toString();
  } catch {
    return '';
  }
}

/** Best-effort keychain read; empty string when unavailable. */
export function readKeychainKey(provider: Provider): string {
  const direct = runSecretTool(['lookup', 'service', 'com.uniworld.app', 'username', provider]).trim();
  if (direct) return direct;
  return keychainKeyFor(runSecretTool(['search', '--all', 'service', 'com.uniworld.app']), provider) ?? '';
}

/**
 * Ensures the provider key is in the environment, falling back to the app's
 * keychain entry. Returns false when neither source has one.
 */
export function ensureProviderKey(provider: Provider): boolean {
  const name = PROVIDER_ENV[provider];
  if (process.env[name]?.trim()) return true;
  const stored = readKeychainKey(provider);
  if (!stored) return false;
  process.env[name] = stored;
  return true;
}

/** The eval's secret store: the environment the loader above filled in. */
export class EvalSecrets implements SecretStore {
  async get(provider: Provider): Promise<string | null> {
    return process.env[PROVIDER_ENV[provider]]?.trim() || null;
  }
}
