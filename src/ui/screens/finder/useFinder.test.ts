import { describe, expect, it } from 'bun:test';
import i18n from 'i18next';
import en from '@/i18n/locales/en/finder.json';
import { FINDER_NEEDS_OPENROUTER, MissingKeyError } from '@/core';
import { finderErrorMessage } from './useFinder';

i18n.init({ resources: { en: { finder: en } }, lng: 'en', fallbackLng: 'en' });

describe('finderErrorMessage', () => {
  it('maps the both-providers-missing message to the key note', () => {
    expect(finderErrorMessage(FINDER_NEEDS_OPENROUTER)).toBe(en.key.message);
  });

  it('maps the OpenRouter-only MissingKeyError sentence to the key note', () => {
    expect(finderErrorMessage(new MissingKeyError('openrouter').message)).toBe(en.key.message);
  });

  it('maps the OpenCode-only MissingKeyError sentence to its own note', () => {
    expect(finderErrorMessage(new MissingKeyError('opencode').message)).toBe(en.key.noOpencode);
  });

  it('maps the onboarding-first sentence to its key', () => {
    expect(finderErrorMessage('Complete onboarding before searching.')).toBe(en.errors.onboardFirst);
  });

  it('leaves unknown errors untouched', () => {
    expect(finderErrorMessage('Network unreachable')).toBe('Network unreachable');
  });
});
