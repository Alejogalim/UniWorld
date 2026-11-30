/**
 * Builds data/rules/de.json: the anabin (KMK/ZAB) recognition snapshot for
 * school-leaving certificates, compacted, plus the hand-curated German policy
 * block (fees, routes, visa, deadlines, IB parameters and their sources).
 *
 * Usage:
 *   bun run build:rules:de                    # fetch the live anabin API
 *   bun run build:rules:de --input raw.json   # build from a saved API response
 *
 * The API is undocumented and paginated at 2000 rows; the current dump is one
 * array of ~1,100 certificates (~9.5 MB).
 */
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  DeCaseTuple,
  DeCertificateTuple,
  DeCurated,
  DeInvolvedTuple,
  DeRuleTuple,
  DeRulesFile,
  DeSources,
} from '../src/core/rules/types';

const API_URL = 'https://anabin.kmk.org/api/public/certificates/?limit=2000';
const OUT_PATH = path.resolve(import.meta.dir, '..', 'data', 'rules', 'de.json');
const EFFECTIVE_YEAR = 2026;

// ---------- anabin response (only the fields the rules engine needs) ----------

interface AnabinCountry {
  nameShort?: string | null;
}

interface AnabinRuleType {
  abbreviation?: string | null;
  nameShort?: string | null;
}

interface AnabinRule {
  ruletype?: AnabinRuleType | null;
  studies?: boolean | null;
  studiesLength?: string | null;
  ruletext?: string | null;
  binding?: boolean | null;
}

interface AnabinCertificateRef {
  nameShort?: string | null;
}

interface AnabinInvolved {
  relation?: string | null;
  comment?: string | null;
  certificate?: AnabinCertificateRef | null;
}

interface AnabinCaseGroup {
  nameShort?: string | null;
  comment?: string | null;
  rules?: AnabinRule[] | null;
  involvedCertificates?: AnabinInvolved[] | null;
}

interface AnabinCertificate {
  id: string;
  country?: AnabinCountry | null;
  nameShort?: string | null;
  comment?: string | null;
  certificateGroup?: { nameShort?: string | null } | null;
  casegroups?: AnabinCaseGroup[] | null;
}

// ---------- curated policy block ----------

const SOURCES: DeSources = {
  recognition: {
    url: 'https://anabin.kmk.org/',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'KMK/ZAB anabin database; school-leaving certificates and case groups',
  },
  fees: {
    url: 'https://www.daad.de/en/studying-in-germany/living-in-germany/finances/',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'DAAD: tuition-free public HEIs, semester contribution €70–430, BW €1,500/semester',
  },
  bwFees: {
    url: 'https://mwk.baden-wuerttemberg.de/de/hochschulen-studium/studieren-in-bw/studienfinanzierung/gebuehren-fuer-internationale-studierende-und-zweitstudium/tuition-fees-for-international-students',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'Baden-Württemberg Ministry of Science: €1,500/semester for non-EU/EEA students since WS 2017/18, exemptions under LHGebG',
  },
  bavariaFees: {
    url: 'https://www.daad.de/en/studying-in-germany/living-in-germany/finances/',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'Bavaria: some universities (e.g. TUM) may charge non-EU students; the HEI decides',
  },
  ib: {
    url: 'https://www.kmk.org/fileadmin/Dateien/pdf/ZAB/Hochschulzugang_Beschluesse_der_KMK/283_IB_Diploma_2022_03_24_Unofficial_Translation.pdf',
    effectiveYear: 2022,
    note: 'KMK agreement on the IB Diploma, 10/03/1986 as amended 24/03/2022 (unofficial English translation)',
  },
  visa: {
    url: 'https://www.make-it-in-germany.com/en/visa-residence/types/studying',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'Make it in Germany: visa for studying, residence permit under §16b AufenthG',
  },
  funds: {
    url: 'https://www.daad.de/en/studying-in-germany/living-in-germany/finances/',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'DAAD: proof of financial resources, €992/month (blocked account)',
  },
  language: {
    url: 'https://www.daad.de/en/study-and-research-in-germany/plan-your-studies/the-german-language',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'DAAD: most programmes teach in German; international programmes set their own proof',
  },
  deadlines: {
    url: 'https://www.daad.de/de/in-deutschland-studieren/voraussetzungen/bewerbung/',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'DAAD: winter applications from early May to 15 July; summer from early December to 15 January',
  },
  uniAssist: {
    url: 'https://www.uni-assist.de/en/how-to-apply/plan-your-application/',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'uni-assist: central service for most international applicants',
  },
  hochschulstart: {
    url: 'https://www.hochschulstart.de/bewerben-beobachten/termine',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'Hochschulstart: national procedure for medicine, dentistry, veterinary medicine and pharmacy',
  },
  directApplication: {
    url: 'https://www.daad.de/en/studying-in-germany/requirements/application-process',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'DAAD: how and where to apply, including direct application to the HEI',
  },
  germanAbitur: {
    url: 'https://www.kmk.org/zab/zentralstelle-fuer-auslaendisches-bildungswesen/allgemeines-zur-anerkennung/veroeffentlichungen-und-beschluesse/hochschulzugang.html',
    effectiveYear: EFFECTIVE_YEAR,
    note: 'KMK/ZAB: German university entrance qualifications',
  },
};

