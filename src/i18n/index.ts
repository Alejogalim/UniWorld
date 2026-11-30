import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import enCommon from './locales/en/common.json';
import enOnboarding from './locales/en/onboarding.json';
import enCounselor from './locales/en/counselor.json';
import enFinder from './locales/en/finder.json';
import enMyUnis from './locales/en/myUnis.json';
import enSettings from './locales/en/settings.json';

/**
 * Startup carries English only: it is the boot language and the fallback, so every key a first
 * paint needs is already in memory. Spanish and Vietnamese ship as one chunk per namespace and are
 * fetched by `changeLanguage` (see the backend below) — a Spanish or Vietnamese student pays for
 * their language once, and an English one never does.
 */
export const resources = {
  en: { common: enCommon, onboarding: enOnboarding, counselor: enCounselor, finder: enFinder, myUnis: enMyUnis, settings: enSettings },
} as const;

const NAMESPACES = ['common', 'onboarding', 'counselor', 'finder', 'myUnis', 'settings'] as const;

type Bundle = () => Promise<{ default: Record<string, unknown> }>;

const LAZY: Record<string, Record<string, Bundle>> = {
  es: {
    common: () => import('./locales/es/common.json'),
    onboarding: () => import('./locales/es/onboarding.json'),
    counselor: () => import('./locales/es/counselor.json'),
    finder: () => import('./locales/es/finder.json'),
    myUnis: () => import('./locales/es/myUnis.json'),
    settings: () => import('./locales/es/settings.json'),
  },
  vi: {
    common: () => import('./locales/vi/common.json'),
    onboarding: () => import('./locales/vi/onboarding.json'),
    counselor: () => import('./locales/vi/counselor.json'),
    finder: () => import('./locales/vi/finder.json'),
    myUnis: () => import('./locales/vi/myUnis.json'),
    settings: () => import('./locales/vi/settings.json'),
  },
};

/**
 * i18next backend that resolves the languages left out of `resources`. i18next calls it for every
 * namespace of a language the first time that language is needed, and `changeLanguage` only
 * settles once those bundles are in memory.
 */
const lazyBundles = {
  type: 'backend' as const,
  init: () => undefined,
  read(
    language: string,
    namespace: string,
    callback: (error: Error | null, data: Record<string, unknown> | false) => void,
  ): void {
    const load = LAZY[language]?.[namespace];
    if (!load) {
      callback(null, false);
      return;
    }
    load()
      .then((module) => callback(null, module.default))
      .catch((error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), false));
  },
};

void i18n.use(lazyBundles).use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  ns: [...NAMESPACES],
  defaultNS: 'common',
  partialBundledLanguages: true,
  interpolation: { escapeValue: false },
  // A namespace can only be missing while its language chunk is still in flight; rendering the key
  // for that instant beats suspending the whole screen.
  react: { useSuspense: false },
});

// Keep <html lang> in step with the UI language for every change path.
i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
});
document.documentElement.lang = i18n.resolvedLanguage ?? 'en';

export default i18n;
