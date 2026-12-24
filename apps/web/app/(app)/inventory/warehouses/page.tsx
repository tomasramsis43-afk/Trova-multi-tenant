'use client';

import { useState, type FormEvent } from 'react';
import {
  Confirm,
  useLoad,
  type Warehouse,
  inventoryMessage,
} from '../../../../components/inventory/common';
import { StockSettings } from '../../../../components/inventory/settings';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can, canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

interface Branch {
  id: string;
  code: string;
  nameAr: string;
  isActive?: boolean;
}

const EMPTY = { branchId: '', code: '', nameAr: '', nameEn: '' };

export default function WarehousesPage() {
  const { access } = useSession();
  const manage = canCompany(access, 'inventory.warehouses.manage');
  const list = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const branches = useLoad<Branch[]>('/v1/branches');
  const [dialog, setDialog] = useState<{ edit: Warehouse | null } | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<Warehouse | null>(null);

  function open(edit: Warehouse | null) {
    const active = (branches.data ?? []).filter((b) => b.isActive !== false);
    setForm(
      edit
        ? { branchId: edit.branchId, code: edit.code, nameAr: edit.nameAr, nameEn: edit.nameEn }
        : { ...EMPTY, branchId: active.length === 1 ? active[0]!.id : '' },
    );
    setDialogError(null);
    setDialog({ edit });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDialogError(null);
    const names = { nameAr: form.nameAr.trim(), nameEn: form.nameEn.trim() || form.nameAr.trim() };
    try {
      if (dialog?.edit) {
        await api(`/v1/inventory/warehouses/${dialog.edit.id}`, { method: 'PATCH', body: names });
      } else {
        await api('/v1/inventory/warehouses', {
          method: 'POST',
          body: { branchId: form.branchId, code: form.code.trim(), ...names },
        });
      }
      setDialog(null);
      await list.reload();
    } catch (err) {
      setDialogError(inventoryMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(w: Warehouse) {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/inventory/warehouses/${w.id}`, {
        method: 'PATCH',
        body: { isActive: !w.isActive },
      });
      await list.reload();
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
      setToggling(null);
    }
  }

  const branchName = new Map((branches.data ?? []).map((b) => [b.id, b.nameAr]));
  const rows = list.data;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('المستودعات')}</h1>
          <p className="t-muted">
            {rows
              ? tr('{n} مستودعًا', { n: rows.length }, rows.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
              {tr('مستودع جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {(error ?? list.error) ? <Alert tone="bad" title={error ?? list.error!} /> : null}
      <section className="t-panel">
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={tr('لا توجد مستودعات بعد')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('الفرع')}</th>
                  <th>{tr('الحالة')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => (
                  <tr key={w.id} style={w.isActive ? undefined : { opacity: 0.55 }}>
                    <td className="t-num">{w.code}</td>
                    <td>
                      {w.nameAr}
                      {w.nameEn !== w.nameAr ? <span className="t-sub">{w.nameEn}</span> : null}
                    </td>
                    <td>{branchName.get(w.branchId) ?? ''}</td>
                    <td>
                      <span className={`t-badge ${w.isActive ? 'is-ok' : ''}`}>
                        {w.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
                      </span>
                    </td>
                    {manage ? (
                      <td>
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => open(w)}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setToggling(w)}
                          >
                            {w.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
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
      {can(access, 'inventory.stock.view') ? <StockSettings /> : null}
      {dialog ? (
        <Dialog
          title={dialog.edit ? tr('تعديل مستودع') : tr('مستودع جديد')}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDialog(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="wh-form"
                className="t-btn t-btn-primary"
                disabled={busy || (!dialog.edit && !form.branchId)}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <form id="wh-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
            {!dialog.edit ? (
              <>
                {branches.error ? <Alert tone="warn" title={branches.error} /> : null}
                <SelectField
                  label={tr('الفرع')}
                  value={form.branchId}
                  onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                  required
                >
                  <option value="">{tr('اختر فرعًا')}</option>
                  {(branches.data ?? [])
                    .filter((b) => b.isActive !== false)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} {b.nameAr}
                      </option>
                    ))}
                </SelectField>
              </>
            ) : null}
            <Field
              label={tr('الرمز')}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              disabled={!!dialog.edit}
              required
              pattern="[0-9A-Za-z._\-]{1,40}"
              title={tr('حروف إنجليزية وأرقام و . _ -')}
              dir="ltr"
            />
            <Field
              label={tr('الاسم بالعربية')}
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
              required
              maxLength={160}
            />
            <Field
              label={tr('الاسم بالإنجليزية')}
              hint={tr('اختياري')}
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
              required
              maxLength={160}
              dir="ltr"
            />
          </form>
        </Dialog>
      ) : null}
      {toggling ? (
        <Confirm
          title={toggling.isActive ? tr('إيقاف مستودع') : tr('تفعيل مستودع')}
          action={toggling.isActive ? tr('إيقاف المستودع') : tr('تفعيل المستودع')}
          danger={toggling.isActive}
          busy={busy}
          onClose={() => setToggling(null)}
          onConfirm={() => void toggle(toggling)}
        >
          {toggling.isActive
            ? tr('لن يقبل «{nameAr}» أي حركة جديدة.', { nameAr: toggling.nameAr })
            : tr('سيعود «{nameAr}» للاستخدام.', { nameAr: toggling.nameAr })}
        </Confirm>
      ) : null}
    </>
  );
}
