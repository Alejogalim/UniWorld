/**
 * Bachelorsportal tuition normalisation.
 *
 * The search API returns each fee in a geo-localized currency whose base is EUR
 * (`amount = eur * quote(currency)`). `GET https://currency.prtl.co/api/v1/rates` returns the quote
 * table (165 currencies). We cache it for 24 h in memory and convert with `eur = amount / quote`.
 * The original amount and currency are kept in `Money.asShown`; we never silently drop them.
 */
import type { FetchPort } from '../contracts';

export const RATES_URL = 'https://currency.prtl.co/api/v1/rates';
export const RATES_TTL_MS = 24 * 60 * 60 * 1000;

export interface Rates {
  base: string; // "EUR"
  quotes: Record<string, number>; // currency → units per EUR
  fetchedAt: string; // ISO date-time
}

export interface RatesProvider {
  get(fetch: FetchPort, signal?: AbortSignal): Promise<Rates>;
}

interface RatesResponse {
  failed?: boolean;
  document?: {
    source?: string;
    currencies?: Record<string, { quote?: number }>;
  };
}

export function parseRates(payload: unknown, fetchedAt: string): Rates {
  const body = payload as RatesResponse | null;
  if (!body || body.failed || !body.document?.currencies) {
    throw new Error('Bachelorsportal currency rates: unexpected payload');
  }
  const quotes: Record<string, number> = {};
  for (const [currency, value] of Object.entries(body.document.currencies)) {
    if (typeof value?.quote === 'number' && Number.isFinite(value.quote) && value.quote > 0) {
      quotes[currency.toUpperCase()] = value.quote;
    }
  }
  return {
    base: (body.document.source ?? 'EUR').toUpperCase(),
    quotes,
    fetchedAt,
  };
}

/** EUR value of an amount in `currency`, or null when no usable rate exists. */
export function toEur(amount: number, currency: string, rates: Rates | null | undefined): number | null {
  if (!Number.isFinite(amount)) return null;
  const code = currency.toUpperCase();
  if (code === 'EUR' || rates?.base === code) return amount;
  const quote = rates?.quotes[code];
  if (!quote || !Number.isFinite(quote) || quote <= 0) return null;
  return amount / quote;
}

export function createRatesProvider(options: { ttlMs?: number; now?: () => number } = {}): RatesProvider {
  const ttl = options.ttlMs ?? RATES_TTL_MS;
  const now = options.now ?? Date.now;
  let cached: Rates | null = null;

  return {
    async get(fetch, signal) {
      if (cached) {
        const age = now() - Date.parse(cached.fetchedAt);
        if (age >= 0 && age < ttl) return cached;
      }
      const response = await fetch.http(RATES_URL, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal,
      });
      if (response.status !== 200) {
        throw new Error(`Bachelorsportal currency rates failed (${response.status})`);
      }
      cached = parseRates(JSON.parse(response.text), new Date(now()).toISOString());
      return cached;
    },
  };
}
