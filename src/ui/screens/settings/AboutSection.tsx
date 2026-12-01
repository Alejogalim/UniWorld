import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ExternalLink } from 'lucide-react';
import { CAREER_DATA } from '@/core/careers';
import { ErrorNote } from '@/ui/components/ErrorNote';
import { Button } from '@/ui/components/ui/button';
import { messageOf, SettingsGroup, SettingsRow } from './SettingsGroup';

/**
 * Every data source UniWorld shows, with its licence. The programme portals are credited per
 * result page too; this is the full list, including the registers behind the career facts and the
 * recognition rules.
 */
const SOURCES = [
  { url: 'https://www.bachelorsportal.com', name: 'about.bpName', text: 'about.bp' },
  { url: 'https://www.parcoursup.gouv.fr', name: 'about.parcoursupName', text: 'about.parcoursup' },
  { url: 'https://www.cricos.pstatic.gov.au', name: 'about.cricosName', text: 'about.cricos' },
  { url: 'https://studyinfo.fi', name: 'about.studyinfoName', text: 'about.studyinfo' },
  { url: 'https://www2.daad.de/deutschland/studienangebote/international-programmes/en/', name: 'about.daadName', text: 'about.daad' },
  { url: 'https://www.discoveruni.gov.uk', name: 'about.discoveruniName', text: 'about.discoveruni' },
  { url: 'https://collegescorecard.ed.gov', name: 'about.scorecardName', text: 'about.scorecard' },
  { url: 'https://ror.org', name: 'about.rorName', text: 'about.ror' },
  { url: 'https://github.com/Hipo/university-domains-list', name: 'about.domainsName', text: 'about.domains' },
  { url: 'https://www.naturalearthdata.com', name: 'about.naturalEarthName', text: 'about.naturalEarth' },
  { url: 'https://anabin.kmk.org', name: 'about.anabinName', text: 'about.anabin' },
] as const;

export function AboutSection() {
  const { t } = useTranslation('settings');
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getVersion()
      .then((v) => {
        if (!cancelled) setVersion(v);
      })
      .catch(() => {
        // Outside the desktop app there is no version to read; the line stays empty.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const open = (url: string) => {
    setError(null);
    openUrl(url).catch((err: unknown) => setError(messageOf(err)));
  };

  return (
    <SettingsGroup id="settings-about" title={t('sections.about')} footer={t('about.paragraph')}>
      <SettingsRow label={t('about.thanksLabel')} description={t('about.thanks')} />
      <SettingsRow label={t('about.version')}>
        <span className="font-mono text-[0.8125rem] font-medium tabular-nums text-chart-grey">{version ?? '—'}</span>
      </SettingsRow>
      <SettingsRow
        label={t('about.sources')}
        below={
          <>
            {error && <ErrorNote message={error} />}
            <ul className="flex flex-col gap-1">
              {SOURCES.map((source) => (
                <li key={source.url} className="text-xs leading-snug text-chart-grey">
                  {t(source.text)}
                </li>
              ))}
            </ul>
          </>
        }
      >
        {SOURCES.map((source) => (
          <Button key={source.url} variant="quiet" size="sm" className="px-2" title={t(source.text)} onClick={() => open(source.url)}>
            {t(source.name)}
            <ExternalLink aria-hidden="true" className="size-3" />
          </Button>
        ))}
      </SettingsRow>
      <SettingsRow label={t('about.careerData')} below={<p className="text-xs leading-snug text-chart-grey">{CAREER_DATA.sources.onet.attribution}</p>}>
        <Button
          variant="quiet"
          size="sm"
          className="px-2"
          title={CAREER_DATA.sources.esco.attribution}
          onClick={() => open(CAREER_DATA.sources.esco.url)}
        >
          {t('about.onetName')}
          <ExternalLink aria-hidden="true" className="size-3" />
        </Button>
        <Button
          variant="quiet"
          size="sm"
          className="px-2"
          title={CAREER_DATA.sources.esco.attribution}
          onClick={() => open(CAREER_DATA.sources.esco.url)}
        >
          {t('about.escoName')}
          <ExternalLink aria-hidden="true" className="size-3" />
        </Button>
        <Button
          variant="quiet"
          size="sm"
          className="px-2"
          title={CAREER_DATA.sources.bls.attribution}
          onClick={() => open(CAREER_DATA.sources.bls.url)}
        >
          {t('about.blsName')}
          <ExternalLink aria-hidden="true" className="size-3" />
        </Button>
      </SettingsRow>
    </SettingsGroup>
  );
}
