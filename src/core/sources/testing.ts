/**
 * Test-only transport doubles for the source adapters. Imported by `*.test.ts` files only; nothing
 * in the app imports it. It lives here (not under `fixtures/`) because Bun runs every `*.test.ts`
 * and a `.ts` fixture would be treated as data.
 */
import type { FetchPort, FetchResult } from '../contracts';
import type { Rates, RatesProvider } from './rates';

export interface StubCall {
  url: string;
  init?: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  };
}

export class StubFetch implements FetchPort {
  readonly calls: StubCall[] = [];
  readonly webviews: Array<{ url: string; script: string }> = [];

  constructor(
    private readonly respond: (call: StubCall, index: number) => FetchResult | Promise<FetchResult>,
    private readonly webviewHandler: (url: string, script: string) => string | Promise<string> = () =>
      'null',
  ) {}

  async http(url: string, init?: StubCall['init']): Promise<FetchResult> {
    const call = { url, init };
    this.calls.push(call);
    return this.respond(call, this.calls.length - 1);
  }

  async webview(url: string, script: string): Promise<string> {
    this.webviews.push({ url, script });
    return this.webviewHandler(url, script);
  }
}

export function jsonResult(text: unknown, url = '', status = 200): FetchResult {
  return { status, url, text: typeof text === 'string' ? text : JSON.stringify(text) };
}

/** Fixed rate table so money assertions never depend on the live currency API. */
export const STUB_RATES: Rates = {
  base: 'EUR',
  quotes: { AUD: 1.65, USD: 1.1, GBP: 0.85 },
  fetchedAt: '2026-11-30T00:00:00.000Z',
};

export function stubRates(rates: Rates = STUB_RATES): RatesProvider {
  return {
    async get() {
      return rates;
    },
  };
}
