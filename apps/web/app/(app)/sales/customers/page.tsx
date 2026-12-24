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
import { tr } from '../../../../lib/i18n';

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
  // Customers have no branch: a branch user reads them, without the credit limit.
  const companyWide = (p: string) => !access.branchOnly?.includes(p);
  const manage = can(access, 'sales.customers.manage') && companyWide('sales.customers.manage');
  const limits = companyWide('sales.customers.view');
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
  const valid = codeOk && termsOk && limitOk && countryOk && idOk && form.nameAr.trim();

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || !editing) return;
    const text = (v: string) => v.trim() || null;
    const fields = {
      nameAr: form.nameAr.trim(),
      // Left empty, the Arabic name stands for both.
      nameEn: form.nameEn.trim() || form.nameAr.trim(),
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
      return tr('حُفظ العميل.');
    });
    if (ok) {
      setEditing(null);
      list.reload();
    }
  }

  async function toggle(c: Customer) {
    await run(async () => {
      await api(`${CUSTOMERS}/${c.id}`, { method: 'PATCH', body: { isActive: !c.isActive } });
      return c.isActive ? tr('أوقف العميل.') : tr('فُعّل العميل.');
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
        <h1>{tr('العملاء')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <ImportLink kind="customers" />
            <button type="button" className="t-btn t-btn-primary" onClick={() => open('new')}>
              {tr('عميل جديد')}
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
            aria-label={tr('بحث')}
            placeholder={tr('بحث بالرمز أو الاسم أو الجوال')}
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
          <Empty title={tr('لا يوجد عملاء')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('الجوال')}</th>
                  <th className="n">{tr('مهلة السداد')}</th>
                  {limits ? <th className="n">{tr('الحد الائتماني')}</th> : null}
                  <th>{tr('الحالة')}</th>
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
                    {limits ? (
                      <td className="n t-num">{c.creditLimit ? money(c.creditLimit) : '—'}</td>
                    ) : null}
                    <td>
                      <span className={`t-badge ${c.isActive ? 'is-ok' : 'is-bad'}`}>
                        {c.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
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
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setToggling(c)}
                          >
                            {c.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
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
          title={editing === 'new' ? tr('عميل جديد') : tr('تعديل {code}', { code: editing.code })}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setEditing(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="customer-form"
                className="t-btn t-btn-primary"
                disabled={busy || !valid}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <Messages error={error} />
          <form id="customer-form" onSubmit={save} style={fieldGrid}>
            {editing === 'new'
              ? input('code', tr('الرمز'), {
                  dir: 'ltr',
                  maxLength: 40,
                  error: form.code && !codeOk ? tr('حروف لاتينية وأرقام و . _ - فقط') : null,
                })
              : null}
            {input('nameAr', tr('الاسم بالعربية'), { maxLength: 200 })}
            {input('nameEn', tr('الاسم بالإنجليزية'), {
              maxLength: 200,
              dir: 'ltr',
              hint: tr('اختياري'),
            })}
            {input('vatNumber', tr('الرقم الضريبي'), { maxLength: 40, dir: 'ltr' })}
            {input('email', tr('البريد الإلكتروني'), { type: 'email', dir: 'ltr' })}
            {input('phone', tr('الجوال'), { maxLength: 40, dir: 'ltr' })}
            {input('address', tr('العنوان'), { maxLength: 500 })}
            {input('paymentTermsDays', tr('مهلة السداد (أيام)'), {
              inputMode: 'numeric',
              error: termsOk ? null : tr('من 0 إلى 365'),
            })}
            {input('creditLimit', tr('الحد الائتماني (اختياري)'), {
              inputMode: 'decimal',
              dir: 'ltr',
              error: limitOk ? null : tr('مبلغ غير صحيح'),
            })}
            {priceLists.length > 0 ? (
              <SelectField
                label={tr('قائمة الأسعار')}
                value={form.priceListId}
                onChange={(e) => setForm((f) => ({ ...f, priceListId: e.target.value }))}
              >
                <option value="">{tr('السعر الأساسي')}</option>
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
                {input('countryCode', tr('رمز الدولة (لعميل خارج بلد الشركة)'), {
                  dir: 'ltr',
                  maxLength: 2,
                  placeholder: access.company.countryCode,
                  error: countryOk ? null : tr('حرفان لاتينيان مثل AE'),
                })}
              </>
            ) : null}
            {schemes ? (
              <>
                <SelectField
                  label={tr('هوية أخرى للفاتورة الإلكترونية')}
                  value={form.idScheme}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      idScheme: e.target.value,
                      idNumber: e.target.value ? f.idNumber : '',
                    }))
                  }
                >
                  <option value="">{tr('بدون')}</option>
                  {Object.entries(schemes).map(([k, v]) => (
                    <option key={k} value={k}>
                      {tr(v)}
                    </option>
                  ))}
                </SelectField>
                {form.idScheme
                  ? input('idNumber', tr('رقم الهوية'), {
                      dir: 'ltr',
                      maxLength: 40,
                      error: form.idNumber && !idOk ? tr('حروف لاتينية وأرقام فقط') : null,
                    })
                  : null}
              </>
            ) : null}
          </form>
        </Dialog>
      ) : null}
      {toggling ? (
        <ConfirmDialog
          title={toggling.isActive ? tr('إيقاف العميل') : tr('تفعيل العميل')}
          confirm={toggling.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
          danger={toggling.isActive}
          busy={busy}
          onClose={() => setToggling(null)}
          onConfirm={() => void toggle(toggling)}
        >
          {toggling.isActive
            ? tr('لن تصدر فواتير جديدة للعميل {nameAr} بعد إيقافه.', { nameAr: toggling.nameAr })
            : tr('سيعود العميل {nameAr} متاحًا للبيع.', { nameAr: toggling.nameAr })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
