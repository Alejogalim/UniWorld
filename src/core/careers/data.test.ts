import { describe, expect, it } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import metaRaw from '../../../data/careers/meta.json';
import { CAREER_DATA, loadCareerTable } from './index';
import type { CareerDataFile, CareerDataMeta } from './types';

const DATA_PATH = path.resolve(import.meta.dir, '..', '..', '..', 'data', 'careers', 'occupations.json');
const MAX_BYTES = 6 * 1024 * 1024;

const file = JSON.parse(readFileSync(DATA_PATH, 'utf8')) as CareerDataFile;
const meta = metaRaw as unknown as CareerDataMeta;
const table = await loadCareerTable();

/**
 * The thirty careers the plan names, with the English and Spanish query a
 * student would type and a pattern the top result must satisfy.
 */
const COVERAGE: { career: string; en: string; es: string; match: RegExp }[] = [
  { career: 'software engineer', en: 'software engineer', es: 'ingeniero de software', match: /software develop|software engineer|desarrollador.*software|programador.*software/i },
  { career: 'nurse', en: 'nurse', es: 'enfermero', match: /nurse|enfermer/i },
  { career: 'architect', en: 'architect', es: 'arquitecto', match: /architect|arquitect/i },
  { career: 'psychologist', en: 'psychologist', es: 'psicologo', match: /psycholog|psicolog/i },
  { career: 'data scientist', en: 'data scientist', es: 'cientifico de datos', match: /data scientist|cient[ií]fic.*datos/i },
  { career: 'mechanical engineer', en: 'mechanical engineer', es: 'ingeniero mecanico', match: /mechanical engineer|ingenier.*mec[aá]nic/i },
  { career: 'teacher', en: 'teacher', es: 'profesor', match: /teacher|profesor|maestr/i },
  { career: 'lawyer', en: 'lawyer', es: 'abogado', match: /lawyer|abogad/i },
  { career: 'doctor', en: 'doctor', es: 'medico', match: /physician|doctor|medic/i },
  { career: 'graphic designer', en: 'graphic designer', es: 'disenador grafico', match: /graphic design|dise[nñ]ador.*gr[aá]fic/i },
  { career: 'accountant', en: 'accountant', es: 'contable', match: /accountant|auditor|contable/i },
  { career: 'chef', en: 'chef', es: 'chef', match: /chef|cocin|cook/i },
  { career: 'pilot', en: 'pilot', es: 'piloto', match: /pilot|piloto/i },
  { career: 'biologist', en: 'biologist', es: 'biologo', match: /biolog|bi[oó]log/i },
  { career: 'journalist', en: 'journalist', es: 'periodista', match: /journalist|reporter|periodista/i },
  { career: 'marketing manager', en: 'marketing manager', es: 'responsable de marketing', match: /marketing|mercadotecnia/i },
  { career: 'civil engineer', en: 'civil engineer', es: 'ingeniero civil', match: /civil engineer|ingenier.*civil/i },
  { career: 'pharmacist', en: 'pharmacist', es: 'farmaceutico', match: /pharmac|farmac[eé]utic/i },
  { career: 'physiotherapist', en: 'physiotherapist', es: 'fisioterapeuta', match: /physical therap|physiotherap|fisioterap/i },
  { career: 'veterinarian', en: 'veterinarian', es: 'veterinario', match: /veterinar/i },
  { career: 'economist', en: 'economist', es: 'economista', match: /economist|economista/i },
  { career: 'translator', en: 'translator', es: 'traductor', match: /translat|traduct|int[eé]rprete/i },
  { career: 'electrician', en: 'electrician', es: 'electricista', match: /electrician|electricist/i },
  { career: 'game developer', en: 'game developer', es: 'desarrollador de videojuegos', match: /software develop|desarrollador.*software|game|videojuego/i },
  { career: 'social worker', en: 'social worker', es: 'trabajador social', match: /social work|trabajador.*social/i },
  { career: 'entrepreneur/manager', en: 'manager', es: 'gerente', match: /manager|gerente|director/i },
  { career: 'musician', en: 'musician', es: 'musico', match: /music|m[uú]sic/i },
  { career: 'film director', en: 'film director', es: 'director de cine', match: /director|realizador|productor.*(cine|televisi)/i },
  { career: 'environmental scientist', en: 'environmental scientist', es: 'cientifico medioambiental', match: /environmental|ambiental|medioambiental/i },
  { career: 'police officer', en: 'police officer', es: 'policia', match: /police|polic[ií]a|agente/i },
];

