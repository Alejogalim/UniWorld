import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import type {
  CheckedFact,
  Lang,
  Money,
  PersonalVerdict,
  ProfileField,
  ProgrammeRow,
} from '@/core/contracts';
import { useProgrammeDetail, type DetailStage } from './useProgrammeDetail';
import { CheckedFactLine } from './CheckedFactLine';
import { InlineAnswer } from './InlineAnswer';
import { Button } from '@/ui/components/ui/button';
import { Panel } from '@/ui/components/Panel';
import { Flag } from '@/ui/components/Flag';
import { ProgressLine } from '@/ui/components/ProgressLine';
import { EmptyState } from '@/ui/components/EmptyState';
import { ErrorNote } from '@/ui/components/ErrorNote';
import { countryName } from '@/ui/data/countries';
import { languageLabel } from '@/ui/data/languages';
import {
  BP_CREDIT,
  CRICOS_CREDIT,
  DAAD_CREDIT,
  DISCOVERUNI_CREDIT,
  PARCOURSUP_CREDIT,
  STUDYINFO_CREDIT,
} from '@/core/sources/index';
import { isWebUrl } from '@/lib/url';

interface ProgrammeLocationState {
  row?: ProgrammeRow;
}

const CREDITS: Record<string, string> = {
  bachelorsportal: BP_CREDIT,
  parcoursup: PARCOURSUP_CREDIT,
  cricos: CRICOS_CREDIT,
  daad: DAAD_CREDIT,
  discoveruni: DISCOVERUNI_CREDIT,
  studyinfo: STUDYINFO_CREDIT,
};

function formatMoney(
  money: Money,
  locale: string,
  periodLabel: (period: Money['period']) => string,
): string {
  const amount = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: money.currency,
    maximumFractionDigits: Number.isInteger(money.amount) ? 0 : 2,
  }).format(money.amount);
  return `${amount} / ${periodLabel(money.period)}`;
}

function formatDate(value: string, locale: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(parsed);
}

function SkeletonRows({ rows = 2 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3 py-3 motion-safe:animate-pulse">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-baseline gap-6">
          <span className="h-3 w-24 rounded-pill bg-hairline" />
          <span className="h-3 flex-1 rounded-pill bg-hairline" />
        </div>
      ))}
    </div>
  );
}

const STAGES: DetailStage[] = ['finding_pages', 'reading', 'extracting'];

function StageTrack({ stage, busy }: { stage: DetailStage; busy: boolean }) {
  const { t } = useTranslation('finder');
  return (
    <ol className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-chart-grey" aria-label={t('programme.stage.label')}>
      {STAGES.map((name, index) => {
        const reached = stage === name || stage === 'done';
        const current = busy && stage === name;
        return (
          <li key={name} className="flex items-center gap-1.5">
            <span
              className={
                current
                  ? 'size-1.5 rounded-full bg-signal'
                  : reached
                    ? 'size-1.5 rounded-full bg-foreground'
                    : 'size-1.5 rounded-full border border-hairline'
              }
              aria-hidden="true"
            />
            <span className={current ? 'text-foreground' : undefined}>{t(`programme.stage.${name}`)}</span>
            {index < STAGES.length - 1 && <span aria-hidden="true">·</span>}
          </li>
        );
      })}
    </ol>
  );
}

function VerdictChip({ verdict }: { verdict: PersonalVerdict }) {
  const { t } = useTranslation('finder');
  // Fees and visa are information, not a pass/fail: they read "Info", never
  // "You meet this" or "Not yet".
  const informative = verdict.item === 'fees' || verdict.item === 'visa';
  const tone =
    verdict.verdict === 'meets'
      ? 'border-evidence/40 text-evidence'
      : verdict.verdict === 'not_yet'
        ? 'border-signal/40 text-signal'
        : 'border-hairline text-chart-grey';
  const label = informative && verdict.verdict === 'unknown'
    ? t('programme.verdictText.info')
    : t(`programme.verdict.${verdict.verdict}`);
  const text = verdict.key ? t(verdict.key, verdict.params ?? {}) : verdict.text;
  return (
    <span className={`inline-flex max-w-full min-h-7 items-center gap-1.5 rounded-pill border px-3 py-0.5 text-[0.8125rem] leading-tight ${tone}`}>
      <span className="font-medium">{label}</span>
      <span className="min-w-0 break-words">{text}</span>
    </span>
  );
}

