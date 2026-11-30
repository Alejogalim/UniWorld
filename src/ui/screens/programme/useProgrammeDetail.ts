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
import type { SqlClient } from '@/core/ports';
import { getDb } from '@/db/client';
import { useProfile } from '@/store/profile';
import {
  loadProfileAnswers,
  mergeProfileAnswers,
  saveProfileAnswer,
  type DetailAnswerField,
} from '@/store/programmeDetail';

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
  /** Saves one inline answer and recomputes the verdicts on device, no network. */
  saveAnswer(field: DetailAnswerField, storedValue: unknown, patch: Partial<Profile>): Promise<void>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The app's plugin-sql handle is `select`/`execute`; the core talks `query`/`execute`. */
async function detailSql(): Promise<SqlClient> {
  const db = await getDb();
  return {
    query: (sql, params) => db.select(sql, params as unknown[]),
    execute: (sql, params) => db.execute(sql, params as unknown[]),
  };
}

/**
 * Runs the programme detail layers for one row: rules first, then the portal,
 * official facts and verdicts as they arrive. Leaving the page aborts the whole
 * run; answers are saved to SQLite and folded into the profile locally.
 */
export function useProgrammeDetail(row: ProgrammeRow | null): ProgrammeDetailModel | null {
  const core = useCore();
  const baseProfile = useProfile((state) => state.profile);
  const profileLoaded = useProfile((state) => state.loaded);
  const [profile, setProfile] = useState<Profile | null>(null);
  const profileRef = useRef<Profile | null>(null);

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

  // Base profile + the plan-44 answers stored by this page.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!baseProfile) {
        profileRef.current = null;
        setProfile(null);
        return;
      }
      const answers = await loadProfileAnswers(await detailSql());
      if (cancelled) return;
      const merged = mergeProfileAnswers(baseProfile, answers);
      profileRef.current = merged;
      setProfile(merged);
    })().catch((err: unknown) => console.warn('Could not load profile answers', err));
    return () => {
      cancelled = true;
    };
  }, [baseProfile]);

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
    async (field: DetailAnswerField, storedValue: unknown, patch: Partial<Profile>) => {
      await saveProfileAnswer(await detailSql(), field, storedValue);
      const current = profileRef.current;
      if (!current) return;
      const next: Profile = { ...current, ...patch };
      profileRef.current = next;
      setProfile(next);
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
