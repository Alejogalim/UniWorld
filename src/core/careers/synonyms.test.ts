import { describe, expect, it } from 'bun:test';
import raw from '../../../data/careers/occupations.json';
import { LATAM_SYNONYMS, loadCareerTable } from './index';
import { normalizeText } from '../normalize';
import type { CareerDataFile } from './types';

// JSON import boundary: shape is fixed by CareerDataFile and guarded by data.test.ts.
const data = raw as unknown as CareerDataFile;

const LABELS = new Set(data.occupations.map((tuple) => tuple[4]));

/**
 * The Latin-American Spanish queries the app must answer well, with the
 * canonical row the top hit has to be. Pinned entries (LATAM_SYNONYMS) return
 * an exact hit at score 1; the rest must already win on label/alias scoring.
 */
const QUERIES: { query: string; id: string }[] = [
  { query: 'contador', id: '13-2011.00' },
  { query: 'contador público', id: '13-2011.00' },
  { query: 'gerente de marketing', id: '11-2021.00' },
  { query: 'mercadólogo', id: '13-1161.00' },
  { query: 'ingeniero de sistemas', id: '15-1299.08' },
  { query: 'ingeniero industrial', id: '17-2112.00' },
  { query: 'administrador de empresas', id: '11-3012.00' },
  { query: 'médico cirujano', id: '29-1215.00' },
  { query: 'odontólogo', id: '29-1021.00' },
  { query: 'policía', id: '33-3051.00' },
  { query: 'enfermera', id: '29-1141.00' },
  { query: 'enfermero', id: '29-1141.00' },
  { query: 'director de cine', id: '27-2012.00' },
  { query: 'desarrollador de videojuegos', id: '15-1252.00' },
  { query: 'emprendedor', id: '11-1021.00' },
  { query: 'licenciado en derecho', id: '23-1011.00' },
  { query: 'psicólogo clínico', id: '19-3033.00' },
  { query: 'economista', id: '19-3011.00' },
  { query: 'ingeniero en computación', id: '15-1299.08' },
];

const table = await loadCareerTable();
const PINNED = new Set(LATAM_SYNONYMS.map((synonym) => normalizeText(synonym.query)));

describe('LATAM_SYNONYMS', () => {
  it('targets real, unique occupation labels', () => {
    for (const synonym of LATAM_SYNONYMS) {
      expect(LABELS.has(synonym.label)).toBe(true);
    }
    const keys = LATAM_SYNONYMS.map((synonym) => normalizeText(synonym.query));
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key.length).toBeGreaterThan(0);
  });

  it('covers every pinned query in the Latin-American test set', () => {
    for (const key of PINNED) {
      expect(QUERIES.some((item) => normalizeText(item.query) === key)).toBe(true);
    }
  });

  it('sends each query to its canonical occupation', () => {
    const misses: string[] = [];
    for (const item of QUERIES) {
      const [top] = table.find(item.query, 'es', 3);
      if (!top || top.id !== item.id) {
        misses.push(`"${item.query}" -> ${top?.id ?? 'no match'} ${top?.label ?? ''}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it('scores pinned queries as exact hits and keeps them first', () => {
    for (const synonym of LATAM_SYNONYMS) {
      const [top] = table.find(synonym.query, 'es', 3);
      expect(top?.score).toBe(1);
      expect(top?.label.length).toBeGreaterThan(0);
    }
  });

  it('does not hijack longer queries that merely share a word', () => {
    for (const query of ['contador de agua', 'contador de historias', 'gerente de marketing digital']) {
      expect(PINNED.has(normalizeText(query))).toBe(false);
      expect(table.find(query, 'es', 1)[0]?.id).not.toBe('13-2011.00');
      expect(table.find(query, 'es', 1)[0]?.id).not.toBe('11-2021.00');
    }
  });

  it('answers every Latin-American query under 5 ms', () => {
    for (const item of QUERIES) table.find(item.query, 'es', 3); // warm the JIT
    const started = performance.now();
    for (let round = 0; round < 50; round++) {
      for (const item of QUERIES) table.find(item.query, 'es', 3);
    }
    const perQuery = (performance.now() - started) / (QUERIES.length * 50);
    expect(perQuery).toBeLessThan(5);
  });
});
