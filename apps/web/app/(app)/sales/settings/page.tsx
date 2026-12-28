'use client';

import { NameList } from '../../../../components/name-list';
import { useState, type FormEvent } from 'react';
import { EXEMPTION } from '../../../../components/e-invoicing/data';
import {
  ConfirmDialog,
  fieldGrid,
  latin,
  Messages,
  useAction,
  useLoad,
} from '../../../../components/sales/common';
import type { TaxCode } from '../../../../components/sales/data';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { suits } from '../../../../lib/sector-screens';
import type { Account } from '../../../../lib/types';
import { tr } from '../../../../lib/i18n';

const CATEGORY = { S: 'خاضعة', Z: 'صفرية', E: 'معفاة', O: 'خارج النطاق' } as const;
const EMPTY = {
  code: '',
  nameAr: '',
  nameEn: '',
  rate: '15',
  category: 'S' as TaxCode['category'],
  exemptionCode: '',
};

/** Codes exist for zero-rated and exempt supplies only. */
const exemptions = (category: TaxCode['category']) =>
  category === 'Z' || category === 'E' ? EXEMPTION[category] : null;

const ACCOUNT_FIELDS = [
  ['revenueAccountId', 'حساب إيرادات المبيعات', 'revenue'],
  ['returnsAccountId', 'حساب مردودات المبيعات', 'revenue'],
  ['cogsAccountId', 'حساب تكلفة المبيعات', 'expense'],
] as const;

