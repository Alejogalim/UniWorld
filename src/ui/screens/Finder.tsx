import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Briefcase, ChevronUp, Globe2, Search as SearchIcon, X } from 'lucide-react';
import { getSetting, setSetting } from '@/store/settings';
import { useTheme } from '@/app/theme';
import { cn } from '@/lib/utils';
import type { ProgrammeRow } from '@/core/contracts';
import { useTracked, programmeKeyOf } from '@/store/tracked';
import { Button } from '@/ui/components/ui/button';
import { EmptyState } from '@/ui/components/EmptyState';
import { ErrorNote } from '@/ui/components/ErrorNote';
import { ProgressLine } from '@/ui/components/ProgressLine';
import { Spinner } from '@/ui/components/Spinner';
import { countryName } from '@/ui/data/countries';
import { loadCountries, viewForCountry, type CountryFeature } from '@/ui/globe/geo';
import type { GeoView } from '@/ui/globe/geo';
import type { MapMarker } from '@/ui/globe/mapView';
import { MapModeToggle } from '@/ui/map2d/MapModeToggle';
import { initMapMode, useMapMode } from '@/ui/map2d/mode';
import { CareerPicker } from './finder/CareerPicker';
import { Filters } from './finder/Filters';
import { ResultRow } from './finder/ResultRow';
import { ScopePicker } from './finder/ScopePicker';
import { SelectedCountries } from './finder/CountryPicker';
import { useFinder } from './finder/useFinder';
import { useGlobePerfHint } from './finder/useGlobePerfHint';

// three.js (through globe.gl) is only fetched when the Finder opens, and the 2D map is its own
// chunk, so a student who uses one map never downloads the other.
const GlobeView = lazy(() => import('@/ui/globe/Globe'));
const Map2DView = lazy(() => import('@/ui/map2d/Map2D'));

type FinderTab = 'careers' | 'countries' | 'search';

/** How long the dock waits after the pointer leaves before folding back into its pill. */
const AUTO_COLLAPSE_MS = 900;
const EASE = [0.2, 0, 0, 1] as const;

/** The dock keeps a compact bottom-right footprint (plan 33); the panel scales inside it. */
const DOCK_FRAME =
  '@container relative h-[clamp(300px,44vh,480px)] w-[clamp(min(100%,320px),32vw,600px)] max-w-full max-sm:h-[50vh] max-sm:w-full';

/** Expanded dock surface. It scales from the bottom-right corner so it grows out of the pill. */
const DOCK_PANEL =
  'finder-glass pointer-events-auto absolute inset-0 flex origin-bottom-right flex-col overflow-hidden rounded-lg';

/** A focusable form control inside the dock keeps it open while the student is typing. */
function isTypingInside(panel: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!panel || !(active instanceof HTMLElement) || !panel.contains(active)) return false;
  return Boolean(active.closest('input, textarea, select, [contenteditable="true"]'));
}

