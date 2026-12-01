import { describe, expect, it } from 'bun:test';
import type { Profile } from '../contracts';
import { evaluateCountryRules, evaluateGermany } from './index';

function student(overrides: Partial<Profile> = {}): Profile {
  return {
    name: 'Ana',
    primaryLang: 'es',
    uiLang: 'es',
    languages: [],
    program: 'IB',
    ...overrides,
  };
}

const COLOMBIAN_DIPLOMA = {
  kind: 'NATIONAL' as const,
  country: 'CO',
  name: 'Título de Bachiller Académico',
};

const IB_SUBJECTS = [
  { name: 'English A: Literature', level: 'HL' as const, score: 5 },
  { name: 'Spanish B', level: 'SL' as const, score: 5 },
  { name: 'Mathematics: Analysis and Approaches', level: 'HL' as const, score: 6 },
  { name: 'Biology', level: 'HL' as const, score: 5 },
  { name: 'History', level: 'SL' as const, score: 5 },
  { name: 'Economics', level: 'SL' as const, score: 5 },
];

describe('German fees', () => {
  it('marks non-EU students as international and keeps public tuition at €0 outside Baden-Württemberg', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }));
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'EUR', period: 'semester' });
    expect(result.feeStatus.reason).toContain('semester contribution');
  });

  it('charges €1,500 per semester to non-EU students at a Baden-Württemberg public HEI', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }), {
      region: 'Baden-Württemberg',
      institution: 'public',
    });
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toEqual({ amount: 1500, currency: 'EUR', period: 'semester' });
  });

  it('gives Spanish nationals the EU fee status and no visa', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['ES'],
        diploma: { kind: 'NATIONAL', country: 'ES', name: 'Título de Bachiller' },
      }),
    );
    expect(result.feeStatus.value).toBe('eu');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'EUR', period: 'semester' });
    expect(result.visa.value.required).toBe(false);
    // The contribution sentence starts a new sentence, never a lowercase clause.
    expect(result.feeStatus.reason).toContain('conditions. A semester contribution of €70–430');
  });

  it('gives German nationals home status and no visa', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['DE'],
        diploma: { kind: 'NATIONAL', country: 'DE', name: 'Abitur' },
      }),
    );
    expect(result.feeStatus.value).toBe('home');
    expect(result.defaultFee.value).toEqual({ amount: 0, currency: 'EUR', period: 'semester' });
    expect(result.visa.value.required).toBe(false);
    expect(result.recognition.value).toBe('direct');
  });

  it('leaves fees unknown and asks for nationality when the profile has none', () => {
    const result = evaluateGermany(student({ diploma: COLOMBIAN_DIPLOMA }));
    expect(result.feeStatus.value).toBe('unknown');
    expect(result.feeStatus.needs).toContain('nationalities');
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.needs).toContain('nationalities');
    expect(result.visa.value.required).toBeNull();
    expect(result.visa.needs).toContain('nationalities');
  });

  it('does not invent a fee for private HEIs', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }), {
      institution: 'private',
    });
    expect(result.feeStatus.value).toBe('international');
    expect(result.defaultFee.value).toBeNull();
  });
});

