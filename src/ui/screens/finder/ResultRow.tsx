import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useNavigate } from 'react-router';
import { motion, useReducedMotion } from 'framer-motion';
import { Bookmark, BookmarkCheck } from 'lucide-react';
import type { Lang, Money, ProgrammeRow, RankedProgramme, UiLang } from '@/core/contracts';
import { languageName } from '@/ui/data/languages';
import { countryName } from '@/ui/data/countries';
import { Badge } from '@/ui/components/Chip';
import { Flag } from '@/ui/components/Flag';

const EASE = [0.2, 0, 0, 1] as const;

function formatMoney(money: Money, locale: string): string {
  let amount: string;
  try {
    amount = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: money.currency,
      maximumFractionDigits: Number.isInteger(money.amount) ? 0 : 2,
    }).format(money.amount);
  } catch {
    amount = `${money.amount} ${money.currency}`;
  }
  return `${amount} / ${money.period}`;
}

function durationText(months: number | undefined, t: TFunction<'finder'>): string | null {
  if (!months || months <= 0) return null;
  if (months % 12 === 0) {
    const years = months / 12;
    return years === 1 ? t('row.oneYear') : t('row.years', { count: years });
  }
  return t('row.months', { count: months });
}

interface ResultRowProps {
  entry: RankedProgramme;
  rank: number;
  /** Position in the list, used for the 24ms entrance stagger (capped at eight rows). */
  index: number;
  saved: boolean;
  onSave: (row: ProgrammeRow) => void;
}

/** DESIGN.md "Result row": a ranked hairline row, not a card. */
export function ResultRow({ entry, rank, index, saved, onSave }: ResultRowProps) {
  const { t, i18n } = useTranslation('finder');
  const navigate = useNavigate();
  const reduceMotion = useReducedMotion();
  const uiLang = (i18n.resolvedLanguage ?? 'en') as UiLang;
  const locale = i18n.resolvedLanguage ?? 'en';
  const { row, fit } = entry;

  const open = () => navigate('/finder/programme', { state: { row } });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  };

  const place = [row.city, countryName(row.countryCode, uiLang)].filter(Boolean).join(', ');
  const languages = row.languages ?? [];
  const duration = durationText(row.durationMonths, t);
  const tuition =
    entry.free === true
      ? t('row.free')
      : row.tuition
        ? formatMoney(row.tuition, locale)
        : entry.free === false
          ? t('row.notFreeUnknown')
          : t('row.tuitionUnknown');
  const feeStatus = entry.feeStatus && entry.feeStatus !== 'unknown' ? entry.feeStatus : null;
  const alsoOn = entry.links.map((link) => t(`source.${link.source}`)).filter(Boolean);

  return (
    <motion.li
      layout="position"
      transition={{ layout: { duration: 0.18, ease: EASE } }}
      initial={{ opacity: 0, y: reduceMotion ? 0 : 4 }}
      animate={{ opacity: 1, y: 0, transition: { delay: Math.min(index, 8) * 0.024, duration: 0.18, ease: EASE } }}
      className="border-b border-hairline last:border-b-0"
    >
      <div
        role="link"
        tabIndex={0}
        onClick={open}
        onKeyDown={onKeyDown}
        className="grid cursor-pointer grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-popover py-3 pr-3 pl-2 outline-none transition-colors duration-[120ms] hover:bg-shoal focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-signal @min-[560px]:grid-cols-[2.25rem_minmax(0,1fr)_10.5rem]"
      >
        <span className="numeral-ember pt-0.5 text-[1.75rem] leading-none font-semibold tabular-nums">
          {t('row.rank', { rank })}
        </span>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Flag code={row.countryCode} />
            <h3 className="min-w-0 text-[1.0625rem] leading-[1.35] font-semibold tracking-[-0.005em] break-words text-foreground">
              {row.university.name}
            </h3>
          </div>
          {place && <p className="text-sm leading-[1.55] text-chart-grey">{place}</p>}
          <p className="text-sm leading-[1.55] text-foreground">
            {row.title}
            {row.degree ? ` · ${row.degree}` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {languages.map((code: Lang) => (
              <Badge key={code}>{languageName(code, uiLang)}</Badge>
            ))}
            {duration && <Badge>{duration}</Badge>}
            <Badge>{tuition}</Badge>
            {feeStatus && <Badge>{t(`fee.${feeStatus}`)}</Badge>}
          </div>
          <p className="text-sm leading-[1.55] text-foreground">
            <span className="text-chart-grey">{t('row.why')}: </span>
            {entry.whyFits}
          </p>
          {alsoOn.length > 0 && (
            <p className="text-xs leading-[1.5] text-chart-grey">
              {t('row.alsoOn', { sources: alsoOn.join(', ') })}
            </p>
          )}
        </div>

        <div className="col-span-2 flex flex-wrap items-center gap-1.5 @min-[560px]:col-span-1 @min-[560px]:col-start-3 @min-[560px]:row-start-1 @min-[560px]:flex-col @min-[560px]:items-end">
          <div className="flex flex-wrap gap-1.5 @min-[560px]:justify-end">
            <Badge className="font-mono text-[11px] tabular-nums">
              {t('fit.career')} {Math.round(fit.career * 100)}
            </Badge>
            <Badge className="font-mono text-[11px] tabular-nums">
              {t('fit.language')} {Math.round(fit.language * 100)}
            </Badge>
            {typeof fit.cost === 'number' && (
              <Badge className="font-mono text-[11px] tabular-nums">
                {t('fit.cost')} {Math.round(fit.cost * 100)}
              </Badge>
            )}
          </div>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              if (!saved) onSave(row);
            }}
            onKeyDown={(event) => event.stopPropagation()}
            aria-pressed={saved}
            aria-label={saved ? t('row.saved') : t('row.save')}
            title={saved ? t('row.saved') : t('row.save')}
            className="grid size-8 shrink-0 place-items-center rounded-full text-chart-grey outline-none transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
          >
            {saved ? (
              <BookmarkCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Bookmark className="size-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </motion.li>
  );
}
