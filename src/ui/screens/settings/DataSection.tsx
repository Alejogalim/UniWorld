import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ExternalLink } from 'lucide-react';
import { SCORECARD_KEY_ACCOUNT } from '@/core/sources/scorecard';
import { cn } from '@/lib/utils';
import { ErrorNote } from '@/ui/components/ErrorNote';
import { Field } from '@/ui/components/Field';
import { Input } from '@/ui/components/Input';
import { Button } from '@/ui/components/ui/button';
import {
  backupBeforeDelete,
  deleteAllLocalData,
  downloadExport,
  exportAllData,
  importAndApply,
} from './deleteAllData';
import { messageOf, SettingsGroup, SettingsRow } from './SettingsGroup';

const SCORECARD_SIGNUP_URL = 'https://api.data.gov/signup/';

/**
 * The optional College Scorecard key. Like the AI keys it lives only in the OS keychain: the field
 * is masked, the saved value is never read back, and saving clears it. Without a key the U.S.
 * register is skipped and U.S. results come from Bachelorsportal only.
 */
function ScorecardKeyRow() {
  const { t } = useTranslation('settings');
  const [present, setPresent] = useState<boolean | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [note, setNote] = useState<{ tone: 'saved' | 'removed' } | { tone: 'fail'; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<string | null>('secret_get', { account: SCORECARD_KEY_ACCOUNT })
      .then((stored) => {
        if (!cancelled) setPresent(Boolean(stored?.trim()));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setNote({ tone: 'fail', text: t('dataSources.loadFailed', { error: messageOf(err) }) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const save = async () => {
    const key = value.trim();
    if (!key) return;
    setBusy('save');
    setNote(null);
    try {
      await invoke<void>('secret_set', { account: SCORECARD_KEY_ACCOUNT, value: key });
      setValue('');
      setPresent(true);
      setNote({ tone: 'saved' });
    } catch (err) {
      setNote({ tone: 'fail', text: t('dataSources.saveFailed', { error: messageOf(err) }) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('remove');
    setNote(null);
    try {
      await invoke<void>('secret_delete', { account: SCORECARD_KEY_ACCOUNT });
      setPresent(false);
      setConfirming(false);
      setNote({ tone: 'removed' });
    } catch (err) {
      setNote({ tone: 'fail', text: t('dataSources.deleteFailed', { error: messageOf(err) }) });
    } finally {
      setBusy(null);
    }
  };

  const openSignup = () => {
    setLinkError(null);
    openUrl(SCORECARD_SIGNUP_URL).catch((err: unknown) => setLinkError(messageOf(err)));
  };

  const idle = busy === null;

  return (
    <SettingsGroup id="settings-data-sources" title={t('dataSources.title')}>
      <SettingsRow
        label={t('dataSources.scorecardLabel')}
        description={t('dataSources.scorecardDescription')}
        below={
          <>
            <Field label={t('dataSources.keyInput')}>
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={value}
                  placeholder={t('dataSources.keyPlaceholder')}
                  onChange={(event) => setValue(event.target.value)}
                  className="font-mono"
                />
              )}
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" disabled={!idle || value.trim() === ''} onClick={() => void save()}>
                {busy === 'save' ? t('dataSources.saving') : t('dataSources.save')}
              </Button>
              {present === true && !confirming && (
                <Button variant="quiet" size="sm" disabled={!idle} onClick={() => setConfirming(true)}>
                  {t('dataSources.remove')}
                </Button>
              )}
              <Button variant="quiet" size="sm" onClick={openSignup}>
                {t('dataSources.getKey')}
                <ExternalLink aria-hidden="true" className="size-3" />
              </Button>
            </div>
            {confirming && (
              <div className="flex flex-col gap-3 border-l-2 border-hairline pl-4">
                <p className="text-sm text-foreground">{t('dataSources.removeConfirm')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" disabled={!idle} onClick={() => void remove()}>
                    {t('dataSources.removeYes')}
                  </Button>
                  <Button variant="quiet" size="sm" disabled={!idle} onClick={() => setConfirming(false)}>
                    {t('dataSources.cancel')}
                  </Button>
                </div>
              </div>
            )}
            {note?.tone === 'saved' && <p className="text-sm text-chart-grey">{t('dataSources.saved')}</p>}
            {note?.tone === 'removed' && <p className="text-sm text-chart-grey">{t('dataSources.removed')}</p>}
            {note?.tone === 'fail' && <ErrorNote message={note.text} />}
            {linkError && <ErrorNote message={linkError} />}
          </>
        }
      >
        {present !== null && (
          <span className="inline-flex items-center gap-1.5 text-[0.8125rem] text-chart-grey">
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', present ? 'bg-signal' : 'bg-hairline')}
            />
            {present ? t('dataSources.present') : t('dataSources.missing')}
          </span>
        )}
      </SettingsRow>
    </SettingsGroup>
  );
}

/** Data safety rows: export a JSON copy, import one back, and delete everything. */
export function DataSection() {
  const { t } = useTranslation('settings');
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imported, setImported] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const erase = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteAllLocalData();
      navigate('/onboarding', { replace: true });
    } catch (err) {
      setError(t('data.deleteFailed', { error: messageOf(err) }));
      setBusy(false);
    }
  };

  const runExport = async () => {
    setError(null);
    setImported(false);
    try {
      downloadExport(await exportAllData());
    } catch (err) {
      setError(t('data.exportFailed', { error: messageOf(err) }));
    }
  };

  const pickImport = () => {
    setError(null);
    setImported(false);
    fileRef.current?.click();
  };

  const runImport = async (picked: File | undefined) => {
    if (!picked) return;
    setBusy(true);
    try {
      await importAndApply(JSON.parse(await picked.text()));
      setImported(true);
    } catch (err) {
      setError(t('data.importFailed', { error: messageOf(err) }));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <SettingsGroup id="settings-data" title={t('sections.data')}>
        <SettingsRow label={t('data.export')} description={t('data.exportHint')}>
          <Button variant="quiet" size="sm" disabled={busy} onClick={() => void runExport()}>
            {t('data.export')}
          </Button>
        </SettingsRow>
        <SettingsRow label={t('data.import')}>
          <Button variant="quiet" size="sm" disabled={busy} onClick={pickImport}>
            {t('data.import')}
          </Button>
        </SettingsRow>
        {imported && (
          <SettingsRow label={<span className="text-sm text-foreground">{t('data.importDone')}</span>}>
            <span />
          </SettingsRow>
        )}
        <SettingsRow
          label={t('data.clear')}
          below={
            confirming ? (
              <div className="flex flex-col gap-3 border-l-2 border-hairline pl-4">
                <p className="text-sm text-foreground">{t('data.clearConfirm')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" className="text-signal" disabled={busy} onClick={() => void erase()}>
                    {busy ? t('data.deleting') : t('data.deleteEverything')}
                  </Button>
                  <Button variant="quiet" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
                    {t('data.cancel')}
                  </Button>
                </div>
              </div>
            ) : undefined
          }
        >
          {!confirming && (
            <Button
              variant="quiet"
              size="sm"
              aria-label={t('data.clear')}
              className="text-signal hover:text-signal-deep"
              onClick={() => setConfirming(true)}
            >
              {t('data.delete')}
            </Button>
          )}
        </SettingsRow>
      </SettingsGroup>
      <ScorecardKeyRow />
      {error && <ErrorNote message={error} />}
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => void runImport(e.target.files?.[0])}
      />
    </div>
  );
}

/** Exposed for tests: the backup step behind the delete button. */
export { backupBeforeDelete };
