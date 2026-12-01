import { describe, expect, it } from 'bun:test';
import { careerFactsForTitle, CONFIDENT_CAREER_MATCH } from './careers';

describe('careerFactsForTitle', () => {
  it('attaches table facts to a title the table matches confidently', async () => {
    const facts = await careerFactsForTitle('Software engineer', 'en');
    expect(facts).not.toBeNull();
    expect(facts?.occupation.onet).toBeDefined();
    expect(facts?.occupation.label).toMatch(/software/i);
    expect(facts?.tasks.length).toBeGreaterThan(0);
    expect(facts?.sourceUrl).toMatch(/^https:\/\/www\.onetonline\.org\//);
  });

  it('returns null for a title the table does not know', async () => {
    expect(await careerFactsForTitle('Quantum basket weaver', 'en')).toBeNull();
    expect(await careerFactsForTitle('Professional napper', 'en')).toBeNull();
  });

  it('returns null when the best match is only a loose overlap', async () => {
    // "Support technician" shares one word with a row (commercial divers) at
    // 0.765, below the confident threshold, so no facts are borrowed.
    const facts = await careerFactsForTitle('Support technician', 'en');
    expect(facts).toBeNull();
    expect(CONFIDENT_CAREER_MATCH).toBe(0.9);
  });

  it('labels the facts in the student UI language', async () => {
    const facts = await careerFactsForTitle('Registered Nurse', 'es');
    expect(facts?.occupation.label).toMatch(/enfermer/i);
    expect(facts?.tasks.length).toBeGreaterThan(0);
  });
});