describe('German recognition', () => {
  it('sends a Colombian Bachiller school leaver to the foundation year', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }));
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('Studienkolleg');
  });

  it('still sends a Colombian with Saber 11 but no university year to the foundation year', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        diploma: {
          ...COLOMBIAN_DIPLOMA,
          nationalExam: { name: 'Saber 11', value: 312 },
        },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('Saber 11');
    expect(result.recognition.reason).not.toMatch(/threshold \d+ on this scale/);
    expect(result.recognition.needs).toContain('universityYearsCompleted');
  });

  it('reads the Saber 11 threshold from the anabin condition text', () => {
    const low = evaluateGermany(
      student({
        nationalities: ['CO'],
        universityYearsCompleted: 1,
        diploma: {
          ...COLOMBIAN_DIPLOMA,
          examYear: 2016,
          nationalExam: { name: 'Saber 11', value: 10 },
        },
      }),
    );
    expect(low.recognition.value).toBe('foundation_year');
    expect(low.recognition.reason).toContain('200');

    const oldScale = evaluateGermany(
      student({
        nationalities: ['CO'],
        universityYearsCompleted: 1,
        diploma: {
          ...COLOMBIAN_DIPLOMA,
          examYear: 2013,
          nationalExam: { name: 'Saber 11', value: 45 },
        },
      }),
    );
    expect(oldScale.recognition.value).toBe('subject_restricted');
    expect(oldScale.recognition.reason).toContain('40');
  });

  it('asks for the Saber 11 record when the one-year rule has no score', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        universityYearsCompleted: 1,
        diploma: COLOMBIAN_DIPLOMA,
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.needs).toContain('diploma');
  });

  it('gives a Colombian after one completed university year subject-restricted access', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        universityYearsCompleted: 1,
        diploma: {
          ...COLOMBIAN_DIPLOMA,
          nationalExam: { name: 'Saber 11', value: 312 },
        },
      }),
    );
    expect(result.recognition.value).toBe('subject_restricted');
  });

  it('gives direct access to a US HSD plus two completed college years (USA-BV02)', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['US'],
        program: 'US',
        universityYearsCompleted: 2,
        diploma: { kind: 'US_HSD', country: 'US' },
      }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('USA-BV02');
    expect(result.recognition.reason).toContain('five general subjects');
  });

  it('cites USA-BV09 for an Associate degree holder', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['US'],
        program: 'US',
        universityYearsCompleted: 2,
        priorDegree: true,
        diploma: { kind: 'US_HSD', country: 'US' },
      }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('USA-BV09');
  });

  it('treats a US High School Diploma alone as foundation year', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['US'],
        program: 'US',
        diploma: { kind: 'US_HSD', country: 'US' },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
  });

  it('grants subject-restricted access for a US HSD plus four qualifying APs', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['US'],
        program: 'AP',
        diploma: { kind: 'AP', country: 'US' },
        grades: {
          ap: {
            exams: [
              { name: 'AP Calculus BC', score: 4 },
              { name: 'AP Biology', score: 4 },
              { name: 'AP Spanish Language and Culture', score: 4 },
              { name: 'AP World History', score: 3 },
            ],
          },
        },
      }),
    );
    expect(result.recognition.value).toBe('subject_restricted');
    expect(result.recognition.reason).toContain('USA-BV07');
  });

  it('keeps a US HSD at foundation year when the AP set is incomplete', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['US'],
        program: 'AP',
        diploma: { kind: 'AP', country: 'US' },
        grades: { ap: { exams: [{ name: 'AP Calculus BC', score: 4 }] } },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
  });

  it('accepts a full IB diploma with HL mathematics as direct access', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects: IB_SUBJECTS } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('KMK');
  });

  it('makes maths SL with an HL science subject-restricted from 2021 on', () => {
    const subjects = IB_SUBJECTS.map((subject) =>
      subject.name.startsWith('Mathematics')
        ? { ...subject, level: 'SL' as const }
        : subject.name === 'History'
          ? { ...subject, level: 'HL' as const }
          : subject,
    );
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('subject_restricted');
  });

  it('sends an IB diploma without a natural science to the foundation year', () => {
    const subjects = [
      { name: 'English A: Literature', level: 'HL' as const, score: 5 },
      { name: 'Spanish B', level: 'SL' as const, score: 5 },
      { name: 'Mathematics: Analysis and Approaches', level: 'HL' as const, score: 6 },
      { name: 'History', level: 'HL' as const, score: 5 },
      { name: 'Economics', level: 'SL' as const, score: 5 },
      { name: 'Visual Arts', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('natural science');
  });

  it('rejects two Language B Standard Level subjects (needs Language A or B HL)', () => {
    const subjects = [
      { name: 'English B', level: 'SL' as const, score: 5 },
      { name: 'Spanish B', level: 'SL' as const, score: 5 },
      { name: 'Mathematics: Analysis and Approaches', level: 'HL' as const, score: 6 },
      { name: 'Biology', level: 'HL' as const, score: 5 },
      { name: 'History', level: 'HL' as const, score: 5 },
      { name: 'Economics', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('advanced language');
  });

  it('asks for the subjects again when a subject name cannot be read', () => {
    const subjects = [
      { name: 'English A: Literature', level: 'HL' as const, score: 5 },
      { name: 'Dutch B', level: 'SL' as const, score: 5 },
      { name: 'Mathematics: Analysis and Approaches', level: 'HL' as const, score: 6 },
      { name: 'Biology', level: 'HL' as const, score: 5 },
      // Not an IB title the rules can place in a group.
      { name: 'Social Studies', level: 'SL' as const, score: 5 },
      { name: 'Visual Arts', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    // A missing group is not proof while a name is unreadable: ask, don't fail.
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('subjects');
    expect(result.recognition.reason).toContain('Social Studies');
  });

  it('reads any language name and the IB business title as a social science', () => {
    const subjects = [
      { name: 'Dutch B', level: 'HL' as const, score: 5 },
      { name: 'English A: Literature', level: 'SL' as const, score: 5 },
      { name: 'Mathematics: Analysis and Approaches', level: 'HL' as const, score: 6 },
      { name: 'Physics', level: 'HL' as const, score: 5 },
      { name: 'Business Management', level: 'SL' as const, score: 5 },
      { name: 'Visual Arts', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
  });

  it('reads Spanish IB titles as their KMK subject groups', () => {
    const subjects = [
      { name: 'Español A: Literatura', level: 'HL' as const, score: 5 },
      { name: 'Inglés B', level: 'SL' as const, score: 5 },
      { name: 'Matemáticas: Análisis y Enfoques', level: 'HL' as const, score: 6 },
      { name: 'Biología', level: 'HL' as const, score: 5 },
      { name: 'Historia', level: 'SL' as const, score: 5 },
      { name: 'Artes Visuales', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('KMK');
  });

  it('counts Spanish individuals-and-societies titles as the social science', () => {
    const subjects = [
      { name: 'Español A: Lengua y Literatura', level: 'HL' as const, score: 5 },
      { name: 'Inglés B', level: 'SL' as const, score: 5 },
      { name: 'Matemáticas: Aplicaciones e Interpretación', level: 'HL' as const, score: 6 },
      { name: 'Química', level: 'HL' as const, score: 5 },
      { name: 'Antropología Social y Cultural', level: 'SL' as const, score: 5 },
      { name: 'Gestión Empresarial', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
  });

  it('reads German IB titles as their KMK subject groups', () => {
    const subjects = [
      { name: 'Deutsch A: Literatur', level: 'HL' as const, score: 5 },
      { name: 'Englisch B', level: 'SL' as const, score: 5 },
      { name: 'Mathematik: Analysis und Ansätze', level: 'HL' as const, score: 6 },
      { name: 'Biologie', level: 'HL' as const, score: 5 },
      { name: 'Geschichte', level: 'SL' as const, score: 5 },
      { name: 'Musik', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
    expect(result.recognition.reason).toContain('KMK');
  });

  it('counts German social-science and advanced-language titles', () => {
    const subjects = [
      { name: 'Deutsch A: Literatur', level: 'SL' as const, score: 5 },
      { name: 'Englisch B', level: 'HL' as const, score: 5 },
      { name: 'Mathematik: Analysis und Ansätze', level: 'HL' as const, score: 6 },
      { name: 'Physik', level: 'HL' as const, score: 5 },
      { name: 'Wirtschaft', level: 'SL' as const, score: 5 },
      { name: 'Bildende Kunst', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
  });

  it('still asks when a Spanish title is not an IB subject name', () => {
    const subjects = [
      { name: 'Español A: Literatura', level: 'HL' as const, score: 5 },
      { name: 'Inglés B', level: 'SL' as const, score: 5 },
      { name: 'Matemáticas: Análisis y Enfoques', level: 'HL' as const, score: 6 },
      { name: 'Biología', level: 'HL' as const, score: 5 },
      { name: 'Ciencias Sociales', level: 'SL' as const, score: 5 },
      { name: 'Música', level: 'SL' as const, score: 5 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('subjects');
    expect(result.recognition.reason).toContain('Ciencias Sociales');
  });

  it('asks for IB subjects when grades are missing', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
      }),
    );
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('subjects');
  });

  it('compensates a Standard Level grade 3 with a Higher Level grade 5 (KMK §1d)', () => {
    const subjects = [
      { name: 'English A: Literature', level: 'HL' as const, score: 5 },
      { name: 'Spanish B', level: 'SL' as const, score: 3 },
      { name: 'Mathematics: Analysis and Approaches', level: 'HL' as const, score: 6 },
      { name: 'Biology', level: 'HL' as const, score: 5 },
      { name: 'History', level: 'SL' as const, score: 4 },
      { name: 'Economics', level: 'SL' as const, score: 4 },
    ];
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        program: 'IB',
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects } },
      }),
    );
    expect(result.recognition.value).toBe('direct');
  });

  it('treats an anabin FFSP case (subject-oriented Studienkolleg) as a foundation year', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['EC'],
        diploma: { kind: 'NATIONAL', country: 'EC', name: 'Titulo de Bachiller Tecnico Industrial' },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).not.toContain('KZG');
  });

  it('asks for the diploma when it is missing', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'] }));
    expect(result.recognition.value).toBe('unknown');
    expect(result.recognition.needs).toContain('diploma');
  });

  it('recognises a German Abitur directly', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['DE'],
        diploma: { kind: 'NATIONAL', country: 'DE', name: 'Abitur' },
      }),
    );
    expect(result.recognition.value).toBe('direct');
  });
});

