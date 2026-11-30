import { describe, expect, it } from 'bun:test';
import { continentInLimits, countriesInLimits, scopeFromLimits } from './careerLimits';

describe('countriesInLimits', () => {
  it('finds the country in Spanish limit facts (the student’s reply language)', () => {
    expect(
      countriesInLimits(['No podemos pagar una universidad privada y tengo que quedarme en España.'], 'es'),
    ).toEqual(['ES']);
  });

  it('finds several countries and handles English facts', () => {
    expect(countriesInLimits(['I need to stay in Spain or Portugal.'], 'en')).toEqual(['ES', 'PT']);
  });

  it('ignores limits that name no country', () => {
    expect(countriesInLimits(['Money is tight, so it has to be cheap or free.'], 'en')).toEqual([]);
    expect(countriesInLimits([], 'es')).toEqual([]);
  });

  it('does not match a country name inside a longer word', () => {
    expect(countriesInLimits(['Quiero estudiar algo práctico y barato.'], 'es')).toEqual([]);
  });
});

describe('continentInLimits', () => {
  it('maps continents and regions named in the limits', () => {
    expect(continentInLimits(['Solo puedo estudiar en Europa.'])).toBe('Europe');
    expect(continentInLimits(['Me tengo que quedar en Latinoamérica.'])).toBe('South America');
    expect(continentInLimits(['Asia is the only option for me.'])).toBe('Asia');
    expect(continentInLimits(['Sólo puedo ir a África.'])).toBe('Africa');
  });

  it('returns null when no region is named', () => {
    expect(continentInLimits(['Tiene que ser barato.'])).toBeNull();
    expect(continentInLimits([])).toBeNull();
  });
});

describe('scopeFromLimits', () => {
  it('prefers named countries, then a continent, and keeps an explicit scope', () => {
    expect(scopeFromLimits(['Estudiar en Europa, quizá España.'], 'es', { kind: 'global' })).toEqual({
      kind: 'countries',
      codes: ['ES'],
    });
    expect(scopeFromLimits(['Solo Europa.'], 'es', { kind: 'global' })).toEqual({
      kind: 'continent',
      continent: 'Europe',
    });
    expect(scopeFromLimits(['Europa'], 'es', { kind: 'countries', codes: ['DE'] })).toEqual({
      kind: 'countries',
      codes: ['DE'],
    });
    expect(scopeFromLimits(['barato'], 'es', { kind: 'global' })).toEqual({ kind: 'global' });
  });
});