/** Design §7.3: careers, countries and search in one bottom dock over the full-bleed globe. */
export function FinderScreen() {
  const { t, i18n } = useTranslation(['finder', 'common']);
  const reduceMotion = useReducedMotion() ?? false;
  const theme = useTheme((s) => s.resolved);
  const uiLang = i18n.resolvedLanguage ?? 'en';
  const mapMode = useMapMode((s) => s.mode);
  const setMapMode = useMapMode((s) => s.setMode);
  const [hintSeen, setHintSeen] = useState<boolean | null>(null);
  const [hintOpen, setHintOpen] = useState(false);
  const phase = useFinder((s) => s.phase);
  const editing = useFinder((s) => s.editing);
  const stage = useFinder((s) => s.stage);
  const rows = useFinder((s) => s.rows);
  const ranked = useFinder((s) => s.ranked);
  const sources = useFinder((s) => s.sources);
  const widened = useFinder((s) => s.widened);
  const error = useFinder((s) => s.error);
  const careers = useFinder((s) => s.careers);
  const filters = useFinder((s) => s.filters);
  const setFilter = useFinder((s) => s.setFilter);
  const scope = useFinder((s) => s.scope);
  const toggleCountry = useFinder((s) => s.toggleCountry);
  const search = useFinder((s) => s.search);
  const stop = useFinder((s) => s.stop);
  const usage = useFinder((s) => s.usage);
  const reset = useFinder((s) => s.reset);
  const setEditing = useFinder((s) => s.setEditing);

  const tracked = useTracked((s) => s.items);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [features, setFeatures] = useState<CountryFeature[] | null>(null);
  const [flyTo, setFlyTo] = useState<GeoView | null>(null);
  // Raw list hover and the debounced value the globe follows.
  const [hoverIso, setHoverIso] = useState<string | null>(null);
  const [focusIso, setFocusIso] = useState<string | null>(null);
  const [tab, setTab] = useState<FinderTab>(() => (phase === 'idle' ? 'careers' : 'search'));
  const [open, setOpen] = useState(false);
  // The WebGL scene is built one frame after the Finder's own first paint (see the effect below).
  const [mapMounted, setMapMounted] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  // The working column: the globe (full window) keeps its sphere centred here.
  const sceneRef = useRef<HTMLDivElement>(null);
  const pointerInsideRef = useRef(false);
  const keyboardOpenRef = useRef(false);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const collapseTimer = useRef<number | null>(null);

  const cancelCollapse = useCallback(() => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
  }, []);

  const scheduleCollapse = useCallback(() => {
    cancelCollapse();
    collapseTimer.current = window.setTimeout(() => {
      collapseTimer.current = null;
      if (phaseRef.current === 'searching') return;
      if (pointerInsideRef.current) return;
      if (isTypingInside(panelRef.current)) return;
      setOpen(false);
    }, AUTO_COLLAPSE_MS);
  }, [cancelCollapse]);

  useEffect(() => () => cancelCollapse(), [cancelCollapse]);

  // Keyboard opening moves focus into the dock, since the pill disappears.
  useEffect(() => {
    if (!open || !keyboardOpenRef.current) return;
    const timer = window.setTimeout(() => {
      keyboardOpenRef.current = false;
      panelRef.current?.focus();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open]);

  // If a search finishes after the pointer has left, fold the dock back once it is done.
  const previousPhase = useRef(phase);
  useEffect(() => {
    if (previousPhase.current === 'searching' && phase !== 'searching') {
      if (!pointerInsideRef.current && !isTypingInside(panelRef.current)) scheduleCollapse();
    }
    previousPhase.current = phase;
  }, [phase, scheduleCollapse]);

  // Remember the chosen map mode; first run stays in 3D.
  useEffect(() => {
    void initMapMode();
  }, []);

  // The globe's construction (renderer, 267 country caps, first draw) is ~330–390 ms of main-thread
  // and GPU work. Mount it one frame after the Finder has painted, so the dock, the rail and the text
  // are on screen first and the map's construction no longer blocks that first frame. The placeholder
  // fills the same `fixed inset-0` box, so the swap cannot shift any layout.
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setMapMounted(true));
    });
    return () => {
      cancelAnimationFrame(first);
      if (second) cancelAnimationFrame(second);
    };
  }, []);

  // The shortlist keys drive the bookmark state in the rows.
  useEffect(() => {
    if (useTracked.getState().loaded) return;
    void useTracked.getState().load().catch(() => undefined);
  }, []);

  // Country outlines give every result country a real position on the map.
  useEffect(() => {
    let cancelled = false;
    loadCountries()
      .then((loaded) => {
        if (!cancelled) setFeatures(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // The performance suggestion is one-time: once dismissed or accepted it never returns.
  useEffect(() => {
    let cancelled = false;
    getSetting('perf_hint_seen')
      .then((value) => {
        if (!cancelled) setHintSeen(value === '1');
      })
      .catch(() => {
        if (!cancelled) setHintSeen(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useGlobePerfHint({
    target: sceneRef,
    enabled: mapMode === '3d' && hintSeen === false,
    onSuggest: () => setHintOpen(true),
  });

  const dismissHint = () => {
    setHintOpen(false);
    setHintSeen(true);
    void setSetting('perf_hint_seen', '1').catch(() => undefined);
  };

  const switchTo2D = () => {
    dismissHint();
    void setMapMode('2d');
  };

  // A very short pause avoids flying on every pointer crossing between rows.
  useEffect(() => {
    if (hoverIso === null) {
      setFocusIso(null);
      return;
    }
    const timer = setTimeout(() => setFocusIso(hoverIso), 50);
    return () => clearTimeout(timer);
  }, [hoverIso]);

  const showingResults = phase !== 'idle' && !editing;

  // The list is gone once results take the search tab, so drop any focus it set.
  useEffect(() => {
    if (showingResults) setHoverIso(null);
  }, [showingResults]);

  const runSearch = () => {
    setHoverIso(null);
    setSaveError(null);
    setTab('search');
    setOpen(true);
    void search();
  };

  const selected = useMemo(
    () => new Set(scope.kind === 'countries' ? scope.codes : []),
    [scope],
  );
  const highlightContinent = scope.kind === 'continent' ? scope.continent : null;

  // One marker per result country, at its map centre; a single result names its city.
  const markers = useMemo<MapMarker[]>(() => {
    if (!features) return [];
    const counts = new Map<string, number>();
    for (const entry of rows) {
      const code = entry.row.countryCode?.toUpperCase();
      if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const seen = new Set<string>();
    const list: MapMarker[] = [];
    for (const entry of rows) {
      const code = entry.row.countryCode?.toUpperCase();
      if (!code || seen.has(code)) continue;
      const view = viewForCountry(code, features);
      if (!view) continue;
      seen.add(code);
      const label =
        (counts.get(code) ?? 0) === 1
          ? [entry.row.city, entry.row.university.name].filter(Boolean).join(' · ')
          : countryName(code, uiLang);
      list.push({ lat: view.lat, lng: view.lng, label });
    }
    return list;
  }, [rows, features, uiLang]);

  const savedKeys = useMemo(
    () => new Set(tracked.map((item) => item.key).filter((key): key is string => Boolean(key))),
    [tracked],
  );
  const saveRow = (row: ProgrammeRow) => {
    setSaveError(null);
    void useTracked
      .getState()
      .add({ row })
      .catch((err: unknown) => setSaveError(err instanceof Error ? err.message : String(err)));
  };

  const canSearch = careers.length > 0 && phase !== 'searching';
  const truncated = sources.find((source) => source.truncated) ?? null;
  // Credit only the sources that actually put a row (or a link) on this page.
  const usedSources = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of rows) {
      ids.add(entry.row.source);
      for (const link of entry.links) ids.add(link.source);
    }
    return sources.filter((source) => ids.has(source.source));
  }, [rows, sources]);

  const mapProps = {
    selected,
    highlightContinent,
    onToggleCountry: toggleCountry,
    flyTo,
    focusCountry: focusIso,
    listHover: hoverIso !== null,
    markers,
    fill: true,
    centerOn: sceneRef,
    theme,
  };
  const mapPlaceholder = (
    <div className="grid size-full place-items-center">
      <Spinner label={t('common:loading')} />
    </div>
  );
  const map = mapMounted ? (
    <Suspense fallback={mapPlaceholder}>
      {mapMode === '2d' ? <Map2DView {...mapProps} /> : <GlobeView {...mapProps} />}
    </Suspense>
  ) : (
    mapPlaceholder
  );

  const tabs: { id: FinderTab; icon: typeof Briefcase; label: string }[] = [
    { id: 'careers', icon: Briefcase, label: t('tabs.careers') },
    { id: 'countries', icon: Globe2, label: t('tabs.countries') },
    { id: 'search', icon: SearchIcon, label: t('tabs.search') },
  ];

  const searchControls = (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-3 @min-[480px]:p-4">
      <div className="grid gap-4 @min-[680px]:grid-cols-[minmax(0,1fr)_minmax(260px,340px)] @min-[680px]:items-start">
        <section className="flex flex-col gap-3">
          <h2 className="text-[1.0625rem] leading-[1.35] font-semibold text-foreground">
            {t('sections.filters')}
          </h2>
          <Filters />
        </section>

        <div className="flex flex-col items-center gap-3 pt-2 text-center">
          <Button onClick={runSearch} disabled={!canSearch}>
            {t('search.button')}
          </Button>
          {careers.length === 0 && <p className="text-sm text-chart-grey">{t('search.noCareer')}</p>}
        </div>
      </div>
    </div>
  );

  const resultsPanel = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 @min-[480px]:p-4">
      <div className="flex shrink-0 flex-col gap-2 border-b border-hairline pb-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="shrink-0 text-[1.0625rem] leading-[1.35] font-semibold text-foreground">
            {t('sections.results')}
          </h2>
          {/* Never beside the badges: this row carries the title and the actions. The actions give up
              padding first (under 420px) so every label stays whole; they only take a second line when
              the dock is narrower than the three labels (~306px dock at a 640px window). */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1 @min-[420px]:gap-2">
            <Button
              variant="quiet"
              size="sm"
              className="shrink @max-[419px]:px-2"
              disabled={phase === 'searching'}
              onClick={() => {
                setEditing(true);
                setTab('search');
              }}
            >
              {t('search.edit')}
            </Button>
            {phase === 'searching' ? (
              <Button
                variant="quiet"
                size="sm"
                className="shrink @max-[419px]:px-2"
                onClick={() => stop()}
              >
                {t('search.stop')}
              </Button>
            ) : (
              <Button
                variant="quiet"
                size="sm"
                className="shrink @max-[419px]:px-2"
                disabled={phase !== 'done'}
                onClick={() => void search({ refresh: true })}
              >
                {t('search.again')}
              </Button>
            )}
            <Button
              variant="quiet"
              size="sm"
              className="shrink @max-[419px]:px-2"
              disabled={phase === 'searching'}
              onClick={() => {
                reset();
                setTab('careers');
              }}
            >
              {t('search.newSearch')}
            </Button>
          </div>
        </div>
        {scope.kind === 'countries' && <SelectedCountries compact />}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pt-3 pr-1">
        {phase === 'searching' && (
          <ProgressLine
            message={stage === 'ranking' ? t('progress.ranking') : t('progress.sources')}
          />
        )}

        {saveError && <ErrorNote message={saveError} />}
        {widened && <p className="pb-2 text-sm text-chart-grey">{t('results.widened')}</p>}

        {usage && (
          <div className="flex flex-col gap-1 pb-2 font-mono text-xs text-chart-grey tabular-nums">
            <span>
              {t('results.usage', {
                rows: usage.rows,
                sources: usage.sources,
                calls: usage.aiCalls,
                ms: usage.ms,
              })}
            </span>
          </div>
        )}

        {phase === 'error' && error && (
          <ErrorNote
            message={error}
            action={
              <Button variant="secondary" onClick={runSearch}>
                {t('search.tryAgain')}
              </Button>
            }
          />
        )}

        {truncated && (
          <p className="pb-2 text-sm text-chart-grey">
            {t('results.truncated', { source: truncated.credit, total: truncated.total })}
          </p>
        )}

        {rows.length > 0 && (
          <>
            <motion.ol
              layout={reduceMotion ? false : 'position'}
              className="flex flex-col border-t border-hairline"
              aria-busy={!ranked && phase === 'searching'}
            >
              {rows.map((entry, index) => {
                const key = programmeKeyOf(entry.row);
                return (
                  <ResultRow
                    key={key}
                    entry={entry}
                    rank={index + 1}
                    index={index}
                    saved={savedKeys.has(key)}
                    onSave={saveRow}
                  />
                );
              })}
            </motion.ol>
            <ul className="flex flex-col gap-1 pt-3">
              {usedSources.map((source) => (
                <li key={source.source} className="text-xs text-chart-grey">
                  {source.credit}
                </li>
              ))}
            </ul>
          </>
        )}

        {phase === 'done' && rows.length === 0 && (
          <EmptyState
            title={t('empty.title')}
            description={filters.tuitionFreeOnly ? t('empty.freeOnly') : t('empty.description')}
            action={
              filters.tuitionFreeOnly ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    // The rows exist; the student's own filter hid every one of them.
                    setFilter('tuitionFreeOnly', false);
                    void search();
                  }}
                >
                  {t('empty.showWithFees')}
                </Button>
              ) : undefined
            }
          />
        )}
      </div>
    </div>
  );

  return (
    <div ref={sceneRef} className="relative flex min-h-full w-full flex-col">
      {/* The globe is the tab background: the whole window, running under the rail (plan 34), centred on this column. */}
      <div className="fixed inset-0 overflow-hidden">{map}</div>

      <div className="pointer-events-none relative z-10 flex w-full flex-1 flex-col px-4 py-6 sm:px-6">
        <div className="flex justify-end" data-map-mode="">
          <MapModeToggle
            mode={mapMode}
            onChange={(next) => {
              if (next !== mapMode) void setMapMode(next);
            }}
          />
        </div>

        <div className="mt-auto flex w-full flex-col items-end gap-3">
          {/* The suggestion is about the 3D globe; in 2D it has nothing to offer and no action. */}
          {hintOpen && mapMode === '3d' && (
            <div
              data-perf-hint
              role="status"
              className="finder-glass pointer-events-auto flex w-[min(100%,380px)] flex-col gap-2 rounded-popover p-3 text-left"
            >
              <div className="flex items-start gap-2">
                <p className="flex-1 text-sm leading-snug text-foreground">{t('perf.message')}</p>
                <button
                  type="button"
                  onClick={dismissHint}
                  aria-label={t('perf.dismiss')}
                  className="-mr-1 -mt-1 grid size-8 shrink-0 place-items-center rounded-full text-chart-grey outline-none transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
                >
                  <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
              <div className="flex justify-end">
                <Button variant="secondary" size="sm" onClick={switchTo2D}>
                  {t('perf.switch')}
                </Button>
              </div>
            </div>
          )}
          <div className={DOCK_FRAME}>
            <AnimatePresence initial={false}>
              {open ? (
                <motion.section
                  key="finder-dock"
                  id="finder-dock"
                  ref={panelRef}
                  initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.14 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.14 }}
                  transition={{ duration: reduceMotion ? 0 : 0.26, ease: EASE }}
                  aria-label={t('tabs.label')}
                  data-finder-dock=""
                  className={DOCK_PANEL}
                  onMouseEnter={() => {
                    pointerInsideRef.current = true;
                    cancelCollapse();
                  }}
                  onPointerMove={() => {
                    pointerInsideRef.current = true;
                    cancelCollapse();
                  }}
                  onMouseLeave={() => {
                    pointerInsideRef.current = false;
                    scheduleCollapse();
                  }}
                  onFocusCapture={cancelCollapse}
                  onBlurCapture={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      scheduleCollapse();
                    }
                  }}
                  tabIndex={-1}
                >
                <div
                  role="tabpanel"
                  id={`finder-panel-${tab}`}
                  aria-labelledby={`finder-tab-${tab}`}
                  className="flex min-h-0 flex-1 flex-col overflow-hidden"
                >
                  {tab === 'careers' && (
                    <div className="min-h-0 flex-1 overflow-y-auto p-3 @min-[480px]:p-4">
                      <section className="flex flex-col gap-3">
                        <h2 className="text-[1.0625rem] leading-[1.35] font-semibold text-foreground">
                          {t('sections.careers')}
                        </h2>
                        <CareerPicker />
                      </section>
                    </div>
                  )}

                  {tab === 'countries' && (
                    <div className="min-h-0 flex-1 overflow-hidden p-3 @min-[480px]:p-4">
                      <ScopePicker
                        onFlyTo={(view) => setFlyTo({ ...view })}
                        onHoverCountry={setHoverIso}
                      />
                    </div>
                  )}

                  {tab === 'search' &&
                    (showingResults ? (
                      resultsPanel
                    ) : (
                      <div className="min-h-0 flex-1 overflow-hidden">{searchControls}</div>
                    ))}
                </div>

                <div
                  role="tablist"
                  aria-label={t('tabs.label')}
                  className="grid shrink-0 grid-cols-3 gap-1 border-t border-hairline p-2"
                >
                  {tabs.map(({ id, icon: Icon, label }) => {
                    const active = tab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        id={`finder-tab-${id}`}
                        aria-controls={`finder-panel-${id}`}
                        aria-selected={active}
                        onClick={() => setTab(id)}
                        className={cn(
                          'relative flex min-h-10 items-center justify-center gap-2 rounded-control px-2 text-sm font-medium outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal',
                          active
                            ? 'bg-shoal text-foreground'
                            : 'text-chart-grey hover:bg-shoal hover:text-foreground',
                        )}
                      >
                        {active && (
                          <span
                            aria-hidden="true"
                            className="absolute inset-x-3 top-0 h-0.5 rounded-full bg-signal"
                          />
                        )}
                        <Icon className="size-4 @max-[419px]:hidden" strokeWidth={1.75} aria-hidden="true" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </motion.section>
            ) : (
              <motion.button
                key="finder-pill"
                type="button"
                initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.85 }}
                transition={{ duration: reduceMotion ? 0 : 0.16, ease: EASE }}
                onMouseEnter={() => {
                  setOpen(true);
                  scheduleCollapse();
                }}
                onFocus={() => {
                  keyboardOpenRef.current = true;
                  setOpen(true);
                }}
                onClick={() => setOpen(true)}
                aria-label={t('common:nav.finder')}
                aria-controls="finder-dock"
                data-finder-dock=""
                className="pointer-events-auto absolute right-0 bottom-0 inline-flex origin-bottom-right items-center gap-2 rounded-full border border-hairline bg-panel/95 px-4 py-3 text-sm font-medium text-foreground shadow-float outline-none transition-colors hover:bg-panel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
              >
                <Globe2 className="size-4 text-signal" strokeWidth={1.75} aria-hidden="true" />
                {t('common:nav.finder')}
                <ChevronUp className="size-3.5 text-chart-grey" strokeWidth={2} aria-hidden="true" />
              </motion.button>
            )}
          </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
}
