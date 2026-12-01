/**
 * Builds `data/careers/occupations.json`: the bundled career-facts table the
 * counselor maps careers onto (contract `CareerFacts` in src/core/contracts.ts).
 *
 * Sources, all downloaded live on a cold run and cached under data/careers/raw:
 *   - O*NET 31.0 text database (CC BY 4.0): occupation titles, core tasks and
 *     their importance ratings, Job Zone entry education, sample reported
 *     titles (English matching aliases).
 *   - ESCO v1.2.1 (CC BY 4.0): preferred labels in English and Spanish,
 *     alternative labels, ISCO-08 codes, definitions. Vietnamese is not one of
 *     the 28 ESCO languages, so `vi` labels stay null and the lookup falls back
 *     to English.
 *   - ESCO–O*NET crosswalk (v1, Sep-22): official many-to-many mapping.
 *   - BLS Employment Projections 2025–2035 (public domain): US outlook text
 *     and median wage.
 *
 * Usage:
 *   bun run build:careers            # reuse cached downloads, rebuild the table
 *   bun run build:careers --fresh    # ignore the cache and download everything
 *   bun run build:careers --raw dir --out file
 *
 * The raw downloads (~30 MB) and the ESCO API responses (~120 MB of JSON) are
 * cached because a cold ESCO fetch takes several minutes; the cache is
 * gitignored. The committed output is the compact table plus `meta.json` (the
 * same licences, build stamp and counts, so the About screen can credit the
 * sources without importing the table).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sameWord } from '../src/core/careers/lookup';
import type {
  CareerDataFile,
  CareerDataMeta,
  CareerSource,
  OccupationTuple,
} from '../src/core/careers/types';
import { normalizeText } from '../src/core/normalize';

const ONET_VERSION = '31.0';
const ONET_ZIP = `db_${ONET_VERSION.replace('.', '_')}_text.zip`;
const ONET_URL = `https://www.onetcenter.org/dl_files/database/${ONET_ZIP}`;
const ONET_DIR = `db_${ONET_VERSION.replace('.', '_')}_text`;
const ESCO_HIERARCHY_URL = 'https://ec.europa.eu/esco/api/fullHierarchy/occupation?language=en';
const ESCO_RESOURCE_URL = 'https://ec.europa.eu/esco/api/resource/occupation';
const ESCO_DOWNLOAD_PAGE = 'https://esco.ec.europa.eu/en/use-esco/download';
const CROSSWALK_URL =
  'https://esco.ec.europa.eu/system/files/2023-08/ONET_%28Occupations%29_0_updated.csv';
const BLS_URL = 'https://data.bls.gov/projections/occupationProj';
const USER_AGENT = 'UniWorld career-facts builder (single-operator research build)';

const ROOT = path.resolve(import.meta.dir, '..');
const DEFAULT_RAW_DIR = path.join(ROOT, 'data', 'careers', 'raw');
const DEFAULT_OUT = path.join(ROOT, 'data', 'careers', 'occupations.json');
const MAX_TASKS = 8;

const SOURCE_PAGES = {
  onet: 'https://www.onetcenter.org/database.html',
  esco: ESCO_DOWNLOAD_PAGE,
  crosswalk: 'https://esco.ec.europa.eu/en/use-esco/other-crosswalks',
  bls: BLS_URL,
} as const;

// ---------- download + cache ----------

interface Options {
  fresh: boolean;
  rawDir: string;
  out: string;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { fresh: false, rawDir: DEFAULT_RAW_DIR, out: DEFAULT_OUT };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === '--fresh') options.fresh = true;
    else if (flag === '--raw') options.rawDir = path.resolve(argv[++index] ?? '');
    else if (flag === '--out') options.out = path.resolve(argv[++index] ?? '');
    else
      throw new Error(
        `Unknown argument: ${flag}\nUsage: bun run scripts/build-career-facts.ts [--fresh] [--raw <dir>] [--out <file>]`,
      );
  }
  return options;
}

async function download(url: string, file: string, fresh: boolean): Promise<Buffer> {
  if (!fresh && existsSync(file)) return readFile(file);
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: '*/*' },
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length < 128) throw new Error(`${url} returned ${data.length} bytes`);
  await writeFile(file, data);
  return data;
}

