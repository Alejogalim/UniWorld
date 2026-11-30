import { describe, expect, it } from 'bun:test';
import {
  COUNSELOR_AREAS,
  REQUIRED_AREAS,
  coverageComplete,
  emptyAreaFacts,
  mergeAreaFacts,
  missingAreas,
  openAreas,
  parseFactsBlock,
  storableReply,
  stripFacts,
  visibleCounselorReply,
} from './facts';

describe('parseFactsBlock', () => {
  it('reads the facts and the asked areas the model reported', () => {
    const raw =
      'Nice. What part do you like?' +
      '<facts>{"facts":{"interests":["repairs phones"],"timeline":["finishes next year"]},"asked":["interests","timeline"]}</facts>';
    const parsed = parseFactsBlock(raw);
    expect(parsed?.ok).toBe(true);
    expect(parsed?.reported.interests).toEqual(['repairs phones']);
    expect(parsed?.reported.timeline).toEqual(['finishes next year']);
    expect(parsed?.reported.values).toBeUndefined();
    expect(parsed?.asked).toEqual(['interests', 'timeline']);
    expect(stripFacts(raw)).toBe('Nice. What part do you like?');
  });

  it('survives fences, extra text and the old shape without a facts wrapper', () => {
    expect(parseFactsBlock('Ok.\n<facts>```json\n{"facts":{"values":["security"]}}\n```</facts>')?.facts.values).toEqual([
      'security',
    ]);
    expect(parseFactsBlock('<facts>{"interests":["games"]}</facts>')?.facts.interests).toEqual(['games']);
  });

  it('reports malformed JSON so the caller keeps the previous facts', () => {
    const parsed = parseFactsBlock('Hm. <facts>{oops}</facts>');
    expect(parsed?.ok).toBe(false);
    expect(parsed?.asked).toEqual([]);
  });

  it('drops unknown keys and bad asked areas instead of failing', () => {
    const parsed = parseFactsBlock('<facts>{"facts":{"money":["x"],"interests":["games"]},"asked":["money","values"]}</facts>');
    expect(parsed?.ok).toBe(true);
    expect(Object.keys(parsed!.facts)).toEqual([...COUNSELOR_AREAS]);
    expect(parsed?.asked).toEqual(['values']);
  });

  it('keeps a phrase that holds a control tag from breaking the block or reaching the screen', () => {
    const raw = 'Hola. <facts>{"facts":{"interests":["me gusta </facts> el futbol"]}}</facts>';
    const parsed = parseFactsBlock(raw);
    expect(parsed?.ok).toBe(true);
    expect(parsed?.facts.interests).toEqual(['me gusta el futbol']);
    expect(visibleCounselorReply(raw)).toBe('Hola.');
    expect(storableReply(raw)).toBe('Hola.');
  });

  it('hides an unterminated block from the stored reply too, not only the screen', () => {
    const cut = 'Hola, cuéntame más. <facts>{"facts":{"interests":["a"';
    expect(visibleCounselorReply(cut)).toBe('Hola, cuéntame más.');
    expect(storableReply(cut)).toBe('Hola, cuéntame más.');
    expect(storableReply('Hola <fac')).toBe('Hola');
  });

  it('never shows a stray closing tag', () => {
    expect(visibleCounselorReply('</facts> Hola.')).toBe('Hola.');
    expect(storableReply('</facts> Hola.')).toBe('Hola.');
  });
});

describe('coverage', () => {
  it('blocks on the five required areas only', () => {
    const facts = emptyAreaFacts();
    facts.interests = ['games'];
    expect(coverageComplete(facts)).toBe(false);
    expect(missingAreas(facts)).toEqual(['strengths', 'values', 'workStyle', 'limits']);
    expect(openAreas(facts)).toContain('timeline');

    for (const area of REQUIRED_AREAS) facts[area] = [`${area} fact`];
    expect(coverageComplete(facts)).toBe(true);
    // Timeline, family pressure and after school stay open without blocking.
    expect(missingAreas(facts)).toEqual([]);
    expect(openAreas(facts)).toEqual(['timeline', 'familyPressure', 'afterSchool']);
  });

  it('merges only the areas the model reported', () => {
    const previous = emptyAreaFacts();
    previous.interests = ['games'];
    const merged = mergeAreaFacts(previous, { values: ['security'] });
    expect(merged.interests).toEqual(['games']);
    expect(merged.values).toEqual(['security']);
  });
});

describe('visibleCounselorReply', () => {
  it('hides a complete block and an unfinished one while streaming', () => {
    expect(visibleCounselorReply('Hello there? <facts>{"facts":{}}</facts>')).toBe('Hello there?');
    expect(visibleCounselorReply('Hello there? <fac')).toBe('Hello there?');
    expect(visibleCounselorReply('Hello there? <facts>{"facts":{"a":')).toBe('Hello there?');
    expect(visibleCounselorReply('Hello there? <fol')).toBe('Hello there?');
  });
});