interface FactSpec {
  key: string;
  label: string;
  fact: CheckedFact<unknown>;
  format?: (value: unknown) => ReactNode;
}

function factHasValue(fact: CheckedFact<unknown>): boolean {
  return (fact.status === 'verified' || fact.status === 'conflicting') && fact.value !== null;
}

/**
 * DESIGN.md fact list: found facts first, missing facts after, each group in
 * its original order, and one source number per evidence block counted down
 * the page (`markers.next` is shared by the sections in render order).
 */
function SectionFacts({ rows, markers }: { rows: FactSpec[]; markers: { next: number } }) {
  const found = rows.filter((row) => factHasValue(row.fact));
  const missing = rows.filter((row) => !factHasValue(row.fact));
  return (
    <>
      {[...found, ...missing].map((row) => {
        const index = factHasValue(row.fact) ? markers.next++ : undefined;
        const candidateIndexes = (row.fact.candidates ?? []).slice(1).map(() => markers.next++);
        return (
          <CheckedFactLine
            key={row.key}
            label={row.label}
            fact={row.fact}
            format={row.format}
            index={index}
            candidateIndexes={candidateIndexes}
          />
        );
      })}
    </>
  );
}

/** Rules carry their own citation (year + link), shown next to the value they explain. */
function RuleLine({ label, text, url, year }: { label: string; text: string; url?: string; year?: number }) {
  return (
    <div className="grid min-h-11 grid-cols-1 items-baseline gap-x-6 gap-y-1 border-b border-hairline py-3 @min-[36rem]:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]">
      <span className="text-sm leading-[1.55] text-chart-grey">{label}</span>
      <span className="min-w-0 text-sm leading-[1.55] text-foreground">
        {text}
        {url && isWebUrl(url) && (
          <>
            {' '}
            <a
              href={url}
              onClick={(event) => {
                event.preventDefault();
                openUrl(url).catch((error: unknown) => console.error('Could not open rule source', error));
              }}
              className="font-mono text-[11px] tabular-nums text-chart-grey underline decoration-hairline underline-offset-2 hover:text-foreground"
            >
              {year ?? ''}
            </a>
          </>
        )}
      </span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel className="p-6 @min-[36rem]:p-8">
      <h2 className="type-title mb-2 text-foreground">{title}</h2>
      <div className="flex flex-col">{children}</div>
    </Panel>
  );
}

function MissingRow({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation('finder');
  return (
    <div className="mx-auto flex w-full max-w-[800px] flex-col gap-6 px-6 pt-2 pb-12">
      <Button variant="quiet" size="sm" className="-ml-4 self-start" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        {t('programme.back')}
      </Button>
      <EmptyState title={t('programme.missingRowTitle')} description={t('programme.missingRow')} />
    </div>
  );
}

/** The programme page route: the row arrives from the finder through router state. */
export function ProgrammeScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const row = (location.state as ProgrammeLocationState | null)?.row ?? null;

  if (!row) {
    return <MissingRow onBack={() => navigate('/finder')} />;
  }
  return <ProgrammeDetailView row={row} onBack={() => navigate(-1)} />;
}