// ---------- O*NET ----------

export interface OnetOccupation {
  code: string;
  title: string;
  description: string;
}

export interface OnetTask {
  id: string;
  text: string;
  core: boolean;
  order: number;
}

export interface OnetData {
  occupations: Map<string, OnetOccupation>;
  jobZone: Map<string, number>;
  zoneEducation: Map<number, string>;
  tasks: Map<string, OnetTask[]>;
  importance: Map<string, number>;
  reportedTitles: Map<string, string[]>;
}

/** Tab-separated O*NET files: header row, then rows. */
function splitTsv(text: string): string[][] {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split('\t'));
}

function columnIndex(header: string[], name: string): number {
  const index = header.findIndex((value) => value.trim() === name);
  if (index < 0) throw new Error(`Column "${name}" not found in [${header.join(', ')}]`);
  return index;
}

function readOnetEntry(rawDir: string, file: string): string {
  const zip = path.join(rawDir, ONET_ZIP);
  const result = spawnSync('unzip', ['-p', zip, `${ONET_DIR}/${file}`], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `unzip failed for ${file}: ${result.stderr?.toString().trim() || 'missing unzip binary'}`,
    );
  }
  return result.stdout.toString('utf8');
}

export function parseOnet(files: {
  occupations: string;
  jobZones: string;
  jobZoneRef: string;
  tasks: string;
  ratings: string;
  titles: string;
}): OnetData {
  const occupations = new Map<string, OnetOccupation>();
  const occupationRows = splitTsv(files.occupations);
  const occupationHeader = occupationRows[0];
  const codeAt = columnIndex(occupationHeader, 'O*NET-SOC Code');
  const titleAt = columnIndex(occupationHeader, 'Title');
  const descriptionAt = columnIndex(occupationHeader, 'Description');
  for (const row of occupationRows.slice(1)) {
    const code = row[codeAt]?.trim();
    if (!code) continue;
    occupations.set(code, {
      code,
      title: (row[titleAt] ?? '').trim(),
      description: (row[descriptionAt] ?? '').trim(),
    });
  }

  const jobZone = new Map<string, number>();
  for (const row of splitTsv(files.jobZones).slice(1)) {
    const code = row[0]?.trim();
    const zone = Number.parseInt(row[1] ?? '', 10);
    if (code && Number.isFinite(zone)) jobZone.set(code, zone);
  }

  const zoneEducation = new Map<number, string>();
  const zoneRows = splitTsv(files.jobZoneRef);
  const zoneHeader = zoneRows[0];
  const zoneAt = columnIndex(zoneHeader, 'Job Zone');
  const educationAt = columnIndex(zoneHeader, 'Education');
  for (const row of zoneRows.slice(1)) {
    const zone = Number.parseInt(row[zoneAt] ?? '', 10);
    const education = (row[educationAt] ?? '').trim();
    if (Number.isFinite(zone) && education) zoneEducation.set(zone, education);
  }

  const importance = new Map<string, number>();
  const ratingRows = splitTsv(files.ratings);
  const ratingHeader = ratingRows[0];
  const ratingCodeAt = columnIndex(ratingHeader, 'Task ID');
  const scaleAt = columnIndex(ratingHeader, 'Scale ID');
  const valueAt = columnIndex(ratingHeader, 'Data Value');
  for (const row of ratingRows.slice(1)) {
    if ((row[scaleAt] ?? '').trim() !== 'IM') continue;
    const code = (row[0] ?? '').trim();
    const taskId = (row[ratingCodeAt] ?? '').trim();
    const value = Number.parseFloat((row[valueAt] ?? '').replace(/,/g, ''));
    if (code && taskId && Number.isFinite(value)) importance.set(`${code}\t${taskId}`, value);
  }

  const taskRows = splitTsv(files.tasks);
  const taskHeader = taskRows[0];
  const textAt = columnIndex(taskHeader, 'Task');
  const typeAt = columnIndex(taskHeader, 'Task Type');
  const tasks = new Map<string, OnetTask[]>();
  let order = 0;
  for (const row of taskRows.slice(1)) {
    const code = (row[0] ?? '').trim();
    const taskId = (row[1] ?? '').trim();
    // Task text is free text; keep any stray tabs it contains.
    const typeIndex = row.length - taskHeader.length + typeAt;
    const text = row.slice(textAt, typeIndex).join('\t').trim();
    const core = (row[typeIndex] ?? '').trim().toLowerCase() === 'core';
    if (!code || !taskId || !text) continue;
    const list = tasks.get(code) ?? [];
    list.push({ id: taskId, text, core, order: order++ });
    tasks.set(code, list);
  }

  const reportedTitles = new Map<string, string[]>();
  const titleRows = splitTsv(files.titles);
  const titleHeader = titleRows[0];
  const reportedAt = columnIndex(titleHeader, 'Reported Job Title');
  for (const row of titleRows.slice(1)) {
    const code = (row[0] ?? '').trim();
    const title = (row[reportedAt] ?? '').trim();
    if (!code || !title) continue;
    const list = reportedTitles.get(code) ?? [];
    if (!list.includes(title)) list.push(title);
    reportedTitles.set(code, list);
  }

  return { occupations, jobZone, zoneEducation, tasks, importance, reportedTitles };
}

