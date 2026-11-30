import { useCallback, useEffect, useRef, useState } from 'react';
import { useCore } from '@/app/useCore';
import type {
  CountryRulesResult,
  DetailEvent,
  PersonalVerdict,
  Profile,
  ProgrammeDetail,
  ProgrammeRow,
} from '@/core/contracts';
import { computeVerdicts } from '@/core/detail/verdicts';
import { evaluateCountryRules } from '@/core/rules/index';
import { useProfile } from '@/store/profile';

export type DetailStage = 'loading' | 'finding_pages' | 'reading' | 'extracting' | 'done';

export interface DetailUsage {
  pages: number;
  searches: number;
  aiCalls: number;
  ms: number;
}

export interface ProgrammeDetailModel {
  row: ProgrammeRow;
  rules: CountryRulesResult | null;
  /** Sections that arrived so far; `detail` is the complete one. */
  partial: Partial<ProgrammeDetail>;
  detail: ProgrammeDetail | null;
  stage: DetailStage;
  verdicts: PersonalVerdict[];
  usage: DetailUsage | null;
  error: string | null;
  busy: boolean;
  profile: Profile | null;
  refresh(): void;
  /** Saves one inline answer to the profile and recomputes the verdicts on device, no network. */
  saveAnswer(patch: Partial<Profile>): Promise<void>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Runs the programme detail layers for one row: rules first, then the portal,
 * official facts and verdicts as they arrive. Leaving the page aborts the whole
 * run; answers are saved to SQLite and folded into the profile locally.
 */
export function useProgrammeDetail(row: ProgrammeRow | null): ProgrammeDetailModel | null {
  const core = useCore();
  const profile = useProfile((state) => state.profile);
  const profileLoaded = useProfile((state) => state.loaded);
  const profileRef = useRef<Profile | null>(profile);

  const [rules, setRules] = useState<CountryRulesResult | null>(null);
  const [partial, setPartial] = useState<Partial<ProgrammeDetail>>({});
  const [detail, setDetail] = useState<ProgrammeDetail | null>(null);
  const [stage, setStage] = useState<DetailStage>('loading');
  const [verdicts, setVerdicts] = useState<PersonalVerdict[]>([]);
  const [usage, setUsage] = useState<DetailUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [run, setRun] = useState(0);

  const detailRef = useRef<ProgrammeDetail | null>(null);
  const rulesRef = useRef<CountryRulesResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!profileLoaded) void useProfile.getState().load().catch(() => undefined);
  }, [profileLoaded]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  const apply = useCallback((event: DetailEvent) => {
    switch (event.type) {
      case 'rules':
        rulesRef.current = event.rules;
        setRules(event.rules);
        break;
      case 'stage':
        setStage(event.stage);
        break;
      case 'facts':
        setPartial((current) => ({ ...current, ...event.detail }));
        break;
      case 'verdicts':
        setVerdicts(event.verdicts);
        break;
      case 'done':
        detailRef.current = event.detail;
        setDetail(event.detail);
        setPartial({});
        setUsage(event.usage ?? null);
        setStage('done');
        break;
      case 'error':
        setError(event.message);
        break;
      default:
        break;
    }
  }, []);

  useEffect(() => {
    if (!row) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setStage('loading');
    // A refresh (or another row) starts from skeletons: no stale facts linger
    // under the new run.
    detailRef.current = null;
    setDetail(null);
    setPartial({});
    setVerdicts([]);
    setUsage(null);
    setRules(null);

    core.finder
      .programme(row, apply, { signal: controller.signal, refresh: run > 0 || undefined })
      .then((loaded) => {
        if (controller.signal.aborted) return;
        detailRef.current = loaded;
        setDetail(loaded);
        setBusy(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(messageOf(err));
        setBusy(false);
      });

    return () => controller.abort();
    // The row identity drives the run; `run` is the explicit Refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.source, row?.sourceKey, run]);

  const saveAnswer = useCallback(
    async (patch: Partial<Profile>) => {
      const current = useProfile.getState().profile;
      if (!current) return;
      const next: Profile = { ...current, ...patch };
      await useProfile.getState().save(next);
      profileRef.current = next;
      if (!row) return;
      const nextRules = evaluateCountryRules(row.countryCode, next);
      rulesRef.current = nextRules;
      setRules(nextRules);
      const currentDetail = detailRef.current;
      if (currentDetail) setVerdicts(computeVerdicts(currentDetail, nextRules, next));
    },
    [row],
  );

  const refresh = useCallback(() => setRun((value) => value + 1), []);

  if (!row) return null;
  return {
    row,
    rules,
    partial,
    detail,
    stage,
    verdicts,
    usage,
    error,
    busy,
    profile,
    refresh,
    saveAnswer,
  };
}
