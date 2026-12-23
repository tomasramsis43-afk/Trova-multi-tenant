'use client';

import { useEffect, useState, type FormEvent } from 'react';
import {
  addressBody,
  AddressFields,
  addressForm,
  EMPTY_ADDRESS,
} from '../../../../components/e-invoicing/address-fields';
import { ID_SCHEME, ID_SCHEME_EG } from '../../../../components/e-invoicing/data';
import { ImportLink } from '../../../../components/import/import-link';
import { MONEY } from '../../../../components/sales/amounts';
import {
  ConfirmDialog,
  fieldGrid,
  latin,
  Messages,
  useAction,
  useLoad,
  useMoney,
} from '../../../../components/sales/common';
import {
  CUSTOMERS,
  PRICE_LISTS,
  type Customer,
  type PriceList,
} from '../../../../components/sales/data';
import { Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';

const EMPTY = {
  code: '',
  nameAr: '',
  nameEn: '',
  vatNumber: '',
  email: '',
  phone: '',
  address: '',
  paymentTermsDays: '0',
  creditLimit: '',
  priceListId: '',
  ...EMPTY_ADDRESS,
  countryCode: '',
  idScheme: '',
  idNumber: '',
};

export default function CustomersPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const manage = can(access, 'sales.customers.manage');
  // A server that has not been redeployed yet refuses the fields it does not know.
  const addresses = access.eInvoicing !== undefined;
  const schemes = !access.eInvoicing
    ? null
    : access.company.countryCode === 'EG'
      ? ID_SCHEME_EG
      : ID_SCHEME;
  // Empty on a server that has no price lists yet, or without the right to see them.
  const [priceLists, setPriceLists] = useState<PriceList[]>([]);
  const seesPrices = can(access, 'sales.invoices.view');
  useEffect(() => {
    if (!seesPrices) return;
    let stop = false;
    api<PriceList[]>(PRICE_LISTS)
      .then((l) => !stop && setPriceLists(Array.isArray(l) ? l : []))
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [seesPrices, access.companyId]);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (search) p.set('q', search);
    if (offset) p.set('offset', String(offset));
    return api<Customer[]>(`${CUSTOMERS}?${p}`);
  };
  const list = useLoad(() => fetchRows(), search);
  const older = useMore(list.data, fetchRows);

  const [editing, setEditing] = useState<Customer | 'new' | null>(null);
  const [toggling, setToggling] = useState<Customer | null>(null);
  const [form, setForm] = useState(EMPTY);
  const { busy, error, notice, run } = useAction();

  function open(c: Customer | 'new') {
    setEditing(c);
    setForm(
      c === 'new'
        ? EMPTY
        : {
            code: c.code,
            nameAr: c.nameAr,
            nameEn: c.nameEn,
            vatNumber: c.vatNumber ?? '',
            email: c.email ?? '',
            phone: c.phone ?? '',
            address: c.address ?? '',
            paymentTermsDays: String(c.paymentTermsDays),
            creditLimit: c.creditLimit ?? '',
            priceListId: c.priceListId ?? '',
            ...addressForm(c),
            countryCode: c.countryCode ?? '',
            idScheme: c.idScheme ?? '',
            idNumber: c.idNumber ?? '',
          },
    );
  }

  const codeOk = editing !== 'new' || /^[0-9A-Za-z._-]{1,40}$/.test(form.code.trim());
  const terms = Number(form.paymentTermsDays || '0');
  const termsOk = /^\d{0,3}$/.test(form.paymentTermsDays) && terms <= 365;
  const limitOk = !form.creditLimit || MONEY.test(form.creditLimit);
  const countryOk = /^([A-Za-z]{2})?$/.test(form.countryCode.trim());
  const idOk = !form.idScheme || /^[0-9A-Za-z]{1,40}$/.test(form.idNumber.trim());
  const valid =
    codeOk && termsOk && limitOk && countryOk && idOk && form.nameAr.trim() && form.nameEn.trim();

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || !editing) return;
    const text = (v: string) => v.trim() || null;
    const fields = {
      nameAr: form.nameAr.trim(),
      nameEn: form.nameEn.trim(),
      vatNumber: text(form.vatNumber),
      email: text(form.email),
      phone: text(form.phone),
      address: text(form.address),
      paymentTermsDays: terms,
      creditLimit: form.creditLimit || null,
      ...(priceLists.length > 0 ? { priceListId: form.priceListId || null } : {}),
      ...(addresses
        ? {
            ...addressBody(form),
            countryCode: text(form.countryCode)?.toUpperCase() ?? null,
            idScheme: form.idScheme || null,
            idNumber: form.idScheme ? form.idNumber.trim() : null,
          }
        : {}),
    };
    const ok = await run(async () => {
      if (editing === 'new') {
        await api(CUSTOMERS, { method: 'POST', body: { ...fields, code: form.code.trim() } });
      } else {
        await api(`${CUSTOMERS}/${editing.id}`, { method: 'PATCH', body: fields });
      }
      return 'حُفظ العميل.';
    });
    if (ok) {
      setEditing(null);
      list.reload();
    }
  }

  async function toggle(c: Customer) {
    await run(async () => {
      await api(`${CUSTOMERS}/${c.id}`, { method: 'PATCH', body: { isActive: !c.isActive } });
      return c.isActive ? 'أوقف العميل.' : 'فُعّل العميل.';
    });
    setToggling(null);
    list.reload();
  }

  const input = (key: keyof typeof EMPTY, label: string, extra: object = {}) => (
    <Field
      label={label}
      value={form[key]}
      onChange={(e) =>
        setForm((f) => ({
          ...f,
          [key]:
            key === 'creditLimit' || key === 'paymentTermsDays'
              ? latin(e.target.value)
              : e.target.value,
        }))
      }
      {...extra}
    />
  );

  return (
    <>
      <div className="t-ph">
        <h1>العملاء</h1>
        {manage ? (
          <div className="t-row t-push">
            <ImportLink kind="customers" />
            <button type="button" className="t-btn t-btn-primary" onClick={() => open('new')}>
              عميل جديد
            </button>
          </div>
        ) : null}
      </div>
      <Messages error={list.error ?? (editing ? null : error)} notice={notice} />
      <section className="t-panel">
        <div className="t-panel-h">
          <input
            className="t-input"
            type="search"
            aria-label="بحث"
            placeholder="بحث بالرمز أو الاسم أو الجوال"
            maxLength={100}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {!older.rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title="لا يوجد عملاء" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرمز</th>
                  <th>الاسم</th>
                  <th>الجوال</th>
                  <th className="n">مهلة السداد</th>
                  <th className="n">الحد الائتماني</th>
                  <th>الحالة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {older.rows.map((c) => (
                  <tr key={c.id}>
                    <td className="t-num">{c.code}</td>
                    <td>{c.nameAr}</td>
                    <td className="t-num">{c.phone ?? ''}</td>
                    <td className="n t-num">{c.paymentTermsDays}</td>
                    <td className="n t-num">{c.creditLimit ? money(c.creditLimit) : '—'}</td>
                    <td>
                      <span className={`t-badge ${c.isActive ? 'is-ok' : 'is-bad'}`}>
                        {c.isActive ? 'نشط' : 'موقوف'}
                      </span>
                    </td>
                    <td>
                      {manage ? (
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => open(c)}
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setToggling(c)}
                          >
                            {c.isActive ? 'إيقاف' : 'تفعيل'}
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
      {editing ? (
        <Dialog
          wide
          title={editing === 'new' ? 'عميل جديد' : `تعديل ${editing.code}`}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setEditing(null)}>
                إلغاء
              </button>
              <button
                type="submit"
                form="customer-form"
                className="t-btn t-btn-primary"
                disabled={busy || !valid}
              >
                حفظ
              </button>
            </>
          }
        >
          <Messages error={error} />
          <form id="customer-form" onSubmit={save} style={fieldGrid}>
            {editing === 'new'
              ? input('code', 'الرمز', {
                  dir: 'ltr',
                  maxLength: 40,
                  error: form.code && !codeOk ? 'حروف لاتينية وأرقام و . _ - فقط' : null,
                })
              : null}
            {input('nameAr', 'الاسم بالعربية', { maxLength: 200 })}
            {input('nameEn', 'الاسم بالإنجليزية', { maxLength: 200, dir: 'ltr' })}
            {input('vatNumber', 'الرقم الضريبي', { maxLength: 40, dir: 'ltr' })}
            {input('email', 'البريد الإلكتروني', { type: 'email', dir: 'ltr' })}
            {input('phone', 'الجوال', { maxLength: 40, dir: 'ltr' })}
            {input('address', 'العنوان', { maxLength: 500 })}
            {input('paymentTermsDays', 'مهلة السداد (أيام)', {
              inputMode: 'numeric',
              error: termsOk ? null : 'من 0 إلى 365',
            })}
            {input('creditLimit', 'الحد الائتماني (اختياري)', {
              inputMode: 'decimal',
              dir: 'ltr',
              error: limitOk ? null : 'مبلغ غير صحيح',
            })}
            {priceLists.length > 0 ? (
              <SelectField
                label="قائمة الأسعار"
                value={form.priceListId}
                onChange={(e) => setForm((f) => ({ ...f, priceListId: e.target.value }))}
              >
                <option value="">السعر الأساسي</option>
                {priceLists
                  .filter((l) => l.isActive || l.id === form.priceListId)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
              </SelectField>
            ) : null}
            {addresses ? (
              <>
                <AddressFields
                  value={form}
                  onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
                />
                {input('countryCode', 'رمز الدولة (لعميل خارج بلد الشركة)', {
                  dir: 'ltr',
                  maxLength: 2,
                  placeholder: access.company.countryCode,
                  error: countryOk ? null : 'حرفان لاتينيان مثل AE',
                })}
              </>
            ) : null}
            {schemes ? (
              <>
                <SelectField
                  label="هوية أخرى للفاتورة الإلكترونية"
                  value={form.idScheme}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      idScheme: e.target.value,
                      idNumber: e.target.value ? f.idNumber : '',
                    }))
                  }
                >
                  <option value="">بدون</option>
                  {Object.entries(schemes).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </SelectField>
                {form.idScheme
                  ? input('idNumber', 'رقم الهوية', {
                      dir: 'ltr',
                      maxLength: 40,
                      error: form.idNumber && !idOk ? 'حروف لاتينية وأرقام فقط' : null,
                    })
                  : null}
              </>
            ) : null}
          </form>
        </Dialog>
      ) : null}
      {toggling ? (
        <ConfirmDialog
          title={toggling.isActive ? 'إيقاف العميل' : 'تفعيل العميل'}
          confirm={toggling.isActive ? 'إيقاف' : 'تفعيل'}
          danger={toggling.isActive}
          busy={busy}
          onClose={() => setToggling(null)}
          onConfirm={() => void toggle(toggling)}
        >
          {toggling.isActive
            ? `لن تصدر فواتير جديدة للعميل ${toggling.nameAr} بعد إيقافه.`
            : `سيعود العميل ${toggling.nameAr} متاحًا للبيع.`}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
