import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Diploma, DiplomaKind, LanguageTest, LanguageTestKind, Profile, ProfileField } from '@/core/contracts';
import { Button } from '@/ui/components/ui/button';
import { Input, Select } from '@/ui/components/Input';
import { COUNTRY_CODES, countryName } from '@/ui/data/countries';
import type { DetailAnswerField } from '@/store/programmeDetail';

const DIPLOMA_KINDS: DiplomaKind[] = ['IB', 'AP', 'US_HSD', 'A_LEVELS', 'EUROPEAN_BAC', 'NATIONAL'];
const TEST_KINDS: LanguageTestKind[] = ['IELTS', 'TOEFL', 'DUOLINGO', 'PTE', 'CAMBRIDGE'];

/** "Math HL 6, Physics SL 5" → IB subject rows; unknown pieces are ignored. */
export function parseSubjects(text: string): { name: string; level: 'HL' | 'SL'; score: number }[] {
  const rows: { name: string; level: 'HL' | 'SL'; score: number }[] = [];
  for (const part of text.split(/[,;]/)) {
    const match = /^(.+?)\s+(HL|SL)\s*(\d)$/i.exec(part.trim());
    if (!match) continue;
    rows.push({
      name: match[1]!.trim(),
      level: match[2]!.toUpperCase() as 'HL' | 'SL',
      score: Number(match[3]),
    });
  }
  return rows;
}

interface InlineAnswerProps {
  field: ProfileField;
  profile: Profile;
  onSave(field: DetailAnswerField, storedValue: unknown, patch: Partial<Profile>): Promise<void>;
}

/**
 * The inline "one more answer" form (plan 44, layer 4): exactly one question,
 * saved to the profile, and the verdicts recompute on the spot with no network.
 */
