import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ErrorNote } from '@/ui/components/ErrorNote';
import { Button } from '@/ui/components/ui/button';
import {
  backupBeforeDelete,
  deleteAllLocalData,
  downloadExport,
  exportAllData,
  importAndApply,
} from './deleteAllData';
import { messageOf, SettingsGroup, SettingsRow } from './SettingsGroup';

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
