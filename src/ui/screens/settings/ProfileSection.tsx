import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { UiLang } from '@/core/contracts';
import { useProfile } from '@/store/profile';
import { countryName } from '@/ui/data/countries';
import { languageName } from '@/ui/data/languages';
import { useOnboardingDraft } from '@/ui/screens/onboarding/useOnboardingDraft';
import { Button } from '@/ui/components/ui/button';
import { SettingsGroup, SettingsRow } from './SettingsGroup';

/** One identity row. Editing reuses the onboarding sheet, which returns here on Finish. */
export function ProfileSection() {
  const { t, i18n } = useTranslation(['settings', 'onboarding']);
  const navigate = useNavigate();
  const profile = useProfile((s) => s.profile);
  const uiLang = (i18n.resolvedLanguage ?? 'en') as UiLang;

  if (!profile) {
    return (
      <SettingsGroup id="settings-profile" title={t('sections.profile')}>
        <SettingsRow label={t('profile.empty')}>
          <Button size="sm" onClick={() => navigate('/onboarding')}>
            {t('profile.create')}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    );
  }

  const initial = (Array.from(profile.name.trim())[0] ?? '').toLocaleUpperCase(uiLang);
  const levelText = (level: string) => (level === 'native' ? t('onboarding:levels.native') : level);
  const languages = [
    languageName(profile.primaryLang, uiLang),
    ...profile.languages.map((l) =>
      t('profile.languageLevel', { language: languageName(l.lang, uiLang), level: levelText(l.level) }),
    ),
  ];
  const summary = [
    t(`onboarding:program.${profile.program}`),
    new Intl.ListFormat(uiLang, { style: 'short', type: 'unit' }).format(languages),
  ]
    .filter(Boolean)
    .join(' · ');

  // Plan 44 fields: shown here, edited in the same onboarding step that asks them.
  const list = new Intl.ListFormat(uiLang, { style: 'long', type: 'conjunction' });
  const nationalities =
    (profile.nationalities ?? []).length > 0
      ? list.format((profile.nationalities ?? []).map((code) => countryName(code, uiLang)))
      : null;
  const residence = profile.residence ? countryName(profile.residence, uiLang) : null;
  const diploma = profile.diploma
    ? t('profile.diplomaValue', {
        diploma: t(`onboarding:diploma.${profile.diploma.kind}`),
        country: countryName(profile.diploma.country, uiLang),
      })
    : null;
  const intakeYear = profile.intakeYear ? String(profile.intakeYear) : null;
  const notSet = <span className="text-sm text-chart-grey">{t('profile.notSet')}</span>;
  const value = (text: string | null) => (text ? <span className="text-sm text-foreground">{text}</span> : notSet);

  return (
    <SettingsGroup id="settings-profile" title={t('sections.profile')}>
      <SettingsRow
        leading={
          <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-shoal text-sm font-semibold text-foreground">
            {initial}
          </span>
        }
        label={<span className="font-medium">{profile.name}</span>}
        description={summary}
      >
        <Button
          size="sm"
          onClick={() => {
            // A draft left from an earlier visit (typed keys included) must not reappear: start from the saved profile.
            useOnboardingDraft.getState().reset();
            navigate('/onboarding', { state: { from: 'settings' } });
          }}
        >
          {t('profile.edit')}
        </Button>
      </SettingsRow>
      <SettingsRow label={t('profile.nationalities')}>{value(nationalities)}</SettingsRow>
      <SettingsRow label={t('profile.residence')}>{value(residence)}</SettingsRow>
      <SettingsRow label={t('profile.diploma')}>{value(diploma)}</SettingsRow>
      <SettingsRow label={t('profile.intakeYear')}>{value(intakeYear)}</SettingsRow>
    </SettingsGroup>
  );
}