function ProgrammeDetailView({ row, onBack }: { row: ProgrammeRow; onBack: () => void }) {
  const { t, i18n } = useTranslation('finder');
  const model = useProgrammeDetail(row);
  const locale = i18n.resolvedLanguage ?? 'en';
  const uiLang = i18n.resolvedLanguage ?? 'en';
  const periodLabel = (period: Money['period']) => t(`programme.period.${period}`);
  if (!model) return null;

  const { rules, partial, detail, stage, verdicts, usage, error, busy, profile, saveAnswer, refresh } = model;
  const facts = (detail ?? partial) as unknown as Record<string, unknown>;
  const merged = <T,>(key: string, fallback: T): T => (facts[key] as T | undefined) ?? fallback;

  const requirements = merged<{ diploma: string; text: CheckedFact<string> }[]>('requirements', []);
  const languageTests = merged<{ kind: string; lang: Lang; min: CheckedFact<number> }[]>('languageTests', []);
  const fees = merged<{ status: string; fee: CheckedFact<Money> }[]>('fees', []);
  const deadlines = merged<{ intake: string; label: string; date: CheckedFact<string> }[]>('deadlines', []);
  const overview = merged<CheckedFact<string> | null>('overview', null);
  const duration = merged<CheckedFact<number> | null>('durationMonths', null);
  const languages = merged<CheckedFact<Lang[]> | null>('languages', null);
  const startDates = merged<CheckedFact<string[]> | null>('startDates', null);
  const route = merged<CheckedFact<{ name: string; url: string }> | null>('route', null);
  const scholarships = merged<CheckedFact<string> | null>('scholarships', null);
  const applyUrl = merged<CheckedFact<string> | null>('applyUrl', null);

  const needs = useMemo(() => {
    const fields: ProfileField[] = [];
    for (const verdict of verdicts) {
      for (const field of verdict.needs ?? []) {
        if (!fields.includes(field) && field !== 'budget') fields.push(field);
      }
    }
    return fields;
  }, [verdicts]);

  const markers = { next: 1 };
  const bySection = (items: PersonalVerdict['item'][]) => verdicts.filter((verdict) => items.includes(verdict.item));
  const chips = (items: PersonalVerdict['item'][]) => (
    <div className="flex flex-col gap-2 pt-3">
      {bySection(items).map((verdict) => (
        <VerdictChip key={`${verdict.item}-${verdict.verdict}`} verdict={verdict} />
      ))}
      {profile &&
        needs
          .filter((field) => {
            // IB-only questions never write a non-IB profile.
            if ((field === 'subjects' || field === 'grades') && profile.diploma?.kind !== 'IB') {
              return false;
            }
            return bySection(items).some((verdict) => verdict.needs?.includes(field));
          })
          .map((field) => (
            <InlineAnswer key={field} field={field} profile={profile} onSave={saveAnswer} />
          ))}
    </div>
  );

  const place = [row.city, countryName(row.countryCode, uiLang)].filter(Boolean).join(', ');
  const credit = CREDITS[row.source] ?? t('programme.dataFrom', { source: row.source });
  const checked = detail?.checkedAt ? formatDate(detail.checkedAt.slice(0, 10), locale) : null;
  // Tuition, duration, language and start dates are facts of their sections now;
  // only the listing's own application-period sentence has no field of its own.
  const deadlineNote = row.applyDeadlineText ?? null;

  const showSkeleton = (has: boolean) => busy && !has;

  const applyRows: FactSpec[] = [
    ...requirements.map((entry) => ({
      key: `req-${entry.diploma}`,
      label: entry.diploma,
      fact: entry.text as CheckedFact<unknown>,
    })),
    ...languageTests.map((entry) => ({
      key: `test-${entry.kind}-${entry.lang}`,
      label: `${entry.kind} · ${languageLabel(entry.lang, uiLang)}`,
      fact: entry.min as CheckedFact<unknown>,
      format: (value: unknown) => String(value),
    })),
  ];
  const payRows: FactSpec[] = [
    ...fees.map((entry) => ({
      key: `fee-${entry.status}`,
      label: t(`programme.feeStatus.${entry.status}`),
      fact: entry.fee as CheckedFact<unknown>,
      format: (value: unknown) => formatMoney(value as Money, locale, periodLabel),
    })),
    ...(scholarships
      ? [{ key: 'scholarships', label: t('programme.scholarships'), fact: scholarships as CheckedFact<unknown> }]
      : []),
    ...(applyUrl
      ? [
          {
            key: 'applyUrl',
            label: t('programme.applyLink'),
            fact: applyUrl as CheckedFact<unknown>,
            format: (value: unknown) => {
              const url = String(value);
              return isWebUrl(url) ? (
                <a
                  href={url}
                  onClick={(event) => {
                    event.preventDefault();
                    openUrl(url).catch((err: unknown) => console.error(err));
                  }}
                  className="break-all underline decoration-hairline underline-offset-2 hover:text-signal"
                >
                  {url}
                </a>
              ) : (
                url
              );
            },
          },
        ]
      : []),
  ];
  const whenRows: FactSpec[] = [
    ...(route
      ? [
          {
            key: 'route',
            label: t('programme.route'),
            fact: route as CheckedFact<unknown>,
            format: (value: unknown) => {
              const named = value as { name: string; url: string };
              return (
                <>
                  {named.name}
                  {isWebUrl(named.url) && (
                    <>
                      {' '}
                      <a
                        href={named.url}
                        onClick={(event) => {
                          event.preventDefault();
                          openUrl(named.url).catch((err: unknown) => console.error(err));
                        }}
                        className="font-mono text-xs text-chart-grey underline decoration-hairline underline-offset-2 hover:text-foreground"
                      >
                        {named.url}
                      </a>
                    </>
                  )}
                </>
              );
            },
          },
        ]
      : []),
    ...deadlines.map((entry) => ({
      key: `deadline-${entry.intake}-${entry.label}`,
      label: `${entry.label} · ${entry.intake}`,
      fact: entry.date as CheckedFact<unknown>,
      format: (value: unknown) => formatDate(String(value), locale),
    })),
  ];
  const programmeRows: FactSpec[] = [
    ...(overview ? [{ key: 'overview', label: t('programme.overview'), fact: overview as CheckedFact<unknown> }] : []),
    ...(duration
      ? [
          {
            key: 'duration',
            label: t('programme.duration'),
            fact: duration as CheckedFact<unknown>,
            format: (value: unknown) => t('programme.months', { count: Number(value) }),
          },
        ]
      : []),
    ...(languages
      ? [
          {
            key: 'languages',
            label: t('programme.languages'),
            fact: languages as CheckedFact<unknown>,
            format: (value: unknown) =>
              (value as Lang[]).map((code) => languageLabel(code, uiLang)).join(', '),
          },
        ]
      : []),
    ...(startDates
      ? [
          {
            key: 'startDates',
            label: t('programme.startDates'),
            fact: startDates as CheckedFact<unknown>,
            format: (value: unknown) => (value as string[]).join(', '),
          },
        ]
      : []),
  ];

  return (
    <div className="@container mx-auto flex w-full max-w-[800px] flex-col gap-3 px-6 pt-2 pb-12">
      <Button variant="quiet" size="sm" className="-ml-4 self-start" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />
        {t('programme.back')}
      </Button>

      <Panel className="p-6 @min-[36rem]:p-8">
        <header className="flex flex-col gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <Flag code={row.countryCode} className="mt-1 size-6" />
            <div className="min-w-0 flex flex-col gap-1">
              <h1 className="type-headline min-w-0 break-words text-foreground">{row.title}</h1>
              <p className="type-title text-foreground">{row.university.name}</p>
              <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm leading-[1.55] text-chart-grey">
                {place && <span>{place}</span>}
                {place && <span aria-hidden="true">·</span>}
                <span>{credit}</span>
                {checked && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t('programme.checked')} <span className="font-mono tabular-nums">{checked}</span>
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {row.source === 'bachelorsportal' && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openUrl(row.sourceUrl).catch((err: unknown) => console.error(err))}
              >
                <ExternalLink aria-hidden="true" />
                {t('programme.viewPortal')}
              </Button>
            )}
            <Button variant="quiet" size="sm" className="-mr-4 ml-auto" disabled={busy} onClick={refresh}>
              <RefreshCw aria-hidden="true" />
              {t('programme.refresh')}
            </Button>
          </div>

          <StageTrack stage={stage} busy={busy} />
          {busy && <ProgressLine message={t(`programme.stage.${stage === 'loading' ? 'finding_pages' : stage}`)} />}
          {usage && !busy && (
            <p className="font-mono text-[11px] tabular-nums text-chart-grey">
              {t('programme.usage', {
                pages: usage.pages,
                searches: usage.searches,
                calls: usage.aiCalls,
                ms: usage.ms,
              })}
            </p>
          )}
          {error && <ErrorNote message={error} />}
        </header>
      </Panel>

      <Section title={t('programme.sections.apply')}>
        {rules ? (
          <>
            <RuleLine
              label={t('programme.recognition')}
              text={rules.recognition.reason}
              url={rules.recognition.citation?.url}
              year={rules.recognition.citation?.effectiveYear}
            />
            <RuleLine
              label={t('programme.languageFloor')}
              text={rules.languageFloor.value ?? t('programme.notSet')}
              url={rules.languageFloor.citation?.url}
              year={rules.languageFloor.citation?.effectiveYear}
            />
          </>
        ) : (
          <RuleLine label={t('programme.recognition')} text={t('programme.noRules')} />
        )}

        {showSkeleton(applyRows.length > 0) && <SkeletonRows />}
        <SectionFacts rows={applyRows} markers={markers} />
        {!busy && applyRows.length === 0 && (
          <p className="py-2 text-sm text-chart-grey">{t('programme.notPublishedAny')}</p>
        )}
        {chips(['recognition', 'subjects', 'grades', 'language'])}
      </Section>

      <Section title={t('programme.sections.pay')}>
        {rules ? (
          <>
            <RuleLine
              label={t('programme.feeStatusLabel')}
              text={rules.feeStatus.reason}
              url={rules.feeStatus.citation?.url}
              year={rules.feeStatus.citation?.effectiveYear}
            />
            {rules.defaultFee.value && (
              <RuleLine
                label={t('programme.defaultFee')}
                text={formatMoney(rules.defaultFee.value, locale, periodLabel)}
                url={rules.defaultFee.citation?.url}
                year={rules.defaultFee.citation?.effectiveYear}
              />
            )}
          </>
        ) : null}
        {showSkeleton(payRows.length > 0) && <SkeletonRows />}
        <SectionFacts rows={payRows} markers={markers} />
        {chips(['fees'])}
      </Section>

      <Section title={t('programme.sections.when')}>
        {rules?.routes.map((nationalRoute) => (
          <RuleLine
            key={nationalRoute.name}
            label={t('programme.nationalRoute')}
            text={[
              nationalRoute.name,
              ...nationalRoute.deadlines.map((deadline) => `${deadline.label}: ${formatDate(deadline.date, locale)}`),
            ].join(' · ')}
            url={nationalRoute.url}
          />
        ))}
        {showSkeleton(whenRows.length > 0) && <SkeletonRows />}
        <SectionFacts rows={whenRows} markers={markers} />
        {deadlineNote && (
          <p className="pt-3 text-sm leading-[1.55] text-chart-grey">
            {deadlineNote}{' '}
            <a
              href={row.sourceUrl}
              onClick={(event) => {
                event.preventDefault();
                if (!isWebUrl(row.sourceUrl)) return;
                openUrl(row.sourceUrl).catch((error: unknown) => console.error('Could not open listing', error));
              }}
              className="font-mono text-[11px] text-chart-grey underline decoration-hairline underline-offset-2 hover:text-foreground"
            >
              {credit}
            </a>
          </p>
        )}
        {chips(['deadline'])}
      </Section>

      <Section title={t('programme.sections.visa')}>
        {rules ? (
          <RuleLine
            label={t('programme.visaLabel')}
            text={[
              rules.visa.reason,
              rules.visa.value.fundsProof
                ? t('programme.fundsProof', { money: formatMoney(rules.visa.value.fundsProof, locale, periodLabel) })
                : '',
            ]
              .filter(Boolean)
              .join(' ')}
            url={rules.visa.citation?.url}
            year={rules.visa.citation?.effectiveYear}
          />
        ) : (
          <RuleLine label={t('programme.visaLabel')} text={t('programme.noRules')} />
        )}
        {chips(['visa'])}
      </Section>

      <Section title={t('programme.sections.programme')}>
        {busy && !overview && <SkeletonRows />}
        <SectionFacts rows={programmeRows} markers={markers} />
      </Section>
    </div>
  );
}
