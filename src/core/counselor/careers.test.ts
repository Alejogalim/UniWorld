import { describe, expect, it } from 'bun:test';
import type { CareerIdea } from '../contracts';
import { sortByOverall, toCareerIdea, weightedFit } from './careers';

const scores = { passions: 9, strengths: 5, goals: 7, earning: 3 };

describe('weightedFit', () => {
  it('scales each dimension to 0–100 and weights the overall by the sliders', () => {
    const balanced = weightedFit(scores, { passions: 5, strengths: 5, goals: 5, earning: 5 });
    expect(balanced.fitBreakdown).toEqual({ passions: 90, strengths: 50, goals: 70, earning: 30 });
    expect(balanced.overall).toBe(60);

    // Caring only about earning must not reward a low-earning idea.
    const earning = weightedFit(scores, { passions: 0, strengths: 0, goals: 0, earning: 10 });
    expect(earning.overall).toBe(30);
    const passions = weightedFit(scores, { passions: 10, strengths: 0, goals: 0, earning: 0 });
    expect(passions.overall).toBe(90);
  });

  it('never divides by zero when every slider is at the bottom', () => {
    expect(weightedFit(scores, { passions: 0, strengths: 0, goals: 0, earning: 0 }).overall).toBe(0);
  });
});

describe('toCareerIdea', () => {
  const ai = {
    title: '  Game designer ',
    summary: 'Designs how games play.',
    whyYou: 'You said you lose track of time building levels.',
    kind: 'fit' as const,
    nextSteps: [' Ask your art teacher ', ''],
    fieldOfStudy: 'Game Design',
    degreeKeywords: ['Game Design', ' Interaction Design '],
    scores,
  };

  it('trims the model text, keeps the kind and computes the fit in code', () => {
    const idea = toCareerIdea(ai, { passions: 6, strengths: 4, goals: 5, earning: 5 }, 2);
    expect(idea.title).toBe('Game designer');
    expect(idea.kind).toBe('fit');
    expect(idea.batch).toBe(2);
    expect(idea.nextSteps).toEqual(['Ask your art teacher']);
    expect(idea.degreeKeywords).toEqual(['Game Design', 'Interaction Design']);
    expect(idea.overall).toBe(62);
    expect(idea.facts).toBeNull();
  });
});

describe('sortByOverall', () => {
  it('orders the cards by the weighted fit the student controls', () => {
    const base: Omit<CareerIdea, 'id' | 'title' | 'overall'> = {
      summary: '',
      whyYou: '',
      kind: 'fit',
      facts: null,
      nextSteps: [],
      fieldOfStudy: '',
      degreeKeywords: [],
      fitBreakdown: {},
      batch: 1,
      saved: false,
    };
    const cards: CareerIdea[] = [
      { ...base, id: '1', title: 'low', overall: 40 },
      { ...base, id: '2', title: 'high', overall: 90 },
      { ...base, id: '3', title: 'mid', overall: 60 },
    ];
    expect(sortByOverall(cards).map((card) => card.title)).toEqual(['high', 'mid', 'low']);
  });
});
