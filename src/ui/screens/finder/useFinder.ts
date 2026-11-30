import { create } from 'zustand';
import i18n from 'i18next';
import { useCore } from '@/app/useCore';
import type { FinderEvent, Scope, SearchInput, UniResult } from '@/core/contracts';
import { FINDER_NEEDS_OPENROUTER, MissingKeyError } from '@/core';
import type { CareerIdea } from '@/core/contracts';
import { factsFromProfile } from '@/core/counselor/facts';
import { normalizeText } from '@/core/normalize';
import { COUNTRY_CODES, countryName } from '@/ui/data/countries';
import { useProfile } from '@/store/profile';

export const MAX_SHOWN_RESULTS = 12;

const OPENROUTER_KEY_MISSING = 'University search needs an OpenRouter key (for verified web search).';
const OPENCODE_KEY_MISSING = 'No OpenCode Go key is configured.';
const ONBOARD_FIRST = 'Complete onboarding before searching.';

/** Core errors are English sentences; map the known ones to i18n keys, show anything else as-is. */
export function finderErrorMessage(message: string): string {
  if (message === FINDER_NEEDS_OPENROUTER || message === OPENROUTER_KEY_MISSING) {
    return i18n.t('key.message', { ns: 'finder' });
  }
  if (message === OPENCODE_KEY_MISSING) return i18n.t('key.noOpencode', { ns: 'finder' });
  if (message === ONBOARD_FIRST) return i18n.t('errors.onboardFirst', { ns: 'finder' });
  return message;
}

/** Id of the latest search run. Events from older runs (cancelled by "New search" or a reset) are ignored. */
let runId = 0;

/** AbortController per live run, so "Stop" cancels the exact run the store is on. */
const controllerByRun = new Map<number, AbortController>();

export interface FinderFilters {
  tuitionFreeOnly: boolean;
  spokenLanguagesOnly: boolean;
  includeNeedToLearn: boolean;
}

export type FinderPhase = 'idle' | 'searching' | 'done' | 'error';

export interface FinderError {
  /** The OpenRouter key is missing: show the key note instead of a retry. */
  missingKey: boolean;
  message: string;
}

interface FinderState {
  careers: string[];
  /** English degree keywords handed over by the counselor, so the finder skips its own keyword call. */
  degreeKeywords: string[];
  scope: Scope;
  filters: FinderFilters;
  phase: FinderPhase;
  progress: string[];
  results: UniResult[];
  summary: { verified: number; removed: number } | null;
  /** Model + AI-call count for the finished run, from the done event. */
  usage: { model: string; aiCalls: number } | null;
  error: FinderError | null;
  /** The search is shown in the two-column layout until "New search". */
  editing: boolean;
  setCareers(careers: string[]): void;
  /** One career idea as the search: its title, its English degrees, and the limits the student stated. */
  setCareerHandoff(career: Pick<CareerIdea, 'title'> & Partial<Pick<CareerIdea, 'fieldOfStudy' | 'degreeKeywords'>>): void;
  addCareer(career: string): void;
  removeCareer(career: string): void;
  setScope(scope: Scope): void;
  toggleCountry(iso: string): void;
  setContinent(continent: NonNullable<Extract<Scope, { kind: 'continent' }>['continent']>): void;
  setFilter<K extends keyof FinderFilters>(key: K, value: FinderFilters[K]): void;
  setEditing(editing: boolean): void;
  search(opts?: { refresh?: boolean }): Promise<void>;
  /** Stops the current run: results read so far stay on screen. */
  stop(): void;
  reset(): void;
}

const INITIAL = {
  careers: [] as string[],
  degreeKeywords: [] as string[],
  scope: { kind: 'global' } as Scope,
  filters: { tuitionFreeOnly: false, spokenLanguagesOnly: true, includeNeedToLearn: false },
  phase: 'idle' as FinderPhase,
  progress: [] as string[],
  results: [] as UniResult[],
  summary: null,
  usage: null,
  error: null,
  editing: false,
};

/** Back to the first-run state: no careers, scope or filters. Used when all local data is deleted. */
export function resetFinderState(): void {
  runId++;
  controllerByRun.get(runId - 1)?.abort();
  controllerByRun.delete(runId - 1);
  useFinder.setState({ ...INITIAL });
}

/** Country codes named in the counselor's limits ("I need to stay in Spain"). Latin-script names only. */
export function countriesInLimits(limits: readonly string[], uiLang: string): string[] {
  if (limits.length === 0) return [];
  const text = ` ${normalizeText(limits.join(' '))} `;
  const hits: string[] = [];
  for (const code of COUNTRY_CODES) {
    for (const name of new Set([countryName(code, 'en'), countryName(code, uiLang)])) {
      const normalized = normalizeText(name);
      if (normalized.length < 4) continue;
      if (text.includes(` ${normalized} `)) {
        hits.push(code);
        break;
      }
    }
    if (hits.length >= 5) break;
  }
  return hits;
}