const CURATED: DeCurated = {
  fees: {
    publicTuition: 0,
    bwNonEuTuition: 1500,
    semesterContribution: [70, 430],
  },
  visa: {
    fundsProofYear: 11904,
    fundsProofMonth: 992,
  },
  deadlines: {
    winterStart: '05-01',
    winterEnd: '07-15',
    summerStart: '12-01',
    summerEnd: '01-15',
  },
  ib: {
    subjects: 6,
    languages: 2,
    minGrade: 4,
    compensationGrade: 5,
    compensationTotal: 24,
    hlSubjects: 3,
  },
};

// ---------- helpers ----------

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&quot;': '"',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&#39;': "'",
  '&apos;': "'",
  '&ndash;': '–',
  '&mdash;': '—',
  '&euro;': '€',
};

/** anabin stores rich text as CKEditor HTML; keep readable plain text only. */
export function stripHtml(html: string | null | undefined): string | null {
  if (!html) return null;
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z#0-9]+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return text || null;
}

/** anabin's German country names that Intl.DisplayNames does not produce. */
const COUNTRY_OVERRIDES: Record<string, string> = {
  USA: 'US',
  Großbritannien: 'GB',
  'Hongkong - VR China': 'HK',
  'Macau - VR China': 'MO',
  'Russische Föderation': 'RU',
  Moldau: 'MD',
  'Korea (Republik)': 'KR',
  'Korea (Demokratische Volksrepublik)': 'KP',
  'Kap Verde': 'CV',
  Kongo: 'CG',
  'Kongo, Demokratische Republik': 'CD',
  'Zypern (Republik)': 'CY',
  'Palästina (Autonomiegebiete)': 'PS',
  "Côte d'Ivoire": 'CI',
  'Papua Neuguinea': 'PG',
  'Antigua and Barbuda': 'AG',
  'British Virgin Islands': 'VG',
  'Cayman Islands': 'KY',
  'St. Kitts and Nevis': 'KN',
  'Trinidad and Tobago': 'TT',
  'Turks and Caicos Islands': 'TC',
};

function countryCodeMap(): Map<string, string> {
  const map = new Map<string, string>();
  const display = new Intl.DisplayNames(['de'], { type: 'region' });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      try {
        const name = display.of(code);
        if (name && name !== code && !map.has(name)) map.set(name, code);
      } catch {
        // not a region code
      }
    }
  }
  for (const [name, code] of Object.entries(COUNTRY_OVERRIDES)) map.set(name, code);
  return map;
}

/** Rule class index shared with src/core/rules/de.ts. */
const CLASS_INDEX: Record<string, number> = { DZG: 0, FZG: 1, FSP: 2, KZG: 3, EZLF: 4, FFSP: 5 };

/** School-leaving certificates only: drop degrees and supporting documents. */
const SKIP_GROUPS = /^(Studienabschlüsse|Zusatzdokument)/i;

export class StringPool {
  readonly values: string[] = [];
  private readonly index = new Map<string, number>();

  add(value: string | null | undefined): number {
    if (!value) return -1;
    const existing = this.index.get(value);
    if (existing !== undefined) return existing;
    const id = this.values.length;
    this.values.push(value);
    this.index.set(value, id);
    return id;
  }
}

