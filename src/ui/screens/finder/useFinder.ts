import { create } from 'zustand';
import i18n from 'i18next';
import { useCore } from '@/app/useCore';
import type {
  CareerIdea,
  ProgrammeSearchEvent,
  RankedProgramme,
  Scope,
  SearchInput,
  SourceId,
} from '@/core/contracts';
import { factsFromProfile } from '@/core/counselor/facts';
import { countriesInLimits } from './careerLimits';
import { useProfile } from '@/store/profile';

export interface FinderFilters {
  tuitionFreeOnly: boolean;
  spokenLanguagesOnly: boolean;
  includeNeedToLearn: boolean;
}

export type FinderPhase = 'idle' | 'searching' | 'done' | 'error';

/** One credit line per source actually used, from the core's `source` events. */
export interface FinderSource {
  source: SourceId;
  credit: string;
  total: number;
  truncated: boolean;
}

export interface FinderUsage {
  sources: number;
  rows: number;
  aiCalls: number;
  ms: number;
}

interface FinderState {
  careers: string[];
  /** English fields handed over by the counselor (empty = derive from the career titles). */
  fieldOfStudy: string[];
  /** English degree keywords handed over by the counselor. */
  degreeKeywords: string[];
  scope: Scope;
  filters: FinderFilters;
  phase: FinderPhase;
  /** Which layer is running: real listings, or the one optional ranking call. */
  stage: 'sources' | 'ranking' | null;
  /** Preview rows while sources stream, then the ranked list. */
  rows: RankedProgramme[];
  ranked: boolean;
  sources: FinderSource[];
  /** True once the query was widened because the narrow one found nothing. */
  widened: boolean;
  usage: FinderUsage | null;
  error: string | null;
  /** The search is shown in the two-column layout until "New search". */
  editing: boolean;
  setCareers(careers: string[]): void;
  /** One career idea as the search: its title, its English field and keywords, and its limits. */
  setCareerHandoff(
    career: Pick<CareerIdea, 'title'> & Partial<Pick<CareerIdea, 'fieldOfStudy' | 'degreeKeywords'>>,
  ): void;
  addCareer(career: string): void;
  removeCareer(career: string): void;
  setScope(scope: Scope): void;
  toggleCountry(iso: string): void;
  setContinent(continent: NonNullable<Extract<Scope, { kind: 'continent' }>['continent']>): void;
  setFilter<K extends keyof FinderFilters>(key: K, value: FinderFilters[K]): void;
  setEditing(editing: boolean): void;
  search(opts?: { refresh?: boolean }): Promise<void>;
  /** Stops the current run: rows read so far stay on screen. */
  stop(): void;
  reset(): void;
}

const INITIAL = {
  careers: [] as string[],
  fieldOfStudy: [] as string[],
  degreeKeywords: [] as string[],
  scope: { kind: 'global' } as Scope,
  filters: { tuitionFreeOnly: false, spokenLanguagesOnly: true, includeNeedToLearn: false },
  phase: 'idle' as FinderPhase,
  stage: null,
  rows: [] as RankedProgramme[],
  ranked: false,
  sources: [] as FinderSource[],
  widened: false,
  usage: null,
  error: null,
  editing: false,
};

/** Id of the latest search run. Events from older runs (cancelled by "New search" or a reset) are ignored. */
let runId = 0;
const controllerByRun = new Map<number, AbortController>();

export function resetFinderState(): void {
  runId += 1;
  controllerByRun.get(runId - 1)?.abort();
  controllerByRun.delete(runId - 1);
  useFinder.setState({ ...INITIAL });
}

