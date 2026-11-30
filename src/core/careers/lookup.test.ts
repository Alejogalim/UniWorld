import { describe, expect, it } from 'bun:test';
import { createCareerIndex, decodeOccupations } from './lookup';
import type { OccupationTuple } from './types';

function tuple(overrides: Partial<{
  id: string;
  onet: string | null;
  esco: string | null;
  isco: string | null;
  en: string;
  es: string | null;
  vi: string | null;
  alts: string[];
  tasks: string[];
  tasksEs: string[];
  entryEducation: string | null;
  outlook: string | null;
  employment: number;
}>): OccupationTuple {
  const value = {
    id: '15-1252.00',
    onet: '15-1252.00',
    esco: 'f2b15a0e-e65a-438a-affb-29b9d50b77d1',
    isco: '2512',
    en: 'Software developers',
    es: 'desarrollador de software/desarrolladora de software',
    vi: null,
    alts: ['Software Engineer', 'Applications Developer', 'programador de software'],
    tasks: ['Design or customize software.', 'Analyze user needs.'],
    tasksEs: ['Los desarrolladores de software implementan sistemas de software.'],
    entryEducation: 'Most of these occupations require a four-year bachelor\u2019s degree, but some do not.',
    outlook: 'US outlook (BLS): employment projected to change +10.2% from 2025 to 2035 (+174,700 jobs).',
    employment: 1717.8,
    ...overrides,
  };
  return [
    value.id,
    value.onet,
    value.esco,
    value.isco,
    value.en,
    value.es,
    value.vi,
    value.alts,
    value.tasks,
    value.tasksEs,
    value.entryEducation,
    value.outlook,
    value.employment,
  ];
}

const FIXTURE = decodeOccupations([
  tuple({}),
  tuple({
    id: '29-1141.00',
    en: 'Registered Nurses',
    es: 'enfermero/enfermera',
    alts: ['RN', 'nurse'],
    tasks: ['Assess patient health problems.'],
    tasksEs: ['Los enfermeros prestan cuidados a los pacientes.'],
    employment: 3465.4,
  }),
  tuple({
    id: '17-1011.00',
    en: 'Architects, Except Landscape and Naval',
    es: 'arquitecto/arquitecta',
    alts: ['Architect'],
    tasks: ['Direct activities of workers engaged in preparing drawings.'],
    tasksEs: ['Los arquitectos diseñan edificios.'],
    employment: 129.3,
  }),
  tuple({
    id: 'esco:11111111-2222-3333-4444-555555555555',
    onet: null,
    esco: '11111111-2222-3333-4444-555555555555',
    en: 'digital games developer',
    es: 'desarrollador de videojuegos/desarrolladora de videojuegos',
    alts: ['game developer'],
    tasks: ['Video game developers program and test game software.'],
    tasksEs: ['Los desarrolladores de videojuegos programan y prueban videojuegos.'],
    entryEducation: null,
    outlook: null,
    employment: 0,
  }),
]);

const index = createCareerIndex(FIXTURE);

describe('findOccupations', () => {
  it('matches an English alias and returns the O*NET id', () => {
    const [best] = index.find('software engineer', 'en');
    expect(best?.id).toBe('15-1252.00');
    expect(best?.label).toBe('Software developers');
    expect(best?.score).toBeGreaterThanOrEqual(0.9);
  });

  it('matches Spanish preferred labels in Spanish', () => {
    const [best] = index.find('enfermero', 'es');
    expect(best?.id).toBe('29-1141.00');
    expect(best?.label).toBe('enfermero/enfermera');
  });

  it('accepts Spanish queries against English labels', () => {
    const [best] = index.find('arquitecto', 'es');
    expect(best?.id).toBe('17-1011.00');
  });

  it('matches plural and gendered forms through the shared tokens', () => {
    expect(index.find('nurses', 'en')[0]?.id).toBe('29-1141.00');
    expect(index.find('enfermera', 'es')[0]?.id).toBe('29-1141.00');
    expect(index.find('architects', 'en')[0]?.id).toBe('17-1011.00');
  });

  it('finds ESCO-only occupations', () => {
    const [best] = index.find('game developer', 'en');
    expect(best?.id).toBe('esco:11111111-2222-3333-4444-555555555555');
    expect(best?.label).toBe('digital games developer');
  });

  it('ranks by score, then BLS employment', () => {
    expect(index.find('nurse', 'en')[0]?.id).toBe('29-1141.00');
    expect(index.find('developer', 'en').length).toBeGreaterThan(0);
  });

  it('is deterministic and honors the limit', () => {
    const first = index.find('software', 'en');
    expect(index.find('software', 'en')).toEqual(first);
    expect(index.find('developer', 'en', 1)).toHaveLength(1);
  });

  it('returns nothing for empty or unknown queries', () => {
    expect(index.find('   ', 'en')).toEqual([]);
    expect(index.find('zzzzzz', 'en')).toEqual([]);
  });
});

