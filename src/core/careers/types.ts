/**
 * Shape of `data/careers/occupations.json` (built by
 * scripts/build-career-facts.ts) and the records the lookup works on.
 *
 * Occupations are tuple-encoded: a ~4,000-row table of objects would spend
 * hundreds of kilobytes on repeated keys, and the lookup decodes the tuples
 * once at module load. Every label, task and outlook string comes from one of
 * the four sources recorded in `CareerDataFile.sources`; nothing is generated.
 */

/**
 * One occupation row.
 *
 * `id` is the O*NET-SOC code ("15-1252.00") for O*NET occupations and
 * `esco:<uuid>` for ESCO occupations with no O*NET counterpart. `esco` is the
 * ESCO occupation UUID; the concept URI is
 * `http://data.europa.eu/esco/occupation/<uuid>`. `employment` is the BLS 2025
 * employment in thousands, used only to rank equally good search matches.
 *
 * `tasks` are O*NET core tasks ranked by importance (English). `tasksEs` holds
 * the ESCO Spanish definition, O*NET's only Spanish alternative. For ESCO-only
 * rows `tasks` is the ESCO English definition.
 */
export type OccupationTuple = [
  id: string,
  onet: string | null,
  esco: string | null,
  isco: string | null,
  labelEn: string,
  labelEs: string | null,
  labelVi: string | null,
  alts: string[],
  tasks: string[],
  tasksEs: string[],
  entryEducation: string | null,
  outlook: string | null,
  employment: number,
];

export interface CareerSource {
  url: string;
  release: string;
  license: string;
  attribution: string;
  /** ISO date of the download the table was built from. */
  retrieved: string;
}

export interface CareerDataCounts {
  occupations: number;
  onet: number;
  escoOnly: number;
  withTasks: number;
  withSpanishLabel: number;
  withOutlook: number;
  withEntryEducation: number;
}

export interface CareerDataFile {
  v: number;
  builtAt: string;
  sources: Record<'onet' | 'esco' | 'crosswalk' | 'bls', CareerSource>;
  counts: CareerDataCounts;
  occupations: OccupationTuple[];
}

/**
 * The table minus the occupations, written next to it as data/careers/meta.json
 * by the build so the About screen can show the licences and counts without
 * importing the 2.7 MB table.
 */
export interface CareerDataMeta {
  v: number;
  builtAt: string;
  sources: CareerDataFile['sources'];
  counts: CareerDataFile['counts'];
}

export interface CareerRecord {
  id: string;
  onet: string | null;
  esco: string | null;
  isco: string | null;
  label: { en: string; es?: string; vi?: string };
  alts: string[];
  tasks: string[];
  tasksEs: string[];
  entryEducation: string | null;
  outlook: string | null;
  employment: number;
}

/**
 * A curated Latin-American Spanish query pinned to one occupation, used where
 * ESCO's European Spanish label is missing or names a different occupation
 * ("contador" vs "contable", "policía" vs "policía municipal"). The target is
 * the row's canonical English label, resolved once when the index is built.
 */
export interface CareerSynonym {
  query: string;
  label: string;
}

export interface CareerMatch {
  id: string;
  /** Label in the requested UI language, falling back to English. */
  label: string;
  /** 0–1; 1 is an exact preferred-label match. */
  score: number;
}
