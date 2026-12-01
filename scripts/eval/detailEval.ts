/**
 * Detail eligibility eval (plan W4.2): student profiles × programmes, offline.
 *
 * For every case the country rules are computed from the profile, then `computeVerdicts` is run
 * with a fixed clock. The case pins the exact verdict per item; the runner additionally ties each
 * fee/visa/recognition verdict back to the rule value it came from, so a rule or verdict change
 * that reaches the UI differently fails here. Unknown inputs must yield `needs_answer` (a question),
 * never `not_yet` (a refusal).
 */
import assert from 'node:assert/strict';
import type {
  CountryRulesResult,
  PersonalVerdict,
  ProfileField,
  Verdict,
} from '../../src/core/contracts';
import { computeVerdicts } from '../../src/core/detail/verdicts';
import { evaluateCountryRules } from '../../src/core/rules/index';
import { PROGRAMMES, PROFILES } from './fixtures/detail';

const NOW = Date.parse('2026-12-01T00:00:00.000Z');

/** Profiles that are missing answers on purpose: every question they get must be `needs_answer`. */
const UNKNOWN_INPUT_PROFILES = new Set<keyof typeof PROFILES>(['unknown', 'noNationality']);

interface ExpectedVerdict {
  verdict: Verdict;
  key?: string;
  needs?: ProfileField[];
}

interface Case {
  name: string;
  programme: keyof typeof PROGRAMMES;
  profile: keyof typeof PROFILES;
  /** Every non-deadline item the case produces, with its exact verdict. */
  expect: Partial<Record<PersonalVerdict['item'], ExpectedVerdict[]>>;
}

const RECOGNITION = {
  direct: { verdict: 'meets', key: 'programme.verdictText.recognition.direct' },
  foundation: { verdict: 'not_yet', key: 'programme.verdictText.recognition.foundationYear' },
  oneYear: { verdict: 'not_yet', key: 'programme.verdictText.recognition.oneYear' },
  unknown: { verdict: 'needs_answer', key: 'programme.verdictText.recognition.unknown' },
} satisfies Record<string, ExpectedVerdict>;

const FEES = (status: string): ExpectedVerdict => ({
  verdict: 'unknown',
  key: `programme.verdictText.fees.info.${status}`,
});

const VISA = {
  required: { verdict: 'unknown', key: 'programme.verdictText.visa.requiredFunds' },
  requiredOnly: { verdict: 'unknown', key: 'programme.verdictText.visa.required' },
  notRequired: { verdict: 'unknown', key: 'programme.verdictText.visa.notRequired' },
  need: { verdict: 'needs_answer', key: 'programme.verdictText.visa.need' },
} satisfies Record<string, ExpectedVerdict>;

const DE_IB = {
  recognition: [RECOGNITION.foundation],
  grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
  subjects: [{ verdict: 'needs_answer', key: 'programme.verdictText.subjects.check', needs: ['subjects'] }],
  language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
  fees: [FEES('international')],
  visa: [VISA.required],
} satisfies Case['expect'];

