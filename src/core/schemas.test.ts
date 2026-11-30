import { describe, expect, it } from 'bun:test';
import {
  careerIdeasSchema,
  fieldDerivationSchema,
  programmeRankSchema,
  programmeRankWireSchema,
} from './schemas';

const career = (title: string) => ({
  title,
  summary: 'A summary long enough to pass validation.',
  whyYou: 'You said you enjoy solving problems and building things.',
  kind: 'fit',
  nextSteps: ['Talk to someone doing it'],
  fieldOfStudy: 'Computer Science',
  degreeKeywords: ['Computer Science'],
  scores: { passions: 8, strengths: 7, goals: 9, earning: 6 },
});

describe('careerIdeasSchema', () => {
  it('accepts 3 to 5 careers', () => {
    expect(
      careerIdeasSchema.safeParse({ careers: [career('Alpha'), career('Beta'), career('Gamma')] })
        .success,
    ).toBe(true);
  });

  it('accepts a single parsed card (the stream validates each object as it closes)', () => {
    expect(careerIdeasSchema.safeParse({ careers: [career('Alpha')] }).success).toBe(true);
  });

  it('rejects an idea without a kind, next steps or an English field', () => {
    const { kind: _kind, nextSteps: _nextSteps, fieldOfStudy: _field, ...bare } = career('Alpha');
    expect(careerIdeasSchema.safeParse({ careers: [bare] }).success).toBe(false);
  });

  it('rejects more than 5 careers', () => {
    const careers = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map(career);
    expect(careerIdeasSchema.safeParse({ careers }).success).toBe(false);
  });

  it('rejects scores outside 0-10', () => {
    const bad = career('Alpha');
    bad.scores.passions = 11;
    expect(
      careerIdeasSchema.safeParse({ careers: [bad, career('Beta'), career('Gamma')] }).success,
    ).toBe(false);
  });
});

describe('fieldDerivationSchema', () => {
  it('accepts fields with keywords', () => {
    expect(
      fieldDerivationSchema.safeParse({
        fieldOfStudy: ['Computer Science'],
        degreeKeywords: ['Computer Science', 'Software Engineering'],
      }).success,
    ).toBe(true);
  });

  it('coerces a lone string and requires at least one field', () => {
    expect(fieldDerivationSchema.safeParse({ fieldOfStudy: 'Nursing', degreeKeywords: [] }).success).toBe(true);
    expect(fieldDerivationSchema.safeParse({ fieldOfStudy: [], degreeKeywords: [] }).success).toBe(false);
  });
});

describe('programmeRankSchema', () => {
  it('accepts rows with an id, a career score and a line', () => {
    const parsed = programmeRankSchema.safeParse({
      items: [{ id: 'bachelorsportal:123', career: 0.8, whyFits: 'Taught in English (your C1)' }],
    });
    expect(parsed.success).toBe(true);
    expect(programmeRankWireSchema.safeParse({ items: [{ id: 'x', career: 0.2, whyFits: 'why not' }] }).success).toBe(true);
  });

  it('rejects a score above 1 and more than 60 items', () => {
    expect(
      programmeRankSchema.safeParse({ items: [{ id: 'x', career: 1.5, whyFits: 'why' }] }).success,
    ).toBe(false);
    const items = Array.from({ length: 61 }, (_, i) => ({ id: `x${i}`, career: 0.5, whyFits: 'why' }));
    expect(programmeRankSchema.safeParse({ items }).success).toBe(false);
  });
});