/** Keeps results sorted by fit (best first) and capped; a repeated rorId replaces the old row. */
export function insertResult(list: UniResult[], uni: UniResult): UniResult[] {
  const rest = list.filter((r) => r.rorId !== uni.rorId);
  return [...rest, uni].sort((a, b) => b.fit.overall - a.fit.overall).slice(0, MAX_SHOWN_RESULTS);
}

/** In-memory Finder state. It survives navigation, so a finished search is still there when the student returns. */
export const useFinder = create<FinderState>((set, get) => ({
  ...INITIAL,
  setCareers: (careers) => set({ careers }),
  setCareerHandoff: (career) => {
    const profile = useProfile.getState().profile;
    const facts = factsFromProfile(profile?.counselorFacts);
    const keywords = [...new Set([career.fieldOfStudy ?? '', ...(career.degreeKeywords ?? [])])]
      .map((keyword) => keyword.trim())
      .filter(Boolean);
    const countries = countriesInLimits(facts.limits, profile?.uiLang ?? 'en');
    const scope = get().scope;
    set({
      careers: [career.title],
      degreeKeywords: keywords,
      // A limit the student stated wins over a global scope; an explicit choice stays.
      scope: scope.kind === 'global' && countries.length > 0 ? { kind: 'countries', codes: countries } : scope,
      filters:
        profile?.budget && 'freeOnly' in profile.budget
          ? { ...get().filters, tuitionFreeOnly: true }
          : get().filters,
    });
  },
  addCareer: (career) => {
    const value = career.trim();
    if (!value || get().careers.includes(value)) return;
    set({ careers: [...get().careers, value] });
  },
  removeCareer: (career) => set({ careers: get().careers.filter((c) => c !== career) }),
  setScope: (scope) => set({ scope }),
  toggleCountry: (iso) => {
    const scope = get().scope;
    const codes = scope.kind === 'countries' ? scope.codes : [];
    const next = codes.includes(iso) ? codes.filter((c) => c !== iso) : [...codes, iso];
    set({ scope: next.length ? { kind: 'countries', codes: next } : { kind: 'global' } });
  },
  setContinent: (continent) => {
    const scope = get().scope;
    const same = scope.kind === 'continent' && scope.continent === continent;
    set({ scope: same ? { kind: 'global' } : { kind: 'continent', continent } });
  },
  setFilter: (key, value) => set({ filters: { ...get().filters, [key]: value } }),
  setEditing: (editing) => set({ editing }),
  search: async (opts) => {
    const { careers, degreeKeywords, scope, filters } = get();
    if (careers.length === 0 || get().phase === 'searching') return;
    const id = ++runId;
    const controller = new AbortController();
    controllerByRun.set(id, controller);
    set({
      phase: 'searching',
      progress: [],
      results: [],
      summary: null,
      usage: null,
      error: null,
      editing: false,
    });
    const input: SearchInput = {
      careers,
      scope,
      filters,
      ...(degreeKeywords.length > 0 ? { degreeKeywords } : {}),
    };
    const onEvent = (event: FinderEvent) => {
      if (id !== runId) return;
      switch (event.type) {
        case 'progress':
          set({ progress: [...get().progress, event.message] });
          break;
        case 'result':
          set({ results: insertResult(get().results, event.uni) });
          break;
        case 'done':
          set({
            phase: 'done',
            summary: { verified: event.verified, removed: event.removed },
            usage: event.usage ?? null,
          });
          break;
        case 'error':
          set({
            phase: 'error',
            error: {
              missingKey: event.message === FINDER_NEEDS_OPENROUTER,
              message: finderErrorMessage(event.message),
            },
          });
          break;
      }
    };
    try {
      await useCore().finder.search(input, onEvent, { refresh: opts?.refresh, signal: controller.signal });
      if (id !== runId) return;
      if (get().phase === 'searching') set({ phase: 'done' });
    } catch (err) {
      if (id !== runId) return;
      // A stopped search keeps the partial results: not an error.
      if (controller.signal.aborted) {
        set({ phase: 'done' });
        return;
      }
      const missingKey = err instanceof MissingKeyError;
      const message = err instanceof Error ? err.message : String(err);
      set({
        phase: 'error',
        error: { missingKey, message: finderErrorMessage(message) },
      });
    } finally {
      controllerByRun.delete(id);
    }
  },
  stop: () => {
    controllerByRun.get(runId)?.abort(new Error('Search stopped.'));
  },
  reset: () => {
    runId++;
    controllerByRun.get(runId - 1)?.abort();
    controllerByRun.delete(runId - 1);
    set({
      ...INITIAL,
      careers: get().careers,
      degreeKeywords: get().degreeKeywords,
      scope: get().scope,
      filters: get().filters,
    });
  },
}));
