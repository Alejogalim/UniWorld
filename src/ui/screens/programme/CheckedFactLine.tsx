import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { CheckedFact, FactSource } from '@/core/contracts';
import { cn } from '@/lib/utils';
import { isWebUrl } from '@/lib/url';

interface CheckedFactLineProps<T> {
  label: string;
  fact: CheckedFact<T>;
  format?: (value: T) => ReactNode;
  /** Source number shown in the marker; DESIGN numbers the sources down the page. */
  index?: number;
  /** Marker numbers for `candidates[1..]` on a conflicting fact. */
  candidateIndexes?: number[];
}

/** A source quote, link and checked date: the evidence behind one fact. */
export function EvidenceBlock({ source, index }: { source: FactSource; index?: number }) {
  const { t } = useTranslation('finder');
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const popoverId = useId();
  const open = hovered || focused || pinned;

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setHovered(false);
      setFocused(false);
      setPinned(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    const onPointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <span ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={t('programme.evidence.open', { index: index ?? 1 })}
        onClick={() => setPinned((value) => !value)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="font-mono text-[0.625rem] leading-none font-medium align-super text-chart-grey underline decoration-hairline underline-offset-2 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
      >
        {index ?? t('programme.evidence.marker')}
      </button>
      {open && (
        <span
          id={popoverId}
          role="group"
          className="rim surface absolute top-full left-0 z-20 mt-2 flex w-80 max-w-[calc(100vw-3rem)] flex-col gap-2 rounded-popover p-4 text-left font-normal shadow-float"
        >
          {source.quote && (
            <blockquote className="m-0 border-l-2 border-hairline pl-3 text-[13px] leading-[1.5] text-foreground">
              {source.quote}
            </blockquote>
          )}
          <a
            href={source.url}
            onClick={(event) => {
              event.preventDefault();
              if (!isWebUrl(source.url)) return;
              openUrl(source.url).catch((error: unknown) => console.error('Could not open source', error));
            }}
            className="break-all text-xs text-chart-grey underline decoration-hairline underline-offset-2 hover:text-foreground"
          >
            {source.url}
          </a>
          <span className="font-mono text-[11px] tabular-nums text-chart-grey">
            {t('programme.evidence.checked', { date: source.checkedAt.slice(0, 10) })}
          </span>
        </span>
      )}
    </span>
  );
}

function ExternalLink({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a
      href={url}
      onClick={(event) => {
        event.preventDefault();
        if (!isWebUrl(url)) return;
        openUrl(url).catch((error: unknown) => console.error('Could not open link', error));
      }}
      className="underline decoration-dashed decoration-1 underline-offset-4 hover:text-foreground"
    >
      {children}
    </a>
  );
}

function stock(fact: CheckedFact<unknown>): { text: string; tone: string } {
  // A listing row is a credited source, never an official page: it reads
  // "Listing data" instead of "Verified".
  if (fact.status === 'verified') {
    return fact.source?.kind === 'portal'
      ? { text: 'sourced', tone: 'text-chart-grey' }
      : { text: 'verified', tone: 'text-evidence' };
  }
  if (fact.status === 'conflicting') return { text: 'conflicting', tone: 'text-signal' };
  return { text: 'not_published', tone: 'text-chart-grey' };
}

/**
 * DESIGN.md "Fact line" for the checked-fact model: a value only when the
 * quote passed, an official link when nothing was published, and every value
 * carries its status, evidence and checked date. A `conflicting` line shows
 * the official value and the other value with both quotes.
 */
export function CheckedFactLine<T>({
  label,
  fact,
  format,
  index,
  candidateIndexes = [],
}: CheckedFactLineProps<T>) {
  const { t } = useTranslation('finder');
  const status = stock(fact);
  const hasValue = (fact.status === 'verified' || fact.status === 'conflicting') && fact.value !== null;

  return (
    <div className="grid min-h-11 grid-cols-1 items-baseline gap-x-6 gap-y-1 border-b border-hairline py-3 @min-[36rem]:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]">
      <span className="flex items-baseline gap-2 text-sm leading-[1.55] text-chart-grey">
        <span>{label}</span>
        <span className={cn('font-mono text-[10px] tracking-[0.01em] uppercase', status.tone)}>
          {t(`programme.status.${status.text}`)}
        </span>
      </span>
      {hasValue ? (
        <span className="min-w-0 text-base leading-[1.55] font-medium break-words text-foreground">
          {format ? format(fact.value as T) : String(fact.value)}
          {'\u00A0'}
          {fact.source && <EvidenceBlock source={fact.source} index={index} />}
          {fact.status === 'conflicting' &&
            fact.candidates?.slice(1).map((candidate, position) => (
              <span key={candidate.source.url + position} className="mt-2 block text-sm font-normal text-chart-grey">
                {t('programme.conflict.other')}:{' '}
                {format ? format(candidate.value as T) : String(candidate.value)}
                {' — '}
                <EvidenceBlock source={candidate.source} index={candidateIndexes[position]} />
              </span>
            ))}
        </span>
      ) : (
        <span className="text-sm leading-[1.55] text-chart-grey">
          {fact.officialUrl ? (
            <ExternalLink url={fact.officialUrl}>{t('programme.status.notPublishedLink')}</ExternalLink>
          ) : (
            t('programme.status.notPublished')
          )}
        </span>
      )}
    </div>
  );
}
