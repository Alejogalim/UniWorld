import { describe, expect, it } from 'bun:test';
import {
  auBroadFields,
  daadSubjectGroups,
  fiKoulutusala,
  frKeywords,
  matchIscedf,
  matchIscedfFrench,
} from './iscedf';

describe('ISCED-F English matching', () => {
  it('maps the Finder\'s English phrases to a broad field', () => {
    expect(matchIscedf(['Computer Science'])).toEqual(['06']);
    expect(matchIscedf(['Medicine'])).toEqual(['09']);
    expect(matchIscedf(['Architecture'])).toEqual(['07']);
    expect(matchIscedf(['Business Administration'])).toEqual(['04']);
  });

  it('returns every field a multi-subject phrase touches, best score first', () => {
    const codes = matchIscedf(['Health Informatics']);
    expect(codes).toContain('06');
    expect(codes).toContain('09');
  });

  it('is deterministic for repeated and empty input', () => {
    expect(matchIscedf(['Computer Science', 'Computer Science'])).toEqual(['06']);
    expect(matchIscedf([])).toEqual([]);
    expect(matchIscedf(['Quantum Basket Weaving'])).toEqual([]);
  });
});

describe('ISCED-F French matching', () => {
  it('matches a Parcoursup mention', () => {
    expect(matchIscedfFrench('L1 - Informatique')).toEqual(['06']);
    expect(matchIscedfFrench('L1 - Droit')).toEqual(['04']);
    expect(matchIscedfFrench('BUT - Cybersécurité')).toEqual(['06']);
  });

  it('matches inflected forms at a word start only', () => {
    expect(matchIscedfFrench('Arts du spectacle')).toEqual(['02']);
    // "transport" is a Services keyword; "sport" must not fire inside it.
    expect(matchIscedfFrench('Transports et logistique').sort()).toEqual(['04', '10']);
  });

  it('matches accented text the register uses', () => {
    expect(matchIscedfFrench('L1 - Électronique, énergie électrique, automatique')).toContain('07');
  });
});

describe('ISCED-F per-source taxonomies', () => {
  it('gives CRICOS ASCED broad fields', () => {
    expect(auBroadFields(['06'])).toEqual(['02 - Information Technology']);
    expect(auBroadFields(['07'])).toContain('04 - Architecture and Building');
  });

  it('gives DAAD subject groups', () => {
    expect(daadSubjectGroups(['06'])).toEqual(['193']);
    expect(daadSubjectGroups(['04'])).toEqual(['380']);
    expect(daadSubjectGroups(['00'])).toEqual([]);
  });

  it('gives Studyinfo koulutusala koodiUris (the ISCED-F code itself)', () => {
    expect(fiKoulutusala(['01'])).toEqual(['kansallinenkoulutusluokitus2016koulutusalataso1_01']);
    expect(fiKoulutusala(['10'])).toEqual(['kansallinenkoulutusluokitus2016koulutusalataso1_10']);
  });

  it('gives Parcoursup French keywords, deduped and in table order', () => {
    const keywords = frKeywords(['06']);
    expect(keywords).toContain('informatique');
    expect(keywords).toContain('cybersecurite');
    expect(new Set(keywords).size).toBe(keywords.length);
    expect(frKeywords(['00', '00'])).toEqual(['pluridisciplinaire', 'humanites']);
  });
});
