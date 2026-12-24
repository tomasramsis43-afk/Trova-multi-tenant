'use client';

import { useState } from 'react';
import { WorkCentres } from '../../../../components/manufacturing/work-centres';
import {
  FailureAlert,
  MFG,
  useMfgAccess,
  useMfgSave,
} from '../../../../components/manufacturing/data';
import {
  AccountOptions,
  grid,
  loadAccounts,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MANUFACTURING_ERRORS } from '../../../../lib/messages/manufacturing';
import { can } from '../../../../lib/nav';
import { tr } from '../../../../lib/i18n';

type Key = 'wipAccountId' | 'absorbedAccountId' | 'varianceAccountId';
type Settings = Record<Key, string | null> & { saved: boolean };

const FIELDS: [Key, string, string][] = [
  ['wipAccountId', 'إنتاج تحت التشغيل', 'asset'],
  ['absorbedAccountId', 'تكاليف تصنيع محمّلة على الإنتاج', 'expense'],
  ['varianceAccountId', 'فروق التصنيع', 'expense'],
];

export default function ManufacturingSettingsPage() {
  const { access, may } = useMfgAccess();
  const manage = may('settings.manage');
  const settings = useLoad(() => api<Settings>(`${MFG}/settings`), '', MANUFACTURING_ERRORS);
  const accounts = useLoad(loadAccounts, '', MANUFACTURING_ERRORS);
  const [changed, setChanged] = useState<Partial<Record<Key, string>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, failure, save } = useMfgSave();

  if (!settings.data || !accounts.data) {
    return (
      <Pending
        error={settings.error ?? accounts.error}
        retry={() => {
          settings.reload();
          accounts.reload();
        }}
      />
    );
  }
  const value = (key: Key) => changed[key] ?? settings.data![key] ?? '';
  const suggest = !settings.data.saved && manage && can(access, 'accounting.accounts.manage');

  const done = (message: string) => {
    setNotice(message);
    setChanged({});
    settings.reload();
    accounts.reload();
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('إعدادات التصنيع')}</h1>
          <p className="t-muted">{tr('الحسابات التي تُرحَّل عليها قيود أوامر الإنتاج.')}</p>
        </div>
      </div>
      <FailureAlert failure={failure} />
      {notice ? <Alert tone="info" title={notice} /> : null}
      {!settings.data.saved ? (
        <Alert tone="warn" title={tr('لم تُحفظ حسابات التصنيع بعد.')}>
          {tr('راجعها مع محاسبك ثم احفظها، أو أنشئ الحسابات المقترحة.')}
        </Alert>
      ) : null}
      <section className="t-panel">
        <div
          className="t-panel-b"
          style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}
        >
          {FIELDS.map(([key, label, type]) => (
            <SelectField
              key={key}
              label={tr(label)}
              value={value(key)}
              disabled={!manage}
              onChange={(e) => setChanged((c) => ({ ...c, [key]: e.target.value }))}
            >
              <AccountOptions accounts={accounts.data!} types={[type]} />
            </SelectField>
          ))}
        </div>
        {manage ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => {
                setNotice(null);
                void save(async () => {
                  await api(`${MFG}/settings`, {
                    method: 'PUT',
                    body: Object.fromEntries(FIELDS.map(([key]) => [key, value(key) || null])),
                  });
                  done(tr('حُفظت حسابات التصنيع.'));
                });
              }}
            >
              {tr('حفظ')}
            </button>
            {suggest ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() => {
                  setNotice(null);
                  void save(async () => {
                    await api(`${MFG}/settings/suggested`, { method: 'POST' });
                    done(tr('أُنشئت الحسابات المقترحة وحُفظت.'));
                  });
                }}
              >
                {tr('إنشاء الحسابات المقترحة')}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
      <WorkCentres />
    </>
  );
}