export function InlineAnswer({ field, profile, onSave }: InlineAnswerProps) {
  const { t, i18n } = useTranslation('finder');
  const uiLang = i18n.resolvedLanguage ?? 'en';
  const [value, setValue] = useState('');
  const [kind, setKind] = useState<DiplomaKind>(profile.diploma?.kind ?? 'IB');
  const [country, setCountry] = useState(profile.diploma?.country ?? profile.residence ?? 'CO');
  const [testKind, setTestKind] = useState<LanguageTestKind>('IELTS');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  const save = async (storedValue: unknown, patch: Partial<Profile>, fieldName: DetailAnswerField) => {
    setSaving(true);
    try {
      await onSave(fieldName, storedValue, patch);
      setDone(true);
    } finally {
      setSaving(false);
    }
  };

  const numberValue = Number(value.replace(',', '.'));
  let control = null;
  let action: (() => Promise<void>) | null = null;

  if (field === 'nationalities') {
    control = (
      <Input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={t('programme.answer.nationalitiesPlaceholder')}
        aria-label={t('programme.answer.nationalities')}
      />
    );
    action = async () => {
      const codes = value
        .split(/[,\s]+/)
        .map((code) => code.trim().toUpperCase())
        .filter((code) => /^[A-Z]{2}$/.test(code));
      if (codes.length === 0) return;
      await save(codes, { nationalities: codes }, 'nationalities');
    };
  } else if (field === 'residence') {
    control = (
      <Select value={country} onChange={(event) => setCountry(event.target.value)} aria-label={t('programme.answer.residence')}>
        {COUNTRY_CODES.map((code) => (
          <option key={code} value={code}>
            {countryName(code, uiLang)}
          </option>
        ))}
      </Select>
    );
    action = () => save(country, { residence: country }, 'residence');
  } else if (field === 'residenceYears') {
    control = (
      <Input
        type="number"
        min={0}
        max={40}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label={t('programme.answer.residenceYears')}
      />
    );
    action = async () => {
      if (!Number.isFinite(numberValue) || numberValue < 0) return;
      await save(numberValue, { residenceYears: numberValue }, 'residenceYears');
    };
  } else if (field === 'diploma') {
    control = (
      <div className="flex flex-col gap-2 @min-[30rem]:flex-row">
        <Select value={kind} onChange={(event) => setKind(event.target.value as DiplomaKind)} aria-label={t('programme.answer.diplomaKind')}>
          {DIPLOMA_KINDS.map((option) => (
            <option key={option} value={option}>
              {t(`programme.diploma.${option}`)}
            </option>
          ))}
        </Select>
        <Select value={country} onChange={(event) => setCountry(event.target.value)} aria-label={t('programme.answer.diplomaCountry')}>
          {COUNTRY_CODES.map((code) => (
            <option key={code} value={code}>
              {countryName(code, uiLang)}
            </option>
          ))}
        </Select>
      </div>
    );
    action = async () => {
      const diploma: Diploma = { kind, country };
      await save(diploma, { diploma }, 'diploma');
    };
  } else if (field === 'subjects') {
    control = (
      <Input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={t('programme.answer.subjectsPlaceholder')}
        aria-label={t('programme.answer.subjects')}
      />
    );
    action = async () => {
      const subjects = parseSubjects(value);
      if (subjects.length === 0) return;
      const grades = { ...(profile.grades ?? {}), ib: { ...(profile.grades?.ib ?? {}), subjects } };
      await save(grades, { grades }, 'grades');
    };
  } else if (field === 'grades') {
    control = (
      <Input
        type="number"
        min={0}
        max={45}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label={t('programme.answer.grades')}
      />
    );
    action = async () => {
      if (!Number.isFinite(numberValue)) return;
      const grades = { ...(profile.grades ?? {}), ib: { ...(profile.grades?.ib ?? {}), predictedTotal: numberValue } };
      await save(grades, { grades }, 'grades');
    };
  } else if (field === 'languageTests') {
    control = (
      <div className="flex flex-col gap-2 @min-[30rem]:flex-row">
        <Select value={testKind} onChange={(event) => setTestKind(event.target.value as LanguageTestKind)} aria-label={t('programme.answer.testKind')}>
          {TEST_KINDS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </Select>
        <Input
          type="number"
          min={0}
          step="0.5"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-label={t('programme.answer.testScore')}
        />
      </div>
    );
    action = async () => {
      if (!Number.isFinite(numberValue)) return;
      const test: LanguageTest = { kind: testKind, lang: 'en', score: numberValue };
      const tests = [...(profile.languageTests ?? []).filter((entry) => entry.kind !== testKind), test];
      await save(tests, { languageTests: tests }, 'languageTests');
    };
  } else if (field === 'intakeYear') {
    control = (
      <Input
        type="number"
        min={2026}
        max={2032}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label={t('programme.answer.intakeYear')}
      />
    );
    action = async () => {
      if (!Number.isFinite(numberValue)) return;
      await save(numberValue, { intakeYear: numberValue }, 'intakeYear');
    };
  } else if (field === 'priorDegree') {
    control = (
      <Select value={value} onChange={(event) => setValue(event.target.value)} aria-label={t('programme.answer.priorDegree')}>
        <option value="">{t('programme.answer.choose')}</option>
        <option value="no">{t('programme.answer.no')}</option>
        <option value="yes">{t('programme.answer.yes')}</option>
      </Select>
    );
    action = async () => {
      if (value === '') return;
      const priorDegree = value === 'yes';
      await save(priorDegree, { priorDegree }, 'priorDegree');
    };
  } else if (field === 'universityYearsCompleted') {
    control = (
      <Input
        type="number"
        min={0}
        max={6}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label={t('programme.answer.universityYears')}
      />
    );
    action = async () => {
      if (!Number.isFinite(numberValue)) return;
      await save(numberValue, { universityYearsCompleted: numberValue }, 'universityYearsCompleted');
    };
  }

  if (!control || !action) return null;

  return (
    <form
      className="flex flex-col gap-2 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        void action?.();
      }}
    >
      <label className="text-sm leading-[1.55] text-chart-grey">{t(`programme.answer.${field}`)}</label>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-40 flex-1">{control}</div>
        <Button type="submit" size="sm" disabled={saving}>
          {done ? t('programme.answer.saved') : t('programme.answer.save')}
        </Button>
      </div>
    </form>
  );
}