function toRule(rule: AnabinRule, pool: StringPool): DeRuleTuple {
  const abbreviation = rule.ruletype?.abbreviation ?? '';
  return [
    CLASS_INDEX[abbreviation] ?? 3,
    rule.studies ? Number(rule.studiesLength) || 1 : 0,
    pool.add(stripHtml(rule.ruletext)),
  ];
}

function toInvolved(
  involved: AnabinInvolved[] | null | undefined,
  selfName: string,
  pool: StringPool,
): DeInvolvedTuple[] {
  const seen = new Set<string>();
  const out: DeInvolvedTuple[] = [];
  for (const item of involved ?? []) {
    const name = item.certificate?.nameShort;
    if (!name || name === selfName || seen.has(name)) continue;
    seen.add(name);
    out.push([pool.add(name), pool.add(stripHtml(item.comment))]);
  }
  return out;
}

function toCase(group: AnabinCaseGroup, selfName: string, pool: StringPool): DeCaseTuple {
  return [
    pool.add(group.nameShort),
    pool.add(stripHtml(group.comment)),
    (group.rules ?? []).map((rule) => toRule(rule, pool)),
    toInvolved(group.involvedCertificates, selfName, pool),
  ];
}

/** Exported so the compaction rules stay unit-testable without the network. */
export function packCertificates(
  raw: AnabinCertificate[],
  pool: StringPool,
  countries: Map<string, string>,
): DeCertificateTuple[] {
  return raw
    .filter((cert) => cert.country?.nameShort && cert.nameShort && cert.casegroups?.length)
    .filter((cert) => !SKIP_GROUPS.test(cert.certificateGroup?.nameShort ?? ''))
    .sort((a, b) =>
      `${a.country?.nameShort}\u0000${a.nameShort}`.localeCompare(
        `${b.country?.nameShort}\u0000${b.nameShort}`,
      ),
    )
    .map((cert) => {
      const name = cert.nameShort as string;
      const countryName = cert.country?.nameShort as string;
      return [
        pool.add(name),
        pool.add(countryName),
        countries.get(countryName) ?? null,
        pool.add(stripHtml(cert.comment)),
        (cert.casegroups ?? []).map((group) => toCase(group, name, pool)),
      ];
    });
}

async function loadSnapshot(input: string | null): Promise<AnabinCertificate[]> {
  let text: string;
  if (input) {
    text = await readFile(input, 'utf8');
    console.log(`using saved anabin response: ${input}`);
  } else {
    console.log(`fetching ${API_URL}`);
    const response = await fetch(API_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) throw new Error(`anabin API returned HTTP ${response.status}`);
    text = await response.text();
    console.log(`downloaded ${(text.length / 1_048_576).toFixed(1)} MB`);
  }
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('anabin response is not an array');
  return parsed as AnabinCertificate[];
}

async function main() {
  const args = process.argv.slice(2);
  const inputIndex = args.indexOf('--input');
  const input = inputIndex >= 0 ? args[inputIndex + 1] : null;
  const outIndex = args.indexOf('--out');
  const outPath = outIndex >= 0 ? args[outIndex + 1] : OUT_PATH;

  const raw = await loadSnapshot(input);
  const pool = new StringPool();
  const certificates = packCertificates(raw, pool, countryCodeMap());
  if (!certificates.length) throw new Error('no certificates survived filtering');

  const file: DeRulesFile = {
    v: 1,
    country: 'DE',
    effectiveYear: EFFECTIVE_YEAR,
    retrievedAt: new Date().toISOString().slice(0, 10),
    anabin: {
      api: API_URL,
      certificateCount: certificates.length,
      strings: pool.values,
      certificates,
    },
    sources: SOURCES,
    curated: CURATED,
  };

  const json = `${JSON.stringify(file)}\n`;
  await writeFile(outPath, json, 'utf8');
  const info = await stat(outPath);
  console.log(
    `wrote ${outPath}: ${certificates.length} certificates, ${pool.values.length} strings, ` +
      `${(info.size / 1024).toFixed(0)} KB`,
  );
  if (info.size > 400 * 1024) {
    console.warn(`warning: ${(info.size / 1024).toFixed(0)} KB exceeds the 400 KB budget`);
  }
}

if (import.meta.main) {
  await main();
}