describe('anabin case requirements', () => {
  const INDIA_DIPLOMA = {
    kind: 'NATIONAL' as const,
    country: 'IN',
    name: 'Sekundarschulabschlusszeugnis - nach 12 Klassen -',
  };

  it('falls back to the Indian Studienkolleg case and names the JEE as the unlock', () => {
    const result = evaluateGermany(
      student({ nationalities: ['IN'], diploma: INDIA_DIPLOMA }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('IND-BV01');
    expect(result.recognition.reason).toContain('JEE');
    expect(result.recognition.needs).toContain('diploma');
  });

  it('takes the Indian JEE case when the diploma records the exam', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['IN'],
        diploma: {
          ...INDIA_DIPLOMA,
          nationalExam: { name: 'JEE Main and Advanced', value: 250 },
        },
      }),
    );
    expect(result.recognition.value).toBe('subject_restricted');
    expect(result.recognition.reason).toContain('IND-BV02');
  });

  it('does not claim Spanish direct access without the PAU/EvAU', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['ES'],
        diploma: { kind: 'NATIONAL', country: 'ES', name: 'Título de Bachiller' },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('PAU');
    expect(result.recognition.needs).toContain('diploma');
  });

  it('gives Spanish direct access when the PAU is recorded', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['ES'],
        diploma: {
          kind: 'NATIONAL',
          country: 'ES',
          name: 'Título de Bachiller',
          nationalExam: { name: 'Pruebas de Acceso a la Universidad (PAU)', value: 9 },
        },
      }),
    );
    expect(result.recognition.value).toBe('direct');
  });

  it('cites CHN-BV16 for a Chinese leaver and never a Studienbescheinigung case', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CN'],
        diploma: {
          kind: 'NATIONAL',
          country: 'CN',
          name: 'Abschlusszeugnis der oberen Mittelschule nach 12 Schuljahren',
          nationalExam: { name: 'Gaokao', value: 65 },
        },
      }),
    );
    expect(result.recognition.value).toBe('foundation_year');
    expect(result.recognition.reason).toContain('CHN-BV16');
    expect(result.recognition.reason).not.toContain('Studienbescheinigung');
  });

  it('picks China CHN-BV16 (any recognised HEI) after one year, never the key/211 case', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CN'],
        universityYearsCompleted: 1,
        diploma: {
          kind: 'NATIONAL',
          country: 'CN',
          name: 'Abschlusszeugnis der oberen Mittelschule nach 12 Schuljahren',
          nationalExam: { name: 'Gaokao', value: 65 },
        },
      }),
    );
    expect(result.recognition.value).toBe('subject_restricted');
    expect(result.recognition.reason).toContain('CHN-BV16');
    expect(result.recognition.reason).not.toContain('CHN-BV09');
  });
});