function PostingAccounts() {
  const accounts = useLoad(() => api<Account[]>('/v1/accounting/accounts'), 'accounts');
  const [form, setForm] = useState({
    revenueAccountId: '',
    returnsAccountId: '',
    cogsAccountId: '',
  });
  const [confirming, setConfirming] = useState(false);
  const { busy, error, notice, run } = useAction();
  const complete = Object.values(form).every(Boolean);

  async function save() {
    await run(async () => {
      await api('/v1/sales/settings', { method: 'PUT', body: form });
      return tr('حُفظت حسابات الترحيل.');
    });
    setConfirming(false);
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <b>{tr('حسابات ترحيل المبيعات')}</b>
      </div>
      <div className="t-panel-b">
        <Messages error={accounts.error ?? error} notice={notice} />
        <p className="t-muted">
          {tr('الحسابات المحفوظة سابقًا لا تُعرض هنا. اختر الثلاثة معًا ثم احفظ لاستبدالها.')}
        </p>
        {!accounts.data ? (
          accounts.error ? null : (
            <Loading />
          )
        ) : (
          <div style={fieldGrid}>
            {ACCOUNT_FIELDS.map(([key, label, type]) => (
              <SelectField
                key={key}
                label={tr(label)}
                value={form[key]}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
              >
                <option value="">{tr('اختر حسابًا')}</option>
                {accounts
                  .data!.filter(
                    (a) => a.type === type && a.isActive && a.isPostable && !a.controlKind,
                  )
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} {a.nameAr}
                    </option>
                  ))}
              </SelectField>
            ))}
          </div>
        )}
      </div>
      <div className="t-panel-f">
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={!complete || busy}
          onClick={() => setConfirming(true)}
        >
          {tr('حفظ الحسابات')}
        </button>
      </div>
      {confirming ? (
        <ConfirmDialog
          title={tr('حفظ حسابات الترحيل')}
          confirm={tr('حفظ')}
          busy={busy}
          onClose={() => setConfirming(false)}
          onConfirm={() => void save()}
        >
          {tr('ستُرحَّل الفواتير والإشعارات القادمة على هذه الحسابات.')}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

function ExemptionOptions({ category }: { category: TaxCode['category'] }) {
  return (
    <>
      <option value="">{tr('غير محدد')}</option>
      {Object.entries(exemptions(category) ?? {}).map(([k, v]) => (
        <option key={k} value={k}>
          {tr(v)}
        </option>
      ))}
    </>
  );
}

function TaxCodes() {
  const { access } = useSession();
  const saudi = Boolean(access.eInvoicing) && access.company.countryCode === 'SA';
  const list = useLoad(() => api<TaxCode[]>('/v1/sales/tax-codes'), 'tax');
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState<TaxCode | null>(null);
  const [form, setForm] = useState(EMPTY);
  const { busy, error, notice, run } = useAction();

  const codeOk = /^[0-9A-Za-z._-]{1,40}$/.test(form.code.trim());
  // The API: up to 100%, and only the standard category carries a rate.
  const rateOk =
    /^\d{1,3}(\.\d{1,3})?$/.test(form.rate) &&
    Number(form.rate) <= 100 &&
    (form.category === 'S' || Number(form.rate) === 0);
  const valid = codeOk && rateOk && form.nameAr.trim() && form.nameEn.trim();

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const ok = await run(async () => {
      await api('/v1/sales/tax-codes', {
        method: 'POST',
        body: {
          code: form.code.trim(),
          nameAr: form.nameAr.trim(),
          nameEn: form.nameEn.trim(),
          rate: form.rate,
          category: form.category,
          ...(form.exemptionCode ? { exemptionCode: form.exemptionCode } : {}),
        },
      });
      return tr('أُضيف رمز الضريبة.');
    });
    if (ok) {
      setAdding(false);
      setForm(EMPTY);
      list.reload();
    }
  }

  async function setExemption(t: TaxCode, code: string) {
    await run(async () => {
      await api(`/v1/sales/tax-codes/${t.id}`, {
        method: 'PATCH',
        body: { exemptionCode: code || null },
      });
      return tr('حُفظ سبب الإعفاء.');
    });
    list.reload();
  }

  async function toggle(t: TaxCode) {
    await run(async () => {
      await api(`/v1/sales/tax-codes/${t.id}`, {
        method: 'PATCH',
        body: { isActive: !t.isActive },
      });
      return t.isActive ? tr('أوقف الرمز.') : tr('فُعّل الرمز.');
    });
    setToggling(null);
    list.reload();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>{tr('رموز الضريبة')}</b>
        <button
          type="button"
          className="t-btn t-btn-primary t-push"
          onClick={() => setAdding(true)}
        >
          {tr('رمز جديد')}
        </button>
      </div>
      <Messages error={list.error ?? (adding ? null : error)} notice={notice} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد رموز ضريبة')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الرمز')}</th>
                <th>{tr('الاسم')}</th>
                <th className="n">{tr('النسبة')}</th>
                <th>{tr('الفئة')}</th>
                {saudi ? <th>{tr('سبب الإعفاء')}</th> : null}
                <th>{tr('الحالة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((t) => (
                <tr key={t.id}>
                  <td className="t-num">{t.code}</td>
                  <td>{t.nameAr}</td>
                  <td className="n t-num">{t.rate}%</td>
                  <td>{tr(CATEGORY[t.category])}</td>
                  {saudi ? (
                    <td>
                      {exemptions(t.category) ? (
                        <select
                          className="t-select"
                          aria-label={tr('سبب إعفاء {code}', { code: t.code })}
                          value={t.exemptionCode ?? ''}
                          disabled={busy}
                          onChange={(e) => void setExemption(t, e.target.value)}
                        >
                          <ExemptionOptions category={t.category} />
                        </select>
                      ) : null}
                    </td>
                  ) : null}
                  <td>
                    <span className={`t-badge ${t.isActive ? 'is-ok' : 'is-bad'}`}>
                      {t.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setToggling(t)}
                    >
                      {t.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding ? (
        <Dialog
          title={tr('رمز ضريبة جديد')}
          onClose={() => setAdding(false)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setAdding(false)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="tax-form"
                className="t-btn t-btn-primary"
                disabled={busy || !valid}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <Messages error={error} />
          <Alert tone="info">{tr('النسبة لا تتغير بعد الحفظ: أضف رمزًا جديدًا وأوقف القديم.')}</Alert>
          <form id="tax-form" onSubmit={save} style={fieldGrid}>
            <Field
              label={tr('الرمز')}
              dir="ltr"
              maxLength={40}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
            />
            <Field
              label={tr('الاسم بالعربية')}
              maxLength={200}
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
            />
            <Field
              label={tr('الاسم بالإنجليزية')}
              dir="ltr"
              maxLength={200}
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
            />
            <SelectField
              label={tr('الفئة')}
              value={form.category}
              onChange={(e) => {
                const category = e.target.value as TaxCode['category'];
                setForm({
                  ...form,
                  category,
                  exemptionCode: '',
                  rate: category === 'S' ? form.rate : '0',
                });
              }}
            >
              {Object.entries(CATEGORY).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('النسبة %')}
              dir="ltr"
              inputMode="decimal"
              value={form.rate}
              error={form.rate && !rateOk ? tr('نسبة غير صحيحة لهذه الفئة') : null}
              onChange={(e) => setForm({ ...form, rate: latin(e.target.value) })}
            />
            {saudi && exemptions(form.category) ? (
              <SelectField
                label={tr('سبب الإعفاء (للفاتورة الإلكترونية)')}
                value={form.exemptionCode}
                onChange={(e) => setForm({ ...form, exemptionCode: e.target.value })}
              >
                <ExemptionOptions category={form.category} />
              </SelectField>
            ) : null}
          </form>
        </Dialog>
      ) : null}
      {toggling ? (
        <ConfirmDialog
          title={toggling.isActive ? tr('إيقاف رمز الضريبة') : tr('تفعيل رمز الضريبة')}
          confirm={toggling.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
          danger={toggling.isActive}
          busy={busy}
          onClose={() => setToggling(null)}
          onConfirm={() => void toggle(toggling)}
        >
          {toggling.nameAr} ({toggling.rate}%)
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

export default function SalesSettingsPage() {
  const { access } = useSession();
  if (!can(access, 'sales.settings.manage')) {
    return <Alert tone="warn" title={tr('ليست لديك صلاحية إعدادات المبيعات.')} />;
  }
  return (
    <>
      <div className="t-ph">
        <h1>{tr('إعدادات المبيعات والضرائب')}</h1>
      </div>
      <PostingAccounts />
      <TaxCodes />
      {suits('sales-commissions', access) ? (
        <NameList title={tr('مندوبو المبيعات')} path="/v1/sales/salespeople" field="name" />
      ) : null}
    </>
  );
}