/** Core tasks first, ranked by O*NET importance; supplemental tasks only fill gaps. */
export function selectTasks(tasks: OnetTask[], importance: Map<string, number>, code: string): string[] {
  const ranked = tasks
    .map((task) => ({ task, score: importance.get(`${code}\t${task.id}`) ?? 0 }))
    .sort(
      (a, b) =>
        Number(b.task.core) - Number(a.task.core) ||
        b.score - a.score ||
        a.task.order - b.task.order,
    );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of ranked) {
    if (seen.has(entry.task.text)) continue;
    seen.add(entry.task.text);
    out.push(entry.task.text);
    if (out.length >= MAX_TASKS) break;
  }
  return out;
}

// ---------- BLS Employment Projections ----------

export interface BlsRow {
  soc: string;
  employment: number | null;
  projected: number | null;
  change: number | null;
  percent: number | null;
  openings: number | null;
  wage: string | null;
  entryEducation: string | null;
}

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

function cellText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function toNumber(text: string | undefined): number | null {
  if (!text) return null;
  const cleaned = text.replace(/,/g, '').replace(/[^\d.+-]/g, '');
  if (!cleaned) return null;
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** Reads the occupational projections table (table 1.2) served by data.bls.gov. */
export function parseBlsTable(html: string): Map<string, BlsRow> {
  const rows = new Map<string, BlsRow>();
  const blocks = html.match(/<TR>[\s\S]*?<\/TR>/gi) ?? [];
  for (const block of blocks) {
    const cells = [...block.matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>/gi)].map((match) =>
      cellText(match[1] ?? ''),
    );
    const soc = cells[1]?.trim() ?? '';
    if (!/^\d{2}-\d{4}$/.test(soc) || soc === '00-0000' || cells.length < 9) continue;
    const wageText = cells[7] ?? '';
    rows.set(soc, {
      soc,
      employment: toNumber(cells[2]),
      projected: toNumber(cells[3]),
      change: toNumber(cells[4]),
      percent: toNumber(cells[5]),
      openings: toNumber(cells[6]),
      wage: /^\$?[\d,]+$/.test(wageText) ? (wageText.startsWith('$') ? wageText : `$${wageText}`) : null,
      entryEducation: cells[8] && cells[8] !== '-' ? cells[8] : null,
    });
  }
  return rows;
}

