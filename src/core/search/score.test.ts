import { describe, expect, it } from 'bun:test';
import type { Profile, ProgrammeRow } from '../contracts';
import { fieldsFromCareers } from './fields';
import { overallOf, sanitizeWhyFits, templateWhyFits } from './score';

const profile: Profile = {
  name: 'Ana',
  primaryLang: 'es',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
};

const row: ProgrammeRow = {
  source: 'daad',
  sourceKey: 'd1',
  sourceUrl: 'https://example.org/d1',
  title: 'BSc Computer Science',
  university: { name: 'TU Berlin' },
  countryCode: 'DE',
  city: 'Berlin',
  fields: ['Computer Science'],
  languages: ['en'],
  durationMonths: 36,
  tuition: { amount: 1500, currency: 'EUR', period: 'semester', asShown: '1.500 EUR' },
  fetchedAt: '2026-11-30T00:00:00.000Z',
};

describe('fieldsFromCareers', () => {
  it('maps real career titles to broad English fields', async () => {
    expect(await fieldsFromCareers(['Computer Science'])).toEqual(['Computer Science']);
    expect(await fieldsFromCareers(['Registered Nurse'])).toEqual(['Nursing']);
    expect(await fieldsFromCareers(['Lawyer'])).toEqual(['Law']);
    expect(await fieldsFromCareers(['Graphic Designer'])).toEqual(['Design']);
  });

  it('dedupes and caps the fields', async () => {
    const fields = await fieldsFromCareers(['Software Engineer', 'Registered Nurse', 'Lawyer', 'Teacher']);
    expect(new Set(fields).size).toBe(fields.length);
    expect(fields.length).toBeLessThanOrEqual(3);
  });
});

describe('templateWhyFits', () => {
  it('names the real language level, the row field and its tuition', () => {
    const why = templateWhyFits(profile, row, false);
    expect(why).toContain('Computer Science programme');
    expect(why).toContain('Taught in English (your C1)');
    expect(why).toContain('1,500');
  });

  it('says tuition-free only when it is free for this student', () => {
    expect(templateWhyFits(profile, row, true)).toContain('Tuition-free for you');
    expect(templateWhyFits(profile, { ...row, tuition: undefined }, null)).toContain('Tuition not published');
  });
});

describe('sanitizeWhyFits', () => {
  it('keeps a line whose numbers exist in the row', () => {
    expect(sanitizeWhyFits('Taught in English, tuition 1500 EUR a semester', profile, row, false)).not.toBeNull();
  });

  it('accepts numbers derived from the row (years from months, a year from a semester)', () => {
    const line = 'A 3-year programme at about 3,000 EUR a year, taught in English';
    expect(sanitizeWhyFits(line, profile, row, false)).toBe(line);
  });

  it('rejects an invented number', () => {
    expect(sanitizeWhyFits('Ranked 7th in Germany for you', profile, row, false)).toBe(null);
  });

  it('rejects a free claim when it is not known free', () => {
    expect(sanitizeWhyFits('Tuition-free for you', profile, row, false)).toBe(null);
    expect(sanitizeWhyFits('Tuition-free for you', profile, row, null)).toBe(null);
    expect(sanitizeWhyFits('Tuition-free for you', { ...profile }, { ...row, tuition: undefined }, true)).not.toBeNull();
  });
});

describe('overallOf', () => {
  it('stays within 0 and 1 and rewards a free cost', () => {
    const paid = overallOf({ career: 1, language: 1, cost: 0 }, false);
    const free = overallOf({ career: 1, language: 1, cost: 1 }, true);
    expect(paid).toBeGreaterThanOrEqual(0);
    expect(free).toBeLessThanOrEqual(1);
    expect(free).toBeGreaterThan(paid);
  });
});