const CASES: Case[] = [
  { name: 'DE · IB 38 known subjects', programme: 'de', profile: 'ibKnown', expect: DE_IB },
  {
    name: 'DE · IB 33 below the published 36',
    programme: 'de',
    profile: 'ibBelow',
    expect: {
      ...DE_IB,
      grades: [{ verdict: 'not_yet', key: 'programme.verdictText.grades.notYet' }],
    },
  },
  {
    name: 'DE · IB without a predicted total',
    programme: 'de',
    profile: 'ibGradesMissing',
    expect: {
      ...DE_IB,
      recognition: [RECOGNITION.unknown],
      grades: [{ verdict: 'needs_answer', key: 'programme.verdictText.grades.need', needs: ['grades'] }],
      subjects: [{ verdict: 'needs_answer', key: 'programme.verdictText.subjects.need', needs: ['subjects'] }],
    },
  },
  {
    name: 'DE · IB without subjects',
    programme: 'de',
    profile: 'ibSubjectsMissing',
    expect: {
      ...DE_IB,
      recognition: [RECOGNITION.unknown],
      subjects: [{ verdict: 'needs_answer', key: 'programme.verdictText.subjects.need', needs: ['subjects'] }],
    },
  },
  {
    name: 'DE · IB without a language test',
    programme: 'de',
    profile: 'ibNoLanguageTest',
    expect: {
      ...DE_IB,
      language: [{ verdict: 'needs_answer', key: 'programme.verdictText.language.needTest', needs: ['languageTests'] }],
    },
  },
  {
    name: 'DE · Colombian Bachillerato',
    programme: 'de',
    profile: 'coNational',
    expect: {
      recognition: [RECOGNITION.foundation],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'DE · Mexican Bachillerato',
    programme: 'de',
    profile: 'mxNational',
    expect: {
      recognition: [RECOGNITION.foundation],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'DE · Vietnamese THPT needs a recognition decision',
    programme: 'de',
    profile: 'vnNational',
    expect: {
      recognition: [{ verdict: 'needs_answer', key: 'programme.verdictText.recognition.unknown', needs: ['diploma'] }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'DE · no nationality, residence or diploma asks, never refuses',
    programme: 'de',
    profile: 'unknown',
    expect: {
      recognition: [{ verdict: 'needs_answer', key: 'programme.verdictText.recognition.unknown', needs: ['diploma'] }],
      language: [{ verdict: 'needs_answer', key: 'programme.verdictText.language.needTest', needs: ['languageTests'] }],
      fees: [{ verdict: 'needs_answer', key: 'programme.verdictText.fees.need', needs: ['nationalities'] }],
      visa: [{ verdict: 'needs_answer', key: 'programme.verdictText.visa.need', needs: ['nationalities'] }],
    },
  },
  {
    name: 'GB · A-levels, four years in the UK',
    programme: 'gb',
    profile: 'aLevels',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('home')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'GB · A-levels, only two years in the UK',
    programme: 'gb',
    profile: 'aLevelsTwoYears',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'GB · IB from Colombia',
    programme: 'gb',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'GB · no nationality yet asks instead of guessing',
    programme: 'gb',
    profile: 'noNationality',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [{ verdict: 'needs_answer', key: 'programme.verdictText.fees.need', needs: ['nationalities', 'residence'] }],
      visa: [{ verdict: 'needs_answer', key: 'programme.verdictText.visa.need', needs: ['nationalities'] }],
    },
  },
  {
    name: 'IE · Irish national, twelve years in Ireland',
    programme: 'ie',
    profile: 'irishTwelveYears',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('exempt')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'IE · Irish national, only two years in Ireland',
    programme: 'ie',
    profile: 'irishTwoYears',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('eu')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'IE · Colombian national',
    programme: 'ie',
    profile: 'coNational',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.requiredOnly],
    },
  },
  {
    name: 'NL · IB from Colombia pays the institutional rate',
    programme: 'nl',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.direct],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'NL · German Abitur pays the statutory fee',
    programme: 'nl',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('statutory')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'NL · US High School Diploma without AP is not VWO',
    programme: 'nl',
    profile: 'usHsd',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.convertedMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'FR · Colombian national pays the differentiated rate',
    programme: 'fr',
    profile: 'coNational',
    expect: {
      recognition: [RECOGNITION.unknown],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'FR · German national pays the national rate',
    programme: 'fr',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.unknown],
      fees: [FEES('eu')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'ES · Colombian Bachillerato is direct recognition',
    programme: 'es',
    profile: 'coNational',
    expect: {
      recognition: [RECOGNITION.direct],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'ES · German national pays the EU rate',
    programme: 'es',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.direct],
      fees: [FEES('eu')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'IT · US AP needs one year of study',
    programme: 'it',
    profile: 'usAp',
    expect: {
      recognition: [RECOGNITION.oneYear],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'CA · IB 38 meets the 34-point requirement',
    programme: 'ca',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.direct],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'US · US High School Diploma',
    programme: 'us',
    profile: 'usHsd',
    expect: {
      recognition: [RECOGNITION.direct],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('home')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'US · AP diploma needs the admissions decision',
    programme: 'us',
    profile: 'usAp',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('home')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'AU · IB 38 meets the 31-point requirement',
    programme: 'au',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.direct],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'SE · IB 38 meets the 34-point requirement',
    programme: 'se',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.direct],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'FI · IB 38 meets the 30-point requirement',
    programme: 'fi',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.direct],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'AT · IB from Colombia pays the non-EU rate',
    programme: 'at',
    profile: 'ibKnown',
    expect: {
      recognition: [RECOGNITION.unknown],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.required],
    },
  },
  {
    name: 'AT · German national has the same fee status as Austrians',
    programme: 'at',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('eu')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'AT · no nationality asks for it before deciding the fee',
    programme: 'at',
    profile: 'noNationality',
    expect: {
      recognition: [RECOGNITION.unknown],
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [{ verdict: 'needs_answer', key: 'programme.verdictText.fees.need', needs: ['nationalities'] }],
      visa: [{ verdict: 'needs_answer', key: 'programme.verdictText.visa.need', needs: ['nationalities'] }],
    },
  },
  {
    name: 'AT · unknown profile asks, never refuses',
    programme: 'at',
    profile: 'unknown',
    expect: {
      recognition: [{ verdict: 'needs_answer', key: 'programme.verdictText.recognition.unknown', needs: ['diploma'] }],
      language: [{ verdict: 'needs_answer', key: 'programme.verdictText.language.needTest', needs: ['languageTests'] }],
      fees: [{ verdict: 'needs_answer', key: 'programme.verdictText.fees.need', needs: ['nationalities'] }],
      visa: [{ verdict: 'needs_answer', key: 'programme.verdictText.visa.need', needs: ['nationalities'] }],
    },
  },
  {
    name: 'CH · German national still pays the international rate',
    programme: 'ch',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('international')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'DK · German national pays the EU rate',
    programme: 'dk',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('eu')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'PL · German national pays the EU rate',
    programme: 'pl',
    profile: 'euGerman',
    expect: {
      recognition: [RECOGNITION.unknown],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
      fees: [FEES('eu')],
      visa: [VISA.notRequired],
    },
  },
  {
    name: 'JP · no CountryRules yet: no recognition, fee or visa claim',
    programme: 'jp',
    profile: 'ibKnown',
    expect: {
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
    },
  },
  {
    name: 'KR · no CountryRules yet: no recognition, fee or visa claim',
    programme: 'kr',
    profile: 'ibKnown',
    expect: {
      grades: [{ verdict: 'meets', key: 'programme.verdictText.grades.meets' }],
      language: [{ verdict: 'meets', key: 'programme.verdictText.language.sameMeets' }],
    },
  },
];

