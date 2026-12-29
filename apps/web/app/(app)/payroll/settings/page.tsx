'use client';

import { useState } from 'react';
import {
  useMay,
  useSave,
  type PayrollAccounts,
  type PayrollSettings,
} from '../../../../components/hr/data';
import {
  AccountOptions,
  grid,
  loadAccounts,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { PAYROLL_WORDING } from '../../../../lib/messages/hr';
import { tr } from '../../../../lib/i18n';

const PATH = '/v1/payroll/settings';
const FIELDS: [keyof PayrollAccounts, string, string][] = [
  ['salaryExpenseId', 'مصروف الرواتب', 'expense'],
  ['insuranceExpenseId', 'مصروف التأمينات (حصة الشركة)', 'expense'],
  ['endOfServiceExpenseId', 'مصروف مكافأة نهاية الخدمة', 'expense'],
  ['salariesPayableId', 'رواتب مستحقة للموظفين', 'liability'],
  ['insurancePayableId', 'تأمينات مستحقة', 'liability'],
  ['taxPayableId', 'ضريبة مرتبات مستحقة', 'liability'],
  ['advancesId', 'سلف الموظفين', 'asset'],
];

export default function PayrollSettingsPage() {
  const may = useMay();
  const manage = may('payroll.settings.manage');
  const settings = useLoad(() => api<PayrollSettings>(PATH), '', PAYROLL_WORDING);
  const accounts = useLoad(loadAccounts, '', PAYROLL_WORDING);
  const [changed, setChanged] = useState<Partial<PayrollAccounts>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [eos, setEos] = useState<{ on?: boolean; account?: string }>({});
  const { busy, error, save } = useSave();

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
  const egypt = settings.data.country === 'EG';
  const fields = FIELDS.filter(([key]) => key !== 'taxPayableId' || egypt);
  const value = (key: keyof PayrollAccounts) => changed[key] ?? settings.data![key] ?? '';
  const valid = fields.every(([key]) => value(key));
  // The starting chart had no such account before this app: older companies add one.
  const noTax = egypt && !settings.data.taxPayableId;
  const provision = eos.on ?? settings.data.eosProvision ?? false;
  const provisionAccount = eos.account ?? settings.data.eosProvisionAccountId ?? '';

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('حسابات الرواتب')}</h1>
          <p className="t-muted">{tr('الحسابات التي يُرحَّل عليها كل مسير وكل سلفة.')}</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {!settings.data.saved ? (
        <Alert tone="warn" title={tr('هذه حسابات مقترحة. راجعها مع محاسبك ثم احفظها.')} />
      ) : null}
      {noTax ? (
        <Alert tone="warn" title={tr('اختر حساب ضريبة المرتبات المستحقة.')}>
          {tr(
            'إن لم يكن موجودًا فأضف من دليل الحسابات حساب التزامات باسم «ضريبة المرتبات المستحقة».',
          )}
        </Alert>
      ) : null}
      <section className="t-panel">
        <div
          className="t-panel-b"
          // Account names are long: wider cells than the usual form grid.
          style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}
        >
          {fields.map(([key, label, type]) => (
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
        <div className="t-panel-b" style={{ display: 'grid', gap: 10 }}>
          <label className="t-check">
            <input
              type="checkbox"
              checked={provision}
              disabled={!manage}
              onChange={(e) => setEos((v) => ({ ...v, on: e.target.checked }))}
            />
            {tr('ترحيل مخصص شهري لمكافأة نهاية الخدمة مع المسير')}
          </label>
          <span className="t-hint">
            {tr(
              'تقدير من قواعد مكافأة نهاية الخدمة لشهر المسير فقط، ولا يشمل ما استحق قبل تفعيله. يحتاج مراجعة المحاسب.',
            )}
          </span>
          {provision ? (
            <SelectField
              label={tr('حساب مخصص نهاية الخدمة (التزامات)')}
              value={provisionAccount}
              disabled={!manage}
              onChange={(e) => setEos((v) => ({ ...v, account: e.target.value }))}
            >
              <AccountOptions accounts={accounts.data!} types={['liability']} />
            </SelectField>
          ) : null}
        </div>
        {manage ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !valid || (provision && !provisionAccount)}
              onClick={() => {
                setNotice(null);
                void save(async () => {
                  await api(PATH, {
                    method: 'PUT',
                    body: {
                      ...Object.fromEntries(
                        FIELDS.map(([key]) => [
                          key,
                          (egypt || key !== 'taxPayableId') && value(key) ? value(key) : null,
                        ]),
                      ),
                      eosProvision: provision,
                      eosProvisionAccountId: provisionAccount || null,
                    },
                  });
                  setNotice(tr('حُفظت حسابات الرواتب.'));
                  settings.reload();
                });
              }}
            >
              {tr('حفظ')}
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