describe('careerFacts', () => {
  it('returns the contract shape with English facts', () => {
    const facts = index.facts('15-1252.00');
    expect(facts.occupation.onet).toBe('15-1252.00');
    expect(facts.occupation.esco).toBe(
      'http://data.europa.eu/esco/occupation/f2b15a0e-e65a-438a-affb-29b9d50b77d1',
    );
    expect(facts.occupation.label).toBe('Software developers');
    expect(facts.tasks).toHaveLength(2);
    expect(facts.entryEducation).toContain('bachelor');
    expect(facts.outlook).toStartWith('US outlook (BLS):');
    expect(facts.sourceUrl).toBe('https://www.onetonline.org/link/summary/15-1252.00');
  });

  it('localizes the label and uses the ESCO Spanish definition when asked', () => {
    const facts = index.facts('15-1252.00', 'es');
    expect(facts.occupation.label).toBe('desarrollador de software/desarrolladora de software');
    expect(facts.tasks).toEqual(['Los desarrolladores de software implementan sistemas de software.']);
  });

  it('falls back to English for Vietnamese, which ESCO does not carry', () => {
    const facts = index.facts('29-1141.00', 'vi');
    expect(facts.occupation.label).toBe('Registered Nurses');
    expect(facts.tasks.length).toBeGreaterThan(0);
  });

  it('builds ESCO-only facts from the ESCO concept URI', () => {
    const facts = index.facts('esco:11111111-2222-3333-4444-555555555555', 'es');
    expect(facts.occupation.onet).toBeUndefined();
    expect(facts.occupation.esco).toBe(
      'http://data.europa.eu/esco/occupation/11111111-2222-3333-4444-555555555555',
    );
    expect(facts.sourceUrl).toBe(
      'http://data.europa.eu/esco/occupation/11111111-2222-3333-4444-555555555555',
    );
    expect(facts.tasks[0]).toContain('videojuegos');
    expect(facts.entryEducation).toBeNull();
    expect(facts.outlook).toBeNull();
  });

  it('throws for an unknown id', () => {
    expect(() => index.facts('nope')).toThrow('Unknown career id');
  });
});

describe('decodeOccupations', () => {
  it('decodes the 13-field tuple without inventing optional labels', () => {
    const [record] = decodeOccupations([tuple({ vi: null })]);
    expect(record?.label).toEqual({
      en: 'Software developers',
      es: 'desarrollador de software/desarrolladora de software',
    });
    expect(record?.tasks).toHaveLength(2);
  });
});

describe('curated synonyms', () => {
  const pinned = createCareerIndex(FIXTURE, [
    { query: 'programador', label: 'Software developers' },
    { query: 'matasanos', label: 'Registered Nurses' },
  ]);

  it('puts an exact curated query first at score 1', () => {
    const [top] = pinned.find('programador', 'es');
    expect(top?.id).toBe('15-1252.00');
    expect(top?.score).toBe(1);
    expect(pinned.find('matasanos', 'es')[0]?.id).toBe('29-1141.00');
  });

  it('applies only to the whole normalized query', () => {
    expect(pinned.find('matasanos de guardia', 'es').some((match) => match.id === '29-1141.00')).toBe(false);
  });

  it('rejects a label the table does not have', () => {
    expect(() => createCareerIndex(FIXTURE, [{ query: 'x', label: 'Nope' }])).toThrow('unknown label');
  });
});