function thousands(value: number): string {
  const rounded = Math.round(value * 1000);
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatOutlook(row: BlsRow | undefined): string | null {
  if (!row || row.percent === null) return null;
  const change = row.percent === 0 ? '0.0%' : `${row.percent > 0 ? '+' : ''}${row.percent.toFixed(1)}%`;
  const parts = [`US outlook (BLS): employment projected to change ${change} from 2025 to 2035`];
  if (row.change !== null) parts.push(`${row.change >= 0 ? '+' : ''}${thousands(row.change)} jobs`);
  if (row.openings !== null) parts.push(`about ${thousands(row.openings)} openings per year`);
  if (row.wage) parts.push(`median annual wage ${row.wage} (May 2025)`);
  return `${parts[0]} (${parts.slice(1).join('; ')}).`;
}

// ---------- ESCO ----------

export interface EscoOccupation {
  uri: string;
  code: string | null;
  en: string | null;
  es: string | null;
  vi: string | null;
  altEn: string[];
  altEs: string[];
  descEn: string | null;
  descEs: string | null;
}

interface EscoHierarchyNode {
  uri?: string;
  title?: string;
  code?: string;
  preferredLabel?: Record<string, string>;
}

interface EscoResourceConcept {
  uri: string;
  code?: string | null;
  preferredLabel?: Record<string, string>;
  alternativeLabel?: Record<string, string[]>;
  description?: Record<string, { literal?: string } | undefined>;
}

function compactEsco(concept: EscoResourceConcept): EscoOccupation {
  const literal = (language: string): string | null => {
    const value = concept.description?.[language];
    return typeof value?.literal === 'string' ? value.literal : null;
  };
  return {
    uri: concept.uri,
    code: concept.code ?? null,
    en: concept.preferredLabel?.en ?? null,
    es: concept.preferredLabel?.es ?? null,
    vi: concept.preferredLabel?.vi ?? null,
    altEn: concept.alternativeLabel?.en ?? [],
    altEs: concept.alternativeLabel?.es ?? [],
    descEn: literal('en'),
    descEs: literal('es'),
  };
}

interface EscoHierarchyFile {
  _embedded?: { fullHierarchy?: EscoHierarchyNode[] };
}

export function parseEscoHierarchy(json: unknown): Map<string, EscoOccupation> {
  // Boundary value from the ESCO API: the shape is fixed by the documented
  // fullHierarchy response, so a named cast is enough here.
  const parsed = json as EscoHierarchyFile;
  const nodes = parsed._embedded?.fullHierarchy ?? [];
  const occupations = new Map<string, EscoOccupation>();
  for (const node of nodes) {
    if (!node.uri || !node.uri.includes('/occupation/')) continue;
    occupations.set(node.uri, {
      uri: node.uri,
      code: node.code ?? null,
      en: node.preferredLabel?.en ?? node.title ?? null,
      es: node.preferredLabel?.es ?? null,
      vi: node.preferredLabel?.vi ?? null,
      altEn: [],
      altEs: [],
      descEn: null,
      descEs: null,
    });
  }
  return occupations;
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function fetchEscoBatch(uris: string[]): Promise<EscoOccupation[]> {
  const params = new URLSearchParams();
  for (const uri of uris) params.append('uris', uri);
  params.set('language', 'en');
  params.set('limit', String(uris.length));
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(`${ESCO_RESOURCE_URL}?${params.toString()}`, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as {
        _embedded?: Record<string, EscoResourceConcept>;
      };
      const embedded = body._embedded ?? {};
      return Object.values(embedded).map(compactEsco);
    } catch (error) {
      lastError = error;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw new Error(`ESCO resource batch failed: ${String(lastError)}`);
}

/** The ESCO API answers 500 for a whole batch when one concept is broken, so split it. */
async function fetchEscoBatchSafe(uris: string[]): Promise<EscoOccupation[]> {
  try {
    return await fetchEscoBatch(uris);
  } catch (error) {
    if (uris.length === 1) {
      console.warn(`  skipping ESCO concept ${uris[0]}: ${String(error)}`);
      return [];
    }
    const middle = Math.ceil(uris.length / 2);
    return [
      ...(await fetchEscoBatchSafe(uris.slice(0, middle))),
      ...(await fetchEscoBatchSafe(uris.slice(middle))),
    ];
  }
}

/**
 * Fetches the full ESCO records (labels in every ESCO language, alternative
 * labels, definitions) for the requested occupations. Batched 50 per request,
 * three in flight, and cached as one compact JSON array.
 */
async function loadEscoResources(
  uris: string[],
  cacheFile: string,
  fresh: boolean,
): Promise<Map<string, EscoOccupation>> {
  const byUri = new Map<string, EscoOccupation>();
  if (!fresh && existsSync(cacheFile)) {
    const cached = JSON.parse(await readFile(cacheFile, 'utf8')) as EscoOccupation[];
    for (const record of cached) byUri.set(record.uri, record);
    if (uris.every((uri) => byUri.has(uri))) return byUri;
    byUri.clear();
  }
  const batches: string[][] = [];
  for (let index = 0; index < uris.length; index += 50) batches.push(uris.slice(index, index + 50));
  const results: EscoOccupation[][] = new Array(batches.length);
  let next = 0;
  const total = batches.length;
  const worker = async (): Promise<void> => {
    while (next < total) {
      const index = next++;
      const batchCache = `${cacheFile.replace(/\.json$/, '')}-${index}.json`;
      if (existsSync(batchCache) && !fresh) {
        results[index] = JSON.parse(await readFile(batchCache, 'utf8')) as EscoOccupation[];
      } else {
        results[index] = await fetchEscoBatchSafe(batches[index] as string[]);
        await writeFile(batchCache, JSON.stringify(results[index]), 'utf8');
      }
      if (index % 10 === 0) console.log(`  ESCO resources ${index + 1}/${total}`);
      await sleep(120);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const all = results.flat();
  await writeFile(cacheFile, JSON.stringify(all), 'utf8');
  for (const record of all) byUri.set(record.uri, record);
  console.log(`  ESCO resources: ${byUri.size} records (${(all.length ? (await stat(cacheFile)).size / 1024 / 1024 : 0).toFixed(1)} MB cached)`);
  return byUri;
}

export async function escoRelease(fresh: boolean, cacheDir: string): Promise<string> {
  const cacheFile = path.join(cacheDir, 'esco-version.txt');
  if (!fresh && existsSync(cacheFile)) return (await readFile(cacheFile, 'utf8')).trim();
  let version = '1.2.1';
  try {
    const page = await fetch(ESCO_DOWNLOAD_PAGE, { headers: { 'user-agent': USER_AGENT } }).then(
      (response) => (response.ok ? response.text() : ''),
    );
    const match = /Current version:\s*ESCO v([0-9.]+)/i.exec(page);
    if (match?.[1]) version = match[1];
  } catch {
    // Keep the known current release when the page is unreachable (the API data
    // is what matters; the label is attribution metadata).
  }
  await writeFile(cacheFile, `${version}\n`, 'utf8');
  return version;
}

// ---------- ESCO–O*NET crosswalk ----------

export interface CrosswalkRow {
  onet: string;
  onetTitle: string;
  escoUri: string;
  escoTitle: string;
  match: string;
}

/** Minimal RFC 4180 CSV reader: quotes, doubled quotes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index++;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      field = '';
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else field += char;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ''));
    if (row.some((value) => value.length > 0)) rows.push(row);
  }
  return rows;
}

export function parseCrosswalk(text: string): CrosswalkRow[] {
  const rows = parseCsv(text);
  const headerIndex = rows.findIndex((row) => row[0] === 'O*NET Id');
  if (headerIndex < 0) throw new Error('ESCO-O*NET crosswalk header not found');
  const header = rows[headerIndex] as string[];
  const at = (name: string): number => columnIndex(header, name);
  const onetAt = at('O*NET Id');
  const onetTitleAt = at('O*NET Title');
  const escoUriAt = at('ESCO or ISCO URI');
  const escoTitleAt = at('ESCO or ISCO Title');
  const matchAt = at('Type of Match');
  const out: CrosswalkRow[] = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const onet = row[onetAt]?.trim();
    const escoUri = row[escoUriAt]?.trim();
    if (!onet || !escoUri || !escoUri.includes('/occupation/')) continue;
    out.push({
      onet,
      onetTitle: (row[onetTitleAt] ?? '').trim(),
      escoUri,
      escoTitle: (row[escoTitleAt] ?? '').trim(),
      match: (row[matchAt] ?? '').trim(),
    });
  }
  return out;
}

const MATCH_PRIORITY: Record<string, number> = {
  exactMatch: 0,
  closeMatch: 1,
  narrowMatch: 2,
  broadMatch: 3,
  exactISCO: 4,
};

/**
 * Word overlap between an O*NET title and an ESCO title ("software developers"
 * vs "software developer" = 1, "veterinarians" vs "animal osteopath" = 0).
 * The official crosswalk is many-to-many and its match type is coarse, so the
 * preferred ESCO label is the one closest to the O*NET title.
 */
export function titleSimilarity(onetTitle: string, escoTitle: string): number {
  return matchCandidate(onetTitle, escoTitle).similarity;
}

/** Word overlap plus where the first matched word sits in the O*NET title. */
function matchCandidate(
  onetTitle: string,
  escoTitle: string,
): { similarity: number; position: number } {
  const left = normalizeText(onetTitle).split(' ').filter(Boolean);
  const right = normalizeText(escoTitle).split(' ').filter(Boolean);
  if (left.length === 0 || right.length === 0) return { similarity: 0, position: left.length };
  const used = new Array<boolean>(right.length).fill(false);
  let matched = 0;
  let position = left.length;
  for (let at = 0; at < left.length; at++) {
    const token = left[at] as string;
    const index = right.findIndex((other, spot) => !used[spot] && sameWord(token, other));
    if (index >= 0) {
      used[index] = true;
      matched++;
      if (at < position) position = at;
    }
  }
  return { similarity: matched / Math.max(left.length, right.length), position };
}

// ---------- merge ----------

function dedupeStrings(values: Iterable<string>, max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

export function buildTuples(input: {
  onet: OnetData;
  bls: Map<string, BlsRow>;
  esco: Map<string, EscoOccupation>;
  crosswalk: CrosswalkRow[];
}): OccupationTuple[] {
  const { onet, bls, esco, crosswalk } = input;
  const matchesByOnet = new Map<string, CrosswalkRow[]>();
  const matchedEsco = new Set<string>();
  for (const row of crosswalk) {
    if (!esco.has(row.escoUri)) continue;
    matchedEsco.add(row.escoUri);
    const list = matchesByOnet.get(row.onet) ?? [];
    list.push(row);
    matchesByOnet.set(row.onet, list);
  }

  const tuples: OccupationTuple[] = [];
  for (const occupation of onet.occupations.values()) {
    const ranked = (matchesByOnet.get(occupation.code) ?? [])
      .map((row) => ({ row, ...matchCandidate(occupation.title, row.escoTitle) }))
      .sort(
        (a, b) =>
          b.similarity - a.similarity ||
          a.position - b.position ||
          (MATCH_PRIORITY[a.row.match] ?? 9) - (MATCH_PRIORITY[b.row.match] ?? 9) ||
          a.row.escoTitle.length - b.row.escoTitle.length ||
          a.row.escoUri.localeCompare(b.row.escoUri),
      );
    // An exact crosswalk match wins over title overlap: "physiotherapist" is
    // the exact ESCO match for "Physical Therapists" even though the words
    // differ. Otherwise the closest title is the primary.
    const exact = ranked.filter((entry) => entry.row.match === 'exactMatch');
    const primaryEntry = exact[0] ?? ranked[0];
    const primary =
      primaryEntry && (primaryEntry.row.match === 'exactMatch' || primaryEntry.similarity > 0)
        ? esco.get(primaryEntry.row.escoUri) ?? null
        : null;
    const labelEs = primary?.es ?? null;
    const descriptionEs = primary?.descEs ?? null;
    // Aliases from crosswalk rows that share no word with the O*NET title are
    // dropped unless they are the primary match: a noisy crosswalk relation
    // must not make an unrelated occupation answer a query.
    const escoRecords = ranked
      .filter(
        (entry) =>
          entry.similarity > 0 ||
          entry.row.match === 'exactMatch' ||
          (primary !== null && entry.row.escoUri === primary.uri),
      )
      .map((entry) => esco.get(entry.row.escoUri))
      .filter((record): record is EscoOccupation => Boolean(record));
    const reported = (onet.reportedTitles.get(occupation.code) ?? []).slice(0, 10);
    const alts: string[] = [...reported];
    for (const record of escoRecords) {
      if (record.en) alts.push(record.en);
      if (record.es) alts.push(record.es);
    }
    for (const record of escoRecords) alts.push(...record.altEn.slice(0, 6), ...record.altEs.slice(0, 6));
    const labelEn = occupation.title;
    const cleanedAlts = dedupeStrings(alts, 32).filter(
      (alt) => alt.toLowerCase() !== labelEn.toLowerCase() && (!labelEs || alt.toLowerCase() !== labelEs.toLowerCase()),
    );
    const soc = occupation.code.split('.')[0] ?? occupation.code;
    const outlookRow = bls.get(soc);
    const zone = onet.jobZone.get(occupation.code);
    const zoneEducation = zone !== undefined ? onet.zoneEducation.get(zone) ?? null : null;
    const entryEducation =
      zoneEducation ??
      (outlookRow?.entryEducation
        ? `BLS typical entry-level education: ${outlookRow.entryEducation}`
        : null);
    tuples.push([
      occupation.code,
      occupation.code,
      primary ? primary.uri.split('/').pop() ?? null : null,
      primary?.code ? primary.code.slice(0, 4) : null,
      labelEn,
      labelEs,
      null,
      cleanedAlts,
      selectTasks(onet.tasks.get(occupation.code) ?? [], onet.importance, occupation.code),
      descriptionEs ? [descriptionEs] : [],
      entryEducation,
      formatOutlook(outlookRow),
      outlookRow?.employment ?? 0,
    ]);
  }

  for (const record of esco.values()) {
    if (matchedEsco.has(record.uri)) continue;
    const labelEn = record.en ?? record.uri;
    const alts = dedupeStrings([...record.altEn, ...record.altEs], 16).filter(
      (alt) =>
        alt.toLowerCase() !== labelEn.toLowerCase() &&
        (!record.es || alt.toLowerCase() !== record.es.toLowerCase()),
    );
    const uuid = record.uri.split('/').pop() ?? record.uri;
    tuples.push([
      `esco:${uuid}`,
      null,
      uuid,
      record.code ? record.code.slice(0, 4) : null,
      labelEn,
      record.es,
      record.vi,
      alts,
      record.descEn ? [record.descEn] : [],
      record.descEs ? [record.descEs] : [],
      null,
      null,
      0,
    ]);
  }

  tuples.sort((a, b) => a[0].localeCompare(b[0]));
  return tuples;
}

// ---------- main ----------

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  await mkdir(options.rawDir, { recursive: true });

  console.log(`O*NET ${ONET_VERSION}: ${ONET_URL}`);
  await download(ONET_URL, path.join(options.rawDir, ONET_ZIP), options.fresh);
  const onet = parseOnet({
    occupations: readOnetEntry(options.rawDir, 'Occupation Data.txt'),
    jobZones: readOnetEntry(options.rawDir, 'Job Zones.txt'),
    jobZoneRef: readOnetEntry(options.rawDir, 'Job Zone Reference.txt'),
    tasks: readOnetEntry(options.rawDir, 'Task Statements.txt'),
    ratings: readOnetEntry(options.rawDir, 'Task Ratings.txt'),
    titles: readOnetEntry(options.rawDir, 'Sample of Reported Titles.txt'),
  });
  console.log(`  ${onet.occupations.size} occupations, ${onet.tasks.size} with tasks`);

  console.log('BLS Employment Projections:');
  const blsHtml = (
    await download(BLS_URL, path.join(options.rawDir, 'bls-projections.html'), options.fresh)
  ).toString('utf8');
  const bls = parseBlsTable(blsHtml);
  console.log(`  ${bls.size} SOC rows`);

  console.log('ESCO–O*NET crosswalk:');
  const crosswalkCsv = (
    await download(CROSSWALK_URL, path.join(options.rawDir, 'esco-onet-crosswalk.csv'), options.fresh)
  ).toString('utf8');
  const crosswalk = parseCrosswalk(crosswalkCsv);
  console.log(`  ${crosswalk.length} matches across ${new Set(crosswalk.map((row) => row.onet)).size} O*NET occupations`);

  console.log('ESCO hierarchy:');
  const hierarchyJson = JSON.parse(
    (
      await download(
        ESCO_HIERARCHY_URL,
        path.join(options.rawDir, 'esco-hierarchy.json'),
        options.fresh,
      )
    ).toString('utf8'),
  ) as unknown;
  const escoHierarchy = parseEscoHierarchy(hierarchyJson);
  console.log(`  ${escoHierarchy.size} occupations`);
  const version = await escoRelease(options.fresh, options.rawDir);

  const esco = await loadEscoResources(
    [...escoHierarchy.keys()],
    path.join(options.rawDir, 'esco-resources.json'),
    options.fresh,
  );
  // Keep occupations whose detail request failed: the hierarchy already has
  // their labels and ISCO code.
  for (const [uri, record] of escoHierarchy) {
    if (!esco.has(uri)) esco.set(uri, record);
  }

  const retrieved = new Date().toISOString().slice(0, 10);
  const sources: Record<'onet' | 'esco' | 'crosswalk' | 'bls', CareerSource> = {
    onet: {
      url: SOURCE_PAGES.onet,
      release: `O*NET ${ONET_VERSION} Database`,
      license: 'CC BY 4.0',
      // O*NET's required credit, verbatim, plus the modified-information
      // sentence because the table keeps only the eight highest-rated tasks.
      attribution:
        `This page includes information from the O*NET ${ONET_VERSION} Database by the U.S. Department of Labor, Employment and Training Administration (USDOL/ETA). Used under the CC BY 4.0 license. O*NET® is a trademark of USDOL/ETA. UniWorld has modified all or some of this information. USDOL/ETA has not approved, endorsed, or tested these modifications.`,
      retrieved,
    },
    esco: {
      url: SOURCE_PAGES.esco,
      release: `ESCO v${version}`,
      license: 'CC BY 4.0',
      // ESCO requires this exact acknowledgement sentence to be published.
      attribution: `European Skills, Competences, Qualifications and Occupations (ESCO) v${version}, European Commission. This service uses the ESCO classification of the European Commission.`,
      retrieved,
    },
    crosswalk: {
      url: SOURCE_PAGES.crosswalk,
      release: 'ESCO–O*NET crosswalk v1 (Sep 2022)',
      license: 'CC BY 4.0',
      attribution:
        'ESCO–O*NET crosswalk, ESCO Secretariat in collaboration with USDOL/ETA. Used under CC BY 4.0.',
      retrieved,
    },
    bls: {
      url: SOURCE_PAGES.bls,
      release: 'BLS Employment Projections 2025–2035',
      license: 'Public domain (U.S. Government work)',
      attribution: 'U.S. Bureau of Labor Statistics, Employment Projections 2025–2035.',
      retrieved,
    },
  };

  const occupations = buildTuples({ onet, bls, esco, crosswalk });
  const counts = {
    occupations: occupations.length,
    onet: occupations.filter((tuple) => tuple[1] !== null).length,
    escoOnly: occupations.filter((tuple) => tuple[1] === null).length,
    withTasks: occupations.filter((tuple) => tuple[8].length > 0).length,
    withSpanishLabel: occupations.filter((tuple) => tuple[5] !== null).length,
    withOutlook: occupations.filter((tuple) => tuple[11] !== null).length,
    withEntryEducation: occupations.filter((tuple) => tuple[10] !== null).length,
  };

  const file: CareerDataFile = {
    v: 1,
    builtAt: new Date().toISOString(),
    sources,
    counts,
    occupations,
  };
  await writeFile(options.out, `${JSON.stringify(file)}\n`, 'utf8');
  // The UI needs the licences and counts, not the 2.7 MB of occupations, so the
  // About screen reads this small file instead of the table.
  const metaOut = path.join(path.dirname(options.out), 'meta.json');
  const meta: CareerDataMeta = { v: file.v, builtAt: file.builtAt, sources, counts };
  await writeFile(metaOut, `${JSON.stringify(meta)}\n`, 'utf8');
  const size = (await stat(options.out)).size;
  console.log(
    `wrote ${path.relative(process.cwd(), options.out)}: ${counts.occupations} occupations ` +
      `(${counts.onet} O*NET, ${counts.escoOnly} ESCO-only), ${(size / 1024 / 1024).toFixed(2)} MB`,
  );
  if (size > 6 * 1024 * 1024) {
    console.warn(`warning: ${(size / 1024 / 1024).toFixed(2)} MB exceeds the 6 MB table budget`);
  }
}

if (import.meta.main) {
  await main();
}
