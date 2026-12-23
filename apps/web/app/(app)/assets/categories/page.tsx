'use client';

import { useState } from 'react';
import { METHOD, type Category } from '../../../../components/assets/types';
import {
  AccountOptions,
  DialogButtons,
  Pending,
  errorText,
  grid,
  loadAccounts,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { ASSETS_ERRORS } from '../../../../lib/messages/assets';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr, nameOf } from '../../../../lib/i18n';

const EMPTY = {
  code: '',
  nameAr: '',
  nameEn: '',
  method: 'straight_line' as Category['method'],
  life: '60',
  assetAccountId: '',
  accumulatedAccountId: '',
  expenseAccountId: '',
};

export default function AssetCategoriesPage() {
  const { access } = useSession();
  const list = useLoad(() => api<Category[]>('/v1/fixed-assets/categories'), '', ASSETS_ERRORS);
  const [open, setOpen] = useState<Category | 'new' | null>(null);
  const manage = can(access, 'fixed_assets.assets.manage');
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('فئات الأصول')}</h1>
          <p className="t-muted">
            {list.data
              ? tr('{n} فئة', { n: list.data.length }, list.data.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setNotice(null);
                setOpen('new');
              }}
            >
              {tr('فئة جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      <section className="t-panel">
        {!list.data ? (
          list.error ? (
            <Pending error={list.error} retry={list.reload} />
          ) : (
            <Loading />
          )
        ) : list.data.length === 0 ? (
          <Empty title={tr('لا توجد فئات')} icon="info">
            {tr('أنشئ فئة قبل تسجيل الأصول.')}
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('طريقة الإهلاك')}</th>
                  <th className="n">{tr('العمر (شهر)')}</th>
                  {manage ? <th aria-label={tr('إجراءات')} /> : null}
                </tr>
              </thead>
              <tbody>
                {list.data.map((c) => (
                  <tr key={c.id}>
                    <td className="t-num">{c.code}</td>
                    <td>{nameOf(c)}</td>
                    <td>{tr(METHOD[c.method])}</td>
                    <td className="n t-num">{c.usefulLifeMonths}</td>
                    {manage ? (
                      <td className="n">
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          aria-label={tr('تعديل {name}', { name: nameOf(c) })}
                          onClick={() => {
                            setNotice(null);
                            setOpen(c);
                          }}
                        >
                          {tr('تعديل')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {open ? (
        <CategoryDialog
          category={open === 'new' ? null : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setNotice(open === 'new' ? tr('أُنشئت الفئة.') : tr('حُفظت الفئة.'));
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function CategoryDialog({
  category,
  onClose,
  onSaved,
}: {
  category: Category | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const accounts = useLoad(loadAccounts, '', ASSETS_ERRORS);
  const [f, setF] = useState(() =>
    category ? { ...category, life: String(category.usefulLifeMonths) } : EMPTY,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof EMPTY>) => setF((x) => ({ ...x, ...patch }));
  const life = Number(f.life);
  const valid =
    /^[0-9A-Za-z._-]{1,40}$/.test(f.code.trim()) &&
    !!f.nameAr.trim() &&
    !!f.nameEn.trim() &&
    /^\d{1,4}$/.test(f.life) &&
    life >= 1 &&
    life <= 1200 &&
    !!f.assetAccountId &&
    !!f.accumulatedAccountId &&
    !!f.expenseAccountId;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/fixed-assets/categories${category ? `/${category.id}` : ''}`, {
        method: category ? 'PUT' : 'POST',
        body: {
          code: f.code.trim(),
          nameAr: f.nameAr.trim(),
          nameEn: f.nameEn.trim(),
          method: f.method,
          usefulLifeMonths: life,
          assetAccountId: f.assetAccountId,
          accumulatedAccountId: f.accumulatedAccountId,
          expenseAccountId: f.expenseAccountId,
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, ASSETS_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={category ? tr('تعديل {name}', { name: nameOf(category) }) : tr('فئة أصول جديدة')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !valid} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {category ? (
        <p className="t-muted">
          {tr(
            'طريقة الإهلاك والعمر الجديدان للأصول التي تُسجَّل بعد التعديل، ولا يتغيران للأصول المسجلة. وحساب المصروف الجديد يبدأ من الإهلاك القادم.',
          )}
        </p>
      ) : null}
      {!accounts.data ? (
        <Pending error={accounts.error} retry={accounts.reload} />
      ) : (
        <div style={grid}>
          <Field
            label={tr('الرمز')}
            dir="ltr"
            maxLength={40}
            value={f.code}
            onChange={(e) => set({ code: e.target.value })}
          />
          <Field
            label={tr('الاسم بالعربية')}
            maxLength={200}
            value={f.nameAr}
            onChange={(e) => set({ nameAr: e.target.value })}
          />
          <Field
            label={tr('الاسم بالإنجليزية')}
            dir="ltr"
            maxLength={200}
            value={f.nameEn}
            onChange={(e) => set({ nameEn: e.target.value })}
          />
          <SelectField
            label={tr('طريقة الإهلاك')}
            value={f.method}
            onChange={(e) => set({ method: e.target.value as Category['method'] })}
          >
            {Object.entries(METHOD).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('العمر الإنتاجي بالأشهر')}
            inputMode="numeric"
            dir="ltr"
            value={f.life}
            onChange={(e) => set({ life: e.target.value })}
          />
          <SelectField
            label={tr('حساب الأصل')}
            value={f.assetAccountId}
            onChange={(e) => set({ assetAccountId: e.target.value })}
          >
            <AccountOptions accounts={accounts.data} types={['asset']} />
          </SelectField>
          <SelectField
            label={tr('حساب مجمع الإهلاك')}
            value={f.accumulatedAccountId}
            onChange={(e) => set({ accumulatedAccountId: e.target.value })}
          >
            <AccountOptions accounts={accounts.data} types={['asset']} />
          </SelectField>
          <SelectField
            label={tr('حساب مصروف الإهلاك')}
            value={f.expenseAccountId}
            onChange={(e) => set({ expenseAccountId: e.target.value })}
          >
            <AccountOptions accounts={accounts.data} types={['expense']} />
          </SelectField>
        </div>
      )}
    </Dialog>
  );
}
