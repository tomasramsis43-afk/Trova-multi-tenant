'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ImportLink } from '../../../../components/import/import-link';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { ACCOUNT_TYPE } from '../../../../lib/labels';

import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { Account, AccountType } from '../../../../lib/types';
import { tr, isEn, nameOf } from '../../../../lib/i18n';

interface Row extends Account {
  depth: number;
}

function flatten(accounts: Account[]): Row[] {
  const children = new Map<string | null, Account[]>();
  for (const a of accounts) {
    const key = a.parentId && accounts.some((p) => p.id === a.parentId) ? a.parentId : null;
    children.set(key, [...(children.get(key) ?? []), a]);
  }
  const out: Row[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const a of children.get(parent) ?? []) {
      out.push({ ...a, depth });
      walk(a.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

const EMPTY = {
  code: '',
  nameAr: '',
  nameEn: '',
  type: 'asset' as AccountType,
  parentId: '',
  isPostable: true,
};

export default function AccountsPage() {
  const { access } = useSession();
  const manage = can(access, 'accounting.accounts.manage');
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<{ edit: Account | null } | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [yearStart, setYearStart] = useState(`${new Date().getFullYear()}-01-01`);

  const load = useCallback(async () => {
    try {
      setAccounts(await api<Account[]>('/v1/accounting/accounts'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  const rows = useMemo(() => flatten(accounts ?? []), [accounts]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => `${r.code} ${r.nameAr} ${r.nameEn}`.toLowerCase().includes(q));
  }, [rows, query]);
  const groups = rows.filter((r) => !r.isPostable && r.isActive);

  function openCreate() {
    setForm(EMPTY);
    setDialogError(null);
    setDialog({ edit: null });
  }

  function openEdit(a: Account) {
    setForm({ ...EMPTY, code: a.code, nameAr: a.nameAr, nameEn: a.nameEn, type: a.type });
    setDialogError(null);
    setDialog({ edit: a });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDialogError(null);
    try {
      if (dialog?.edit) {
        await api(`/v1/accounting/accounts/${dialog.edit.id}`, {
          method: 'PATCH',
          body: { version: dialog.edit.version, nameAr: form.nameAr, nameEn: form.nameEn },
        });
      } else {
        await api('/v1/accounting/accounts', {
          method: 'POST',
          body: {
            code: form.code,
            nameAr: form.nameAr,
            nameEn: form.nameEn,
            type: form.type,
            parentId: form.parentId || null,
            isPostable: form.isPostable,
          },
        });
      }
      setDialog(null);
      await load();
    } catch (err) {
      setDialogError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(a: Account) {
    try {
      await api(`/v1/accounting/accounts/${a.id}`, {
        method: 'PATCH',
        body: { version: a.version, isActive: !a.isActive },
      });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  async function setup(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/v1/accounting/setup', { method: 'POST', body: { firstYearStart: yearStart } });
      await load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const parentChoices = groups.filter((g) => g.type === form.type);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('دليل الحسابات')}</h1>
          <p className="t-muted">
            {accounts
              ? tr('{n} حسابًا', { n: accounts.length }, accounts.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {manage && accounts && accounts.length > 0 ? (
          <div className="t-row t-push">
            <ImportLink kind="accounts" />
            <button type="button" className="t-btn t-btn-primary" onClick={openCreate}>
              {tr('حساب جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!accounts ? (
        <Loading />
      ) : accounts.length === 0 ? (
        <section className="t-panel">
          {manage ? (
            <form className="t-panel-b" onSubmit={setup} style={{ display: 'grid', gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>{tr('ابدأ بدليل حسابات جاهز لبلد شركتك')}</h2>
              <Field
                label={tr('بداية أول سنة مالية')}
                type="date"
                value={yearStart}
                onChange={(e) => setYearStart(e.target.value)}
                required
              />
              <div>
                <button type="submit" className="t-btn t-btn-primary" disabled={busy}>
                  {tr('إنشاء الدليل والسنة المالية')}
                </button>
              </div>
            </form>
          ) : (
            <Empty title={tr('لم تُعدّ المحاسبة بعد')} icon="info">
              {tr('يعدّها مدير الحسابات من هذه الشاشة.')}
            </Empty>
          )}
        </section>
      ) : (
        <section className="t-panel">
          <div className="t-panel-h">
            <div className="t-search" style={{ flex: 1, minWidth: 220 }}>
              <label className="t-sr" htmlFor="acq">
                {tr('بحث في الحسابات')}
              </label>
              <input
                id="acq"
                className="t-input"
                placeholder={tr('الرمز أو الاسم')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('النوع')}</th>
                  <th>{tr('الحالة')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => (
                  <tr key={a.id} style={a.isActive ? undefined : { opacity: 0.55 }}>
                    <td className="t-num">{a.code}</td>
                    <td style={{ paddingInlineStart: `calc(var(--cell-px) + ${a.depth * 20}px)` }}>
                      <span style={{ fontWeight: a.isPostable ? 400 : 700 }}>{nameOf(a)}</span>
                      <span className="t-sub">{isEn() ? a.nameAr : a.nameEn}</span>
                    </td>
                    <td>{tr(ACCOUNT_TYPE[a.type])}</td>
                    <td>
                      <span className={`t-badge ${a.isActive ? 'is-ok' : ''}`}>
                        {a.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
                      </span>
                      {a.controlKind ? (
                        <span className="t-badge is-info" style={{ marginInlineStart: 6 }}>
                          {tr('حساب مراقبة')}
                        </span>
                      ) : null}
                    </td>
                    {manage ? (
                      <td>
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => openEdit(a)}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => toggle(a)}
                          >
                            {a.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length === 0 ? <Empty title={tr('لا توجد نتائج')} icon="info" /> : null}
        </section>
      )}
      {dialog ? (
        <Dialog
          title={dialog.edit ? tr('تعديل حساب') : tr('حساب جديد')}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDialog(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="account-form"
                className="t-btn t-btn-primary"
                disabled={busy}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <form id="account-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
            <Field
              label={tr('الرمز')}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              disabled={!!dialog.edit}
              required
              dir="ltr"
            />
            <Field
              label={tr('الاسم بالعربية')}
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
              required
            />
            <Field
              label={tr('الاسم بالإنجليزية')}
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
              required
              dir="ltr"
            />
            {!dialog.edit ? (
              <>
                <SelectField
                  label={tr('النوع')}
                  value={form.type}
                  onChange={(e) =>
                    setForm({ ...form, type: e.target.value as AccountType, parentId: '' })
                  }
                >
                  {(Object.keys(ACCOUNT_TYPE) as AccountType[]).map((t) => (
                    <option key={t} value={t}>
                      {tr(ACCOUNT_TYPE[t])}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label={tr('الحساب الأب')}
                  value={form.parentId}
                  onChange={(e) => setForm({ ...form, parentId: e.target.value })}
                >
                  <option value="">{tr('بدون')}</option>
                  {parentChoices.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.code} {nameOf(g)}
                    </option>
                  ))}
                </SelectField>
                <label className="t-check">
                  <input
                    type="checkbox"
                    checked={!form.isPostable}
                    onChange={(e) => setForm({ ...form, isPostable: !e.target.checked })}
                  />
                  {tr('حساب تجميعي، لا يُرحَّل عليه')}
                </label>
              </>
            ) : null}
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