function expectedKeyForFee(rules: CountryRulesResult): ExpectedVerdict {
  const status = rules.feeStatus.value;
  return status === 'unknown'
    ? { verdict: 'needs_answer', key: 'programme.verdictText.fees.need' }
    : { verdict: 'unknown', key: `programme.verdictText.fees.info.${status}` };
}

function expectedKeyForVisa(rules: CountryRulesResult): ExpectedVerdict {
  const required = rules.visa.value.required;
  if (required === true) {
    return {
      verdict: 'unknown',
      key: rules.visa.value.fundsProof
        ? 'programme.verdictText.visa.requiredFunds'
        : 'programme.verdictText.visa.required',
    };
  }
  if (required === false) return { verdict: 'unknown', key: 'programme.verdictText.visa.notRequired' };
  return { verdict: 'needs_answer', key: 'programme.verdictText.visa.need' };
}

function expectedKeyForRecognition(rules: CountryRulesResult): ExpectedVerdict {
  const value = rules.recognition.value;
  if (value === 'direct') return { verdict: 'meets', key: 'programme.verdictText.recognition.direct' };
  if (value === 'subject_restricted') {
    return { verdict: 'needs_answer', key: 'programme.verdictText.recognition.subjectRestricted' };
  }
  if (value === 'foundation_year') {
    return { verdict: 'not_yet', key: 'programme.verdictText.recognition.foundationYear' };
  }
  if (value === 'one_year_study') return { verdict: 'not_yet', key: 'programme.verdictText.recognition.oneYear' };
  return { verdict: 'needs_answer', key: 'programme.verdictText.recognition.unknown' };
}

