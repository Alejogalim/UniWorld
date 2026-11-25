import { describe, expect, it } from 'bun:test';
import i18n from 'i18next';
import en from '@/i18n/locales/en/finder.json';
import { translateProgress } from './progress';

i18n.init({ resources: { en: { finder: en } }, lng: 'en', fallbackLng: 'en' });

describe('translateProgress', () => {
  const t = ((key: string, options?: Record<string, unknown>) =>
    i18n.t(key, { ...options, ns: 'finder' })) as unknown as Parameters<typeof translateProgress>[1];

  it('maps the known core sentences to i18n keys', () => {
    expect(translateProgress('Searching the web…', t)).toBe('Searching the web…');
    expect(translateProgress('Loaded cached results.', t)).toBe('Loaded cached results.');
    expect(translateProgress("Couldn't verify enough results, try a narrower scope.", t)).toBe(
      "Couldn't verify enough results. Try a narrower scope.",
    );
    expect(translateProgress('Suggesting universities…', t)).toBe('Suggesting universities…');
    expect(translateProgress('Reading the pages for facts…', t)).toBe('Reading the pages for facts…');
  });

  it('maps counted messages, keeping the numbers', () => {
    expect(translateProgress('Checking 12 candidates against the university registry…', t)).toBe(
      'Checking 12 candidates against the university registry…',
    );
    expect(translateProgress('Checking 7 candidate pages…', t)).toBe('Checking 7 candidate pages…');
    expect(translateProgress('Reading official pages (3 of 9)…', t)).toBe(
      'Reading official pages (3 of 9)…',
    );
    expect(translateProgress('8 verified, 2 removed.', t)).toBe('8 verified, 2 removed.');
  });

  it('leaves unknown messages untouched', () => {
    expect(translateProgress('Something went wrong.', t)).toBe('Something went wrong.');
  });
});