describe('data/careers/occupations.json', () => {
  it('stays under the 6 MB table budget', () => {
    expect(statSync(DATA_PATH).size).toBeLessThan(MAX_BYTES);
  });

  it('is a versioned table with licences and attribution for every source', () => {
    expect(file.v).toBe(1);
    expect(file.occupations.length).toBeGreaterThan(1300);
    expect(file.counts.occupations).toBe(file.occupations.length);
    for (const key of ['onet', 'esco', 'crosswalk', 'bls'] as const) {
      const source = file.sources[key];
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.release.length).toBeGreaterThan(0);
      expect(source.license.length).toBeGreaterThan(0);
      expect(source.attribution.length).toBeGreaterThan(20);
      expect(source.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(file.sources.onet.license).toBe('CC BY 4.0');
    expect(file.sources.esco.license).toBe('CC BY 4.0');
    expect(file.sources.esco.release).toContain('1.2');
    expect(file.sources.onet.release).toContain('31.0');
    // O*NET requires this credit verbatim, and ESCO this acknowledgement line.
    expect(file.sources.onet.attribution).toContain('Used under the CC BY 4.0 license.');
    expect(file.sources.onet.attribution).toContain('O*NET® is a trademark of USDOL/ETA.');
    expect(file.sources.esco.attribution).toContain(
      'This service uses the ESCO classification of the European Commission.',
    );
    expect(file.sources.bls.license).toContain('Public domain');
    expect(file.sources.bls.attribution).toContain('U.S. Bureau of Labor Statistics');
  });

  it('has unique ids, English labels and real facts', () => {
    const ids = new Set<string>();
    for (const tuple of file.occupations) {
      expect(ids.has(tuple[0])).toBe(false);
      ids.add(tuple[0]);
      expect(tuple[4].length).toBeGreaterThan(0);
      expect(tuple[8].length).toBeLessThanOrEqual(8);
      if (tuple[1] !== null && tuple[10] !== null) expect(tuple[10]).not.toHaveLength(0);
      if (tuple[11] !== null) expect(tuple[11]).toStartWith('US outlook (BLS):');
      if (tuple[3] !== null) expect(tuple[3]).toMatch(/^\d{4}$/);
    }
  });

  it('counts O*NET and ESCO coverage', () => {
    const withOutlook = file.occupations.filter((tuple) => tuple[11] !== null).length;
    const withSpanish = file.occupations.filter((tuple) => tuple[5] !== null).length;
    expect(file.counts.onet).toBeGreaterThan(950);
    expect(file.counts.escoOnly).toBeGreaterThan(300);
    expect(withOutlook).toBeGreaterThan(900);
    expect(withSpanish).toBeGreaterThan(1200);
    const onetWithoutEducation = file.occupations.filter(
      (tuple) => tuple[1] !== null && tuple[10] === null,
    ).length;
    expect(onetWithoutEducation).toBeLessThan(30);
    expect(file.counts.withOutlook).toBe(withOutlook);
    expect(file.counts.withSpanishLabel).toBe(withSpanish);
  });

  it('keeps the About metadata file in step with the table', () => {
    expect(meta).toEqual({
      v: file.v,
      builtAt: file.builtAt,
      sources: file.sources,
      counts: file.counts,
    });
    expect(CAREER_DATA).toEqual(meta);
  });

  it('loads and indexes the table once through the async loader', async () => {
    const again = await loadCareerTable();
    expect(again).toBe(table);
    expect(again.size).toBe(file.occupations.length);
  });

  it('covers the thirty common careers in English and Spanish', () => {
    const misses: string[] = [];
    for (const item of COVERAGE) {
      for (const [lang, query] of [['en', item.en], ['es', item.es]] as const) {
        const [top] = table.find(query, lang, 3);
        const plainLabel = (top?.label ?? '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (!top || !item.match.test(plainLabel)) {
          misses.push(`${item.career} (${lang}) "${query}" -> ${top?.label ?? 'no match'}`);
        }
      }
    }
    expect(misses).toEqual([]);
  });

  it('looks up an occupation well under 5 ms per query', () => {
    const queries = COVERAGE.flatMap((item) => [item.en, item.es]);
    for (const query of queries) table.find(query, 'en', 3); // warm the JIT
    const started = performance.now();
    for (const query of queries) table.find(query, 'en', 3);
    const perQuery = (performance.now() - started) / queries.length;
    expect(perQuery).toBeLessThan(5);
  });

  it('returns facts that satisfy the CareerFacts contract', () => {
    const [top] = table.find('software engineer', 'en');
    expect(top).toBeDefined();
    const facts = table.facts(top?.id ?? '');
    expect(facts.occupation.label.length).toBeGreaterThan(0);
    expect(facts.occupation.onet ?? facts.occupation.esco).toBeDefined();
    expect(facts.tasks.length).toBeGreaterThan(0);
    expect(facts.sourceUrl).toMatch(/^https?:\/\//);
    const spanish = table.facts(top?.id ?? '', 'es');
    expect(spanish.occupation.label.length).toBeGreaterThan(0);
    expect(spanish.tasks.length).toBeGreaterThan(0);
  });
});
