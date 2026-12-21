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
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>فئات الأصول</h1>
          <p className="t-muted">{list.data ? `${list.data.length} فئة` : ' '}</p>
        </div>
        {can(access, 'fixed_assets.assets.manage') ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setNotice(null);
                setOpen(true);
              }}
            >
              فئة جديدة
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
          <Empty title="لا توجد فئات" icon="info">
            أنشئ فئة قبل تسجيل الأصول.
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرمز</th>
                  <th>الاسم</th>
                  <th>طريقة الإهلاك</th>
                  <th className="n">العمر (شهر)</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((c) => (
                  <tr key={c.id}>
                    <td className="t-num">{c.code}</td>
                    <td>{c.nameAr}</td>
                    <td>{METHOD[c.method]}</td>
                    <td className="n t-num">{c.usefulLifeMonths}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {open ? (
        <NewCategory
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            setNotice('أُنشئت الفئة.');
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function NewCategory({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const accounts = useLoad(loadAccounts, '', ASSETS_ERRORS);
  const [f, setF] = useState(EMPTY);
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
      await api('/v1/fixed-assets/categories', {
        method: 'POST',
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
      title="فئة أصول جديدة"
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !valid} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!accounts.data ? (
        <Pending error={accounts.error} retry={accounts.reload} />
      ) : (
        <div style={grid}>
          <Field
            label="الرمز"
            dir="ltr"
            maxLength={40}
            value={f.code}
            onChange={(e) => set({ code: e.target.value })}
          />
          <Field
            label="الاسم بالعربية"
            maxLength={200}
            value={f.nameAr}
            onChange={(e) => set({ nameAr: e.target.value })}
          />
          <Field
            label="الاسم بالإنجليزية"
            dir="ltr"
            maxLength={200}
            value={f.nameEn}
            onChange={(e) => set({ nameEn: e.target.value })}
          />
          <SelectField
            label="طريقة الإهلاك"
            value={f.method}
            onChange={(e) => set({ method: e.target.value as Category['method'] })}
          >
            {Object.entries(METHOD).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </SelectField>
          <Field
            label="العمر الإنتاجي بالأشهر"
            inputMode="numeric"
            dir="ltr"
            value={f.life}
            onChange={(e) => set({ life: e.target.value })}
          />
          <SelectField
            label="حساب الأصل"
            value={f.assetAccountId}
            onChange={(e) => set({ assetAccountId: e.target.value })}
          >
            <AccountOptions accounts={accounts.data} types={['asset']} />
          </SelectField>
          <SelectField
            label="حساب مجمع الإهلاك"
            value={f.accumulatedAccountId}
            onChange={(e) => set({ accumulatedAccountId: e.target.value })}
          >
            <AccountOptions accounts={accounts.data} types={['asset']} />
          </SelectField>
          <SelectField
            label="حساب مصروف الإهلاك"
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
