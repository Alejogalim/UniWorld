import { describe, expect, it } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { packCertificates, StringPool, stripHtml } from '../../../scripts/build-rules-de';
import { GERMANY_DATA } from './de';

const DATA_PATH = path.resolve(import.meta.dir, '..', '..', '..', 'data', 'rules', 'de.json');
const MAX_BYTES = 400 * 1024;

describe('data/rules/de.json', () => {
  const size = statSync(DATA_PATH).size;
  const file = JSON.parse(readFileSync(DATA_PATH, 'utf8')) as {
    v: number;
    country: string;
    effectiveYear: number;
    anabin: {
      api: string;
      certificateCount: number;
      strings: string[];
      certificates: unknown[][];
    };
    sources: Record<string, { url: string; effectiveYear: number }>;
    curated: Record<string, unknown>;
  };

  it('stays under the 400 KB bundle budget', () => {
    expect(size).toBeLessThan(MAX_BYTES);
  });

  it('is a versioned German snapshot with a live-API attribution', () => {
    expect(file.v).toBe(1);
    expect(file.country).toBe('DE');
    expect(file.effectiveYear).toBe(2026);
    expect(file.anabin.api).toContain('anabin.kmk.org');
    expect(file.anabin.certificateCount).toBe(file.anabin.certificates.length);
    expect(file.anabin.certificateCount).toBeGreaterThan(600);
  });

  it('points every source at an HTTPS page with an effective year', () => {
    for (const source of Object.values(file.sources)) {
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.effectiveYear).toBeGreaterThanOrEqual(2022);
    }
  });

  it('keeps the hand-curated policy values', () => {
    const curated = file.curated as {
      fees: { bwNonEuTuition: number; semesterContribution: number[] };
      visa: { fundsProofYear: number; fundsProofMonth: number };
      deadlines: { winterEnd: string; summerEnd: string };
    };
    expect(curated.fees.bwNonEuTuition).toBe(1500);
    expect(curated.fees.semesterContribution).toEqual([70, 430]);
    expect(curated.visa.fundsProofYear).toBe(11904);
    expect(curated.visa.fundsProofYear).toBe(curated.visa.fundsProofMonth * 12);
    expect(curated.deadlines.winterEnd).toBe('07-15');
    expect(curated.deadlines.summerEnd).toBe('01-15');
  });

  it('keeps the certificate every persona needs', () => {
    const names = GERMANY_DATA.certificates.map((certificate) => certificate.n);
    expect(names).toContain('High School Diploma (HSD)');
    expect(names).toContain('Título de Bachiller Académico');
    expect(names.some((name) => name.startsWith('International Baccalaureate Diploma'))).toBe(true);
  });

  it('decodes every rule into a known recognition class', () => {
    for (const certificate of GERMANY_DATA.certificates) {
      expect(certificate.g.length).toBeGreaterThan(0);
      for (const kase of certificate.g) {
        expect(kase.id.length).toBeGreaterThan(0);
        for (const rule of kase.rules) {
          expect(['direct', 'subject_restricted', 'foundation_year', 'unknown']).toContain(rule.c);
        }
      }
    }
  });

  it('resolves the ISO codes the personas use', () => {
    const countries = new Set(
      GERMANY_DATA.certificates.map((certificate) => certificate.cc).filter(Boolean),
    );
    expect(countries.has('US')).toBe(true);
    expect(countries.has('CO')).toBe(true);
    expect(GERMANY_DATA.certificates.some((certificate) => /Bachiller Académico/.test(certificate.n))).toBe(
      true,
    );
  });
});

describe('build-rules-de compaction', () => {
  it('strips CKEditor markup to readable text', () => {
    expect(stripHtml('<p>Grade&nbsp;≥ <strong>4</strong><br>in all six</p>')).toBe(
      'Grade ≥ 4\nin all six',
    );
    expect(stripHtml('')).toBeNull();
  });

  it('keeps every anabin rule class distinct (FFSP is a Studienkolleg, not KZG)', () => {
    const pool = new StringPool();
    const [certificate] = packCertificates(
      [
        {
          id: '1',
          country: { nameShort: 'Ecuador' },
          nameShort: 'Titulo de Bachiller',
          certificateGroup: { nameShort: 'Sekundarschulabschlusszeugnisse' },
          casegroups: [
            {
              nameShort: 'ECU-BV05',
              rules: [
                { ruletype: { abbreviation: 'FFSP' }, studies: true, studiesLength: '0.5' },
                { ruletype: { abbreviation: 'EZLF' } },
              ],
            },
          ],
        },
      ],
      pool,
      new Map([['Ecuador', 'EC']]),
    );
    const rules = certificate[4][0][2];
    expect(rules.map((rule) => rule[0])).toEqual([5, 4]);
    expect(rules.map((rule) => rule[1])).toEqual([0.5, 0]);
  });

  it('drops degrees, supporting documents and certificates without cases', () => {
    const pool = new StringPool();
    const countries = new Map([['USA', 'US']]);
    const certificates = packCertificates(
      [
        {
          id: '1',
          country: { nameShort: 'USA' },
          nameShort: 'High School Diploma (HSD)',
          certificateGroup: { nameShort: 'Sekundarschulabschlusszeugnisse' },
          casegroups: [{ nameShort: 'USA-BV01', rules: [{ ruletype: { abbreviation: 'FSP' } }] }],
        },
        {
          id: '2',
          country: { nameShort: 'USA' },
          nameShort: 'Bachelor of Science',
          certificateGroup: { nameShort: 'Studienabschlüsse' },
          casegroups: [{ nameShort: 'X', rules: [] }],
        },
        {
          id: '3',
          country: { nameShort: 'USA' },
          nameShort: 'Empty',
          certificateGroup: { nameShort: 'Zusatzdokumente' },
          casegroups: [],
        },
      ],
      pool,
      countries,
    );
    expect(certificates).toHaveLength(1);
    expect(certificates[0][2]).toBe('US');
    expect(certificates[0][4]).toHaveLength(1);
  });
});
