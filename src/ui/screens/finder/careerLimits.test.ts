import { describe, expect, it } from 'bun:test';
import { countriesInLimits } from './careerLimits';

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