describe('German routes, deadlines and visa', () => {
  it('generates the national windows for the upcoming intake', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }), {
      today: '2026-11-30',
    });
    const uniAssist = result.routes.find((route) => route.name === 'uni-assist');
    expect(uniAssist?.deadlines).toEqual([
      { intake: '2027-spring', label: 'uni-assist: summer semester', date: '2027-01-15' },
      { intake: '2027-autumn', label: 'uni-assist: winter semester', date: '2027-07-15' },
    ]);
    const hochschulstart = result.routes.find((route) => route.name.startsWith('Hochschulstart'));
    expect(hochschulstart?.deadlines).toEqual([
      {
        intake: '2027-autumn',
        label: 'Hochschulstart: winter semester',
        date: '2027-07-15',
      },
    ]);
  });

  it('uses profile.intakeYear when it is set', () => {
    const result = evaluateGermany(
      student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA, intakeYear: 2028 }),
      { today: '2026-11-30' },
    );
    expect(result.routes[0].deadlines.map((deadline) => deadline.date)).toEqual([
      '2028-01-15',
      '2028-07-15',
    ]);
  });

  it('falls back to the current date when ctx.today is not a date', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }), {
      today: '2026-13-40',
    });
    const uniAssist = result.routes.find((route) => route.name === 'uni-assist');
    expect(uniAssist?.deadlines.length).toBeGreaterThan(0);
    for (const deadline of uniAssist?.deadlines ?? []) {
      expect(deadline.date).toMatch(/^\d{4}-(01-15|07-15)$/);
    }
  });

  it('requires a visa and €11,904 funds proof for non-EU students', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }));
    expect(result.visa.value.required).toBe(true);
    expect(result.visa.value.fundsProof).toEqual({ amount: 11904, currency: 'EUR', period: 'year' });
    expect(result.visa.reason).toContain('§16b');
    expect(result.visa.reason).toContain('992');
  });

  it('keeps the language floor programme-specific', () => {
    const result = evaluateGermany(student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA }));
    expect(result.languageFloor.value).toBeNull();
    expect(result.languageFloor.reason.length).toBeGreaterThan(20);
    expect(result.languageFloor.citation).not.toBeNull();
  });
});