function assertMatches(name: string, actual: PersonalVerdict[], expected: ExpectedVerdict[]): void {
  assert.equal(actual.length, expected.length, `${name}: ${actual[0]?.item ?? 'item'} count`);
  for (const [index, entry] of actual.entries()) {
    const want = expected[index]!;
    const label = `${name} · ${entry.item}[${index}]`;
    assert.equal(entry.verdict, want.verdict, label);
    if (want.key) assert.equal(entry.key, want.key, label);
    if (want.needs) assert.deepEqual(entry.needs, want.needs, `${label} needs`);
    assert.ok(entry.text.length > 0, `${label} has text`);
    assert.ok(entry.key?.startsWith('programme.verdictText.'), `${label} has an i18n key`);
  }
}

function main(): void {
  const started = Date.now();
  let verdictCount = 0;
  let unknownInputs = 0;

  for (const testCase of CASES) {
    const programme = PROGRAMMES[testCase.programme];
    const profile = PROFILES[testCase.profile];
    const rules = evaluateCountryRules(programme.countryCode, profile);
    const verdicts = computeVerdicts(programme, rules, profile, NOW);
    verdictCount += verdicts.length;

    const byItem = new Map<PersonalVerdict['item'], PersonalVerdict[]>();
    for (const verdict of verdicts) {
      const list = byItem.get(verdict.item) ?? [];
      list.push(verdict);
      byItem.set(verdict.item, list);
    }
    // Deadlines are not rule-driven; every fixture deadline is in the future.
    for (const deadline of byItem.get('deadline') ?? []) {
      assert.equal(deadline.verdict, 'meets', `${testCase.name}: future deadline`);
    }
    byItem.delete('deadline');

    assert.deepEqual(
      [...byItem.keys()].sort(),
      Object.keys(testCase.expect).sort(),
      `${testCase.name}: the case lists every item it produces`,
    );
    for (const [item, expected] of Object.entries(testCase.expect)) {
      assertMatches(testCase.name, byItem.get(item as PersonalVerdict['item']) ?? [], expected ?? []);
    }

    // The verdict layer must keep agreeing with the rule value it copies.
    if (rules) {
      assertMatches(testCase.name, byItem.get('fees') ?? [], [expectedKeyForFee(rules)]);
      assertMatches(testCase.name, byItem.get('visa') ?? [], [expectedKeyForVisa(rules)]);
      assertMatches(testCase.name, byItem.get('recognition') ?? [], [expectedKeyForRecognition(rules)]);
    }

    // A student the profile cannot describe gets questions, never a refusal.
    if (UNKNOWN_INPUT_PROFILES.has(testCase.profile)) {
      assert.ok(verdicts.every((verdict) => verdict.verdict !== 'not_yet'), `${testCase.name}: no not_yet`);
      for (const verdict of verdicts) {
        if (verdict.verdict === 'needs_answer') {
          // Recognition can ask the university itself (no profile field settles it); every other
          // question must name the profile field the student can fill in.
          if (verdict.item !== 'recognition') {
            assert.ok(verdict.needs && verdict.needs.length > 0, `${testCase.name}: a question names what to ask`);
          }
          unknownInputs += 1;
        }
      }
    }
  }

  console.log(
    `detail eval: ${CASES.length} cases, ${verdictCount} verdicts ` +
      `(${unknownInputs} needs-answer verdicts on unknown input), ${Date.now() - started} ms`,
  );
}

main();
