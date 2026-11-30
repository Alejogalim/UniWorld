/**
 * English is the only language in the startup bundle; Spanish and Vietnamese arrive through the
 * dynamic-import backend. These checks pin the three promises the lazy split makes: a language
 * change only settles once its namespaces are in memory, every namespace is loaded with it, and a
 * key missing from the chosen language falls back to English instead of rendering its raw name.
 */
import { beforeAll, describe, expect, it } from 'bun:test';
import type { i18n as I18nInstance } from 'i18next';

let i18n: I18nInstance;

beforeAll(async () => {
  // The module keeps <html lang> in step with the UI language; Bun has no document, and the stub
  // must exist before the module's top level runs, so a static import cannot be used here.
  Object.defineProperty(globalThis, 'document', {
    value: { documentElement: { lang: '' } },
    configurable: true,
  });
  const module = await import('./index');
  i18n = module.default;
});

describe('lazy i18n bundles', () => {
  it('switches en -> es -> vi and renders each language, not a key', async () => {
    expect(i18n.t('nav.myUnis')).toBe('Shortlist');

    await i18n.changeLanguage('es');
    expect(i18n.resolvedLanguage).toBe('es');
    expect(i18n.t('nav.myUnis')).toBe('Preselección');
    expect(i18n.t('loading')).toBe('Cargando…');

    await i18n.changeLanguage('vi');
    expect(i18n.resolvedLanguage).toBe('vi');
    expect(i18n.t('nav.myUnis')).toBe('Danh sách chọn');
    expect(i18n.t('loading')).toBe('Đang tải…');

    await i18n.changeLanguage('en');
    expect(i18n.t('nav.myUnis')).toBe('Shortlist');
  });

  it('loads every namespace for the chosen language when the language settles', async () => {
    await i18n.changeLanguage('es');
    for (const ns of ['common', 'onboarding', 'counselor', 'finder', 'myUnis', 'settings']) {
      expect(i18n.hasLoadedNamespace(ns, { lng: 'es' })).toBe(true);
    }
  });

  it('falls back to English for a key the chosen language does not carry', async () => {
    await i18n.changeLanguage('es');
    i18n.addResource('en', 'common', '__fallback_probe__', 'English fallback');
    expect(i18n.t('__fallback_probe__')).toBe('English fallback');
  });
});
