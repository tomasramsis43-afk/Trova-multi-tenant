'use client';

import { useState } from 'react';
import {
  FailureAlert,
  MNT,
  useMntAccess,
  useMntSave,
} from '../../../../components/maintenance/data';
import {
  AccountOptions,
  loadAccounts,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MAINTENANCE_ERRORS } from '../../../../lib/messages/maintenance';
import { can } from '../../../../lib/nav';

interface Settings {
  saved: boolean;
  partsAccountId: string | null;
}

export default function MaintenanceSettingsPage() {
  const { partsOn } = useMntAccess();
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>حساب الصيانة</h1>
          <p className="t-muted">حساب المصروفات الذي تُرحَّل عليه قطع الغيار المصروفة.</p>
        </div>
      </div>
      {partsOn ? (
        <AccountForm />
      ) : (
        <Alert tone="info" title="قطع الغيار تحتاج قسمي المخزون والمحاسبة.">
          فعّلهما من «الأقسام والنشاط». باقي الصيانة يعمل بدونهما.
        </Alert>
      )}
    </>
  );
}

function AccountForm() {
  const { access, may } = useMntAccess();
  const manage = may('settings.manage');
  const settings = useLoad(() => api<Settings>(`${MNT}/settings`), '', MAINTENANCE_ERRORS);
  const accounts = useLoad(loadAccounts, '', MAINTENANCE_ERRORS);
  const [changed, setChanged] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, failure, save } = useMntSave();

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
  const value = changed ?? settings.data.partsAccountId ?? '';
  const suggest = !settings.data.saved && manage && can(access, 'accounting.accounts.manage');

  const submit = (request: () => Promise<unknown>, message: string) => {
    setNotice(null);
    void save(async () => {
      await request();
      setNotice(message);
      setChanged(null);
      settings.reload();
      accounts.reload();
    });
  };

  return (
    <>
      <FailureAlert failure={failure} />
      {notice ? <Alert tone="info" title={notice} /> : null}
      {!settings.data.saved ? (
        <Alert tone="warn" title="لم يُحفظ حساب قطع الغيار بعد.">
          راجعه مع محاسبك ثم احفظه، أو أنشئ الحساب المقترح.
        </Alert>
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b" style={{ maxWidth: 420 }}>
          <SelectField
            label="حساب مصروف قطع الغيار"
            value={value}
            disabled={!manage}
            onChange={(e) => setChanged(e.target.value)}
          >
            <AccountOptions accounts={accounts.data} types={['expense']} />
          </SelectField>
        </div>
        {manage ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !value}
              onClick={() =>
                submit(
                  () => api(`${MNT}/settings`, { method: 'PUT', body: { partsAccountId: value } }),
                  'حُفظ حساب الصيانة.',
                )
              }
            >
              حفظ
            </button>
            {suggest ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() =>
                  submit(
                    () => api(`${MNT}/settings/suggested`, { method: 'POST' }),
                    'أُنشئ الحساب المقترح وحُفظ.',
                  )
                }
              >
                إنشاء الحساب المقترح
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </>
  );
}
