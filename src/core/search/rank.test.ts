import { describe, expect, it } from 'bun:test';
import type { ChatMessage, ChatOptions, AiClient } from '../ai/types';
import type { Profile, ProgrammeRow, RankedProgramme } from '../contracts';
import type { CoreDeps } from '../ports';
import { aiRank } from './rank';

const profile: Profile = {
  name: 'Ana',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
};

function row(key: string, overrides: Partial<ProgrammeRow> = {}): ProgrammeRow {
  return {
    source: 'bachelorsportal',
    sourceKey: key,
    sourceUrl: `https://example.org/${key}`,
    title: `Programme ${key}`,
    university: { name: `University ${key}` },
    countryCode: 'DE',
    city: 'Berlin',
    fields: ['Computer Science'],
    languages: ['en'],
    durationMonths: 36,
    tuition: { amount: 1500, currency: 'EUR', period: 'semester', asShown: '1,500 EUR' },
    fetchedAt: '2026-11-30T00:00:00.000Z',
    ...overrides,
  };
}

function entry(key: string, career: number, free: boolean | null = true): RankedProgramme {
  return {
    row: row(key),
    links: [],
    feeStatus: free === true ? 'home' : null,
    free,
    fit: { career, language: 1, cost: 1, overall: career },
    whyFits: `template ${key}`,
  };
}

const deps: CoreDeps = {
  http: { fetch: async () => Promise.reject(new Error('no http')) },
  secrets: { get: async () => null },
  profile: { get: async () => profile },
};

interface FakeOptions {
  chunks: string[];
  onToken?: boolean;
  failAfter?: number;
}

function fakeClient(options: FakeOptions, seen: ChatMessage[] = []): AiClient {
  return {
    provider: 'openrouter',
    chat: async () => '',
    async stream(messages: ChatMessage[], streamOptions?: ChatOptions) {
      seen.push(...messages);
      let full = '';
      let sent = 0;
      for (const chunk of options.chunks) {
        full += chunk;
        if (options.onToken !== false) streamOptions?.onToken?.(chunk);
        sent += 1;
        if (options.failAfter !== undefined && sent > options.failAfter) throw new Error('stream reset');
      }
      return full;
    },
    search: async () => [],
    testConnection: async () => ({ ok: true }),
  };
}

const item = (key: string, career: number, whyFits = `why ${key}`) =>
  JSON.stringify({ id: `bachelorsportal:${key}`, career, whyFits });

describe('aiRank streaming', () => {
  it('applies each item as it closes and reorders the whole list', async () => {
    const updates: string[][] = [];
    const result = await aiRank([entry('a', 0.5), entry('b', 0.9)], {
      deps,
      profile,
      careers: ['Computer Science'],
      fieldOfStudy: ['Computer Science'],
      client: fakeClient({ chunks: [`{"items":[${item('a', 1, 'Taught in English, 1500 EUR a semester')},`, `${item('b', 0)}]}`] }),
      onUpdate: (rows) => updates.push(rows.map((r) => r.row.sourceKey)),
    });
    expect(updates.length).toBe(2);
    expect(result.aiCalls).toBe(1);
    expect(result.rows.map((r) => r.row.sourceKey)).toEqual(['a', 'b']);
    expect(result.rows[0]!.fit.career).toBe(1);
    expect(result.rows[0]!.whyFits).toContain('Taught in English');
  });

  it('keeps the items that arrived when the reply is cut off', async () => {
    const cut = `{"items":[${item('a', 1, 'Taught in English')},{"id":"b","career":0.1,"whyFi`;
    const result = await aiRank([entry('a', 0.5), entry('b', 0.9)], {
      deps,
      profile,
      careers: ['Computer Science'],
      fieldOfStudy: ['Computer Science'],
      client: fakeClient({ chunks: [cut] }),
    });
    expect(result.aiCalls).toBe(1);
    const a = result.rows.find((r) => r.row.sourceKey === 'a')!;
    const b = result.rows.find((r) => r.row.sourceKey === 'b')!;
    expect(a.fit.career).toBe(1);
    expect(a.whyFits).toBe('Taught in English');
    expect(b.fit.career).toBe(0.9); // untouched deterministic score
    expect(b.whyFits).toBe('template b');
  });

  it('ignores ids that were not given', async () => {
    const result = await aiRank([entry('a', 0.5)], {
      deps,
      profile,
      careers: [],
      fieldOfStudy: [],
      client: fakeClient({ chunks: [`{"items":[${item('ghost', 1)},${item('a', 0.2)}]}`] }),
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.fit.career).toBe(0.2);
  });

  it('writes the explanation in the UI language', async () => {
    const seen: ChatMessage[] = [];
    await aiRank([entry('a', 0.5)], {
      deps,
      profile: { ...profile, uiLang: 'es' },
      careers: [],
      fieldOfStudy: [],
      client: fakeClient({ chunks: [`{"items":[]}`] }, seen),
    });
    expect(seen[0]!.content).toContain('in Spanish');
  });

  it('scans the whole reply when the provider never calls onToken', async () => {
    const full = `{"items":[${item('a', 1, 'Taught in English')}]}`;
    const result = await aiRank([entry('a', 0.5)], {
      deps,
      profile,
      careers: [],
      fieldOfStudy: [],
      client: fakeClient({ chunks: [full], onToken: false }),
    });
    expect(result.rows[0]!.fit.career).toBe(1);
  });

  it('keeps what arrived when the stream fails halfway', async () => {
    const result = await aiRank([entry('a', 0.5), entry('b', 0.9)], {
      deps,
      profile,
      careers: [],
      fieldOfStudy: [],
      client: fakeClient({ chunks: [`{"items":[${item('a', 1)}`, `]}`, ''], failAfter: 1 }),
    });
    expect(result.aiCalls).toBe(1);
    expect(result.rows.find((r) => r.row.sourceKey === 'a')!.fit.career).toBe(1);
    expect(result.rows.find((r) => r.row.sourceKey === 'b')!.fit.career).toBe(0.9);
  });

  it('ranks the top 20 rows in two calls of ten', async () => {
    const seen: ChatMessage[] = [];
    const rows = Array.from({ length: 35 }, (_, index) => entry(`r${index}`, 0.5));
    const result = await aiRank(rows, {
      deps,
      profile,
      careers: [],
      fieldOfStudy: [],
      client: fakeClient({ chunks: [`{"items":[]}`] }, seen),
    });
    expect(result.aiCalls).toBe(2);
    expect(seen).toHaveLength(4); // system + user, twice
    const sizes = [1, 3].map((index) => {
      const user = seen[index]!.content as string;
      return (JSON.parse(user.slice(user.indexOf('['), user.lastIndexOf(']') + 1)) as unknown[]).length;
    });
    expect(sizes).toEqual([10, 10]);
  });

  it('merges the items of every call into one deterministic order', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => entry(`r${index}`, 0.4));
    let calls = 0;
    const client = fakeClient({ chunks: [] });
    client.stream = async (messages, streamOptions) => {
      calls += 1;
      const text =
        calls === 1
          ? `{"items":[{"id":"bachelorsportal:r0","career":0.3,"whyFits":"why r0"}]}`
          : `{"items":[{"id":"bachelorsportal:r8","career":0.9,"whyFits":"why r8"}]}`;
      streamOptions?.onToken?.(text);
      return text;
    };
    const result = await aiRank(rows, { deps, profile, careers: [], fieldOfStudy: [], client });
    expect(result.aiCalls).toBe(2);
    expect(result.adjustments.size).toBe(2);
    expect(result.rows[0]!.row.sourceKey).toBe('r8');
  });
});
