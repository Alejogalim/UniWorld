import type { Provider } from '../../src/core/contracts';

/**
 * API key bootstrap for the eval. `OPENROUTER_API_KEY` / `OPENCODE_API_KEY`
 * win; otherwise the app's keychain entry is read through `secret-tool`, piped
 * into the environment of the run. The value is never printed, logged or put in
 * a report.
 */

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
  const env = provider === 'openrouter' ? process.env.OPENROUTER_API_KEY : process.env.OPENCODE_API_KEY;
  if (env?.trim()) return true;
  const stored = readKeychainKey(provider);
  if (!stored) return false;
  if (provider === 'openrouter') process.env.OPENROUTER_API_KEY = stored;
  else process.env.OPENCODE_API_KEY = stored;
  return true;
}