describe('verdict citations', () => {
  it('gives every verdict a citation', () => {
    const result = evaluateGermany(
      student({
        nationalities: ['CO'],
        diploma: { kind: 'IB', country: 'CO', examYear: 2026 },
        grades: { ib: { subjects: IB_SUBJECTS } },
      }),
    );
    for (const verdict of [
      result.feeStatus,
      result.defaultFee,
      result.recognition,
      result.visa,
      result.languageFloor,
    ]) {
      expect(verdict.citation).not.toBeNull();
      expect(verdict.citation?.url).toMatch(/^https:\/\//);
      expect(verdict.citation?.effectiveYear).toBeGreaterThanOrEqual(2022);
      expect(verdict.reason.length).toBeGreaterThan(10);
    }
  });

  it('keeps an explicit null with a reason when a value is unsettled', () => {
    const result = evaluateGermany(student({ diploma: COLOMBIAN_DIPLOMA }));
    expect(result.defaultFee.value).toBeNull();
    expect(result.defaultFee.reason.length).toBeGreaterThan(10);
    expect(result.defaultFee.citation).not.toBeNull();
  });
});

describe('evaluateCountryRules', () => {
  it('dispatches Germany and returns null for countries without rules', () => {
    const profile = student({ nationalities: ['CO'], diploma: COLOMBIAN_DIPLOMA });
    expect(evaluateCountryRules('DE', profile)).not.toBeNull();
    expect(evaluateCountryRules('de', profile)?.country).toBe('DE');
    expect(evaluateCountryRules('JP', profile)).toBeNull();
  });

  it('reports the snapshot year', () => {
    const result = evaluateCountryRules('DE', student({}));
    expect(result?.effectiveYear).toBe(2026);
  });
});
