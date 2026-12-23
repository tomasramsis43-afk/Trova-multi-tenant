'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { BranchView } from '../../../../lib/types';
import { tr, isEn, nameOf } from '../../../../lib/i18n';

const EMPTY = { code: '', nameAr: '', nameEn: '' };

export default function BranchesPage() {
  const { access } = useSession();
  const manage = can(access, 'branches.manage');
  const [branches, setBranches] = useState<BranchView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ edit: BranchView | null } | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBranches(await api<BranchView[]>('/v1/branches'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  function open(edit: BranchView | null) {
    setForm(edit ? { code: edit.code, nameAr: edit.nameAr, nameEn: edit.nameEn } : EMPTY);
    setDialogError(null);
    setDialog({ edit });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDialogError(null);
    try {
      if (dialog?.edit) {
        await api(`/v1/branches/${dialog.edit.id}`, {
          method: 'PATCH',
          body: { version: dialog.edit.version, nameAr: form.nameAr, nameEn: form.nameEn },
        });
      } else {
        await api('/v1/branches', { method: 'POST', body: form });
      }
      setDialog(null);
      await load();
    } catch (err) {
      setDialogError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(b: BranchView) {
    try {
      await api(`/v1/branches/${b.id}`, {
        method: 'PATCH',
        body: { version: b.version, isActive: !b.isActive },
      });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الفروع')}</h1>
          <p className="t-muted">
            {branches
              ? tr('{n} فروع', { n: branches.length }, branches.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
              {tr('فرع جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!branches ? (
          <Loading />
        ) : branches.length === 0 ? (
          <Empty title={tr('لا توجد فروع')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('الحالة')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {branches.map((b) => (
                  <tr key={b.id} style={b.isActive ? undefined : { opacity: 0.55 }}>
                    <td className="t-num">{b.code}</td>
                    <td>
                      {nameOf(b)}
                      <span className="t-sub">{isEn() ? b.nameAr : b.nameEn}</span>
                    </td>
                    <td>
                      <span className={`t-badge ${b.isActive ? 'is-ok' : ''}`}>
                        {b.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
                      </span>
                    </td>
                    {manage ? (
                      <td>
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => open(b)}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => toggle(b)}
                          >
                            {b.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {dialog ? (
        <Dialog
          title={dialog.edit ? tr('تعديل فرع') : tr('فرع جديد')}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDialog(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="branch-form"
                className="t-btn t-btn-primary"
                disabled={busy}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <form id="branch-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
            <Field
              label={tr('الرمز')}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              disabled={!!dialog.edit}
              pattern="[A-Za-z0-9_\-]{1,20}"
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
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