/** In-memory Finder state. It survives navigation, so a finished search is still there when the student returns. */
export const useFinder = create<FinderState>((set, get) => ({
  ...INITIAL,
  setCareers: (careers) => set({ careers, fieldOfStudy: [], degreeKeywords: [] }),
  setCareerHandoff: (career) => {
    const profile = useProfile.getState().profile;
    const facts = factsFromProfile(profile?.counselorFacts);
    const fields = [
      ...new Set([career.fieldOfStudy ?? '', ...(career.degreeKeywords ?? [])].map((value) => value.trim())),
    ].filter(Boolean);
    const countries = countriesInLimits(facts.limits, profile?.uiLang ?? 'en');
    const scope = get().scope;
    set({
      careers: [career.title],
      fieldOfStudy: career.fieldOfStudy ? [career.fieldOfStudy] : [],
      degreeKeywords: fields,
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
    // The student changed the careers, so the counselor's English fields for the
    // old ones no longer apply: let the finder derive fresh ones.
    set({ careers: [...get().careers, value], fieldOfStudy: [], degreeKeywords: [] });
  },
  removeCareer: (career) =>
    set({ careers: get().careers.filter((c) => c !== career), fieldOfStudy: [], degreeKeywords: [] }),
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
    const { careers, fieldOfStudy, degreeKeywords, scope, filters } = get();
    if (careers.length === 0 || get().phase === 'searching') return;
    const id = ++runId;
    const controller = new AbortController();
    controllerByRun.set(id, controller);
    set({
      phase: 'searching',
      stage: 'sources',
      rows: [],
      ranked: false,
      sources: [],
      widened: false,
      usage: null,
      error: null,
      editing: false,
    });
    const input: SearchInput = {
      careers,
      scope,
      filters,
      ...(fieldOfStudy.length > 0 ? { fieldOfStudy } : {}),
      ...(degreeKeywords.length > 0 ? { degreeKeywords } : {}),
    };
    const onEvent = (event: ProgrammeSearchEvent) => {
      if (id !== runId) return;
      switch (event.type) {
        case 'stage':
          // A second "sources" stage after rows already arrived is the widen pass.
          set({
            stage: event.stage,
            widened: get().widened || (event.stage === 'sources' && get().sources.length > 0),
          });
          break;
        case 'source': {
          const rest = get().sources.filter((entry) => entry.source !== event.source);
          set({
            sources: [
              ...rest,
              { source: event.source, credit: event.credit, total: event.total, truncated: event.truncated },
            ],
          });
          break;
        }
        case 'rows':
          set({ rows: event.rows });
          break;
        case 'ranked':
          set({ rows: event.rows, ranked: true });
          break;
        case 'done':
          set({ phase: 'done', usage: event.usage ?? null, stage: null });
          break;
        case 'error':
          set({ phase: 'error', error: event.message, stage: null });
          break;
      }
    };
    try {
      await useCore().finder.search(input, onEvent, {
        refresh: opts?.refresh,
        signal: controller.signal,
      });
      if (id !== runId) return;
      if (get().phase === 'searching') set({ phase: 'done', stage: null });
    } catch (err) {
      if (id !== runId) return;
      // A stopped search keeps the partial rows: not an error.
      if (controller.signal.aborted) {
        set({ phase: 'done', stage: null });
        return;
      }
      set({
        phase: 'error',
        stage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      controllerByRun.delete(id);
    }
  },
  stop: () => {
    controllerByRun.get(runId)?.abort(new Error('Search stopped.'));
  },
  reset: () => {
    runId += 1;
    controllerByRun.get(runId - 1)?.abort();
    controllerByRun.delete(runId - 1);
    set({
      ...INITIAL,
      careers: get().careers,
      fieldOfStudy: get().fieldOfStudy,
      degreeKeywords: get().degreeKeywords,
      scope: get().scope,
      filters: get().filters,
    });
  },
}));

/** The error copy the UI shows: core messages are already plain sentences. */
export function finderErrorMessage(message: string): string {
  if (message === 'Every programme source failed. Check your connection and try again.') {
    return i18n.t('errors.sourcesFailed', { ns: 'finder' });
  }
  return message;
}
