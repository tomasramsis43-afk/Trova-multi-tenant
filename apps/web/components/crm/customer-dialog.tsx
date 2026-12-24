'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { fieldGrid, Messages, Segments, useAction } from '../sales/common';
import { CUSTOMERS, customerLabel, useSearchList, type Customer } from '../sales/data';
import { Dialog, Field, SelectField } from '../ui';
import { canSell, LEADS, type LeadDetail } from './data';
import { tr } from '../../lib/i18n';

type Mode = 'new' | 'existing';

/** Turns an opportunity into a customer: a new one from its details, or one already there. */
export function CustomerDialog({
  lead,
  onClose,
  onSaved,
}: {
  lead: LeadDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const mayCreate = canSell(access, 'sales.customers.manage');
  const mayPick = canSell(access, 'sales.customers.view');
  const [mode, setMode] = useState<Mode>(mayCreate ? 'new' : 'existing');
  const [form, setForm] = useState({
    code: '',
    nameAr: lead.contactName ?? '',
    nameEn: '',
    phone: lead.phone ?? '',
    email: lead.email ?? '',
  });
  const [customerId, setCustomerId] = useState('');
  const { busy, error, run } = useAction();
  const codeOk = /^[0-9A-Za-z._-]{1,40}$/.test(form.code.trim());
  const valid = mode === 'existing' ? Boolean(customerId) : codeOk && Boolean(form.nameAr.trim());

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    await run(async () => {
      const path = `${LEADS}/${lead.id}/customer`;
      if (mode === 'existing') {
        await api(path, { method: 'PUT', body: { customerId } });
      } else {
        const body = {
          code: form.code.trim(),
          nameAr: form.nameAr.trim(),
          // Left empty, the Arabic name stands for both.
          nameEn: form.nameEn.trim() || form.nameAr.trim(),
          phone: form.phone.trim() || null,
          email: form.email.trim() || null,
        };
        await api(path, { method: 'POST', body });
      }
      onSaved();
    });
  }

  const input = (key: keyof typeof form, label: string, extra: object = {}) => (
    <Field
      label={label}
      value={form[key]}
      onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      {...extra}
    />
  );

  return (
    <Dialog
      wide
      title={tr('عميل الفرصة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="lead-customer-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            {mode === 'new' ? tr('إنشاء العميل') : tr('ربط العميل')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      {mayCreate && mayPick ? (
        <Segments<Mode>
          label={tr('العميل')}
          value={mode}
          onChange={setMode}
          options={[
            ['new', tr('عميل جديد')],
            ['existing', tr('عميل موجود')],
          ]}
        />
      ) : null}
      <form id="lead-customer-form" onSubmit={save} style={fieldGrid}>
        {mode === 'new' ? (
          <>
            {input('code', tr('رمز العميل'), {
              dir: 'ltr',
              maxLength: 40,
              error: form.code && !codeOk ? tr('حروف لاتينية وأرقام و . _ - فقط') : null,
            })}
            {input('nameAr', tr('الاسم بالعربية'), { maxLength: 200 })}
            {input('nameEn', tr('الاسم بالإنجليزية'), {
              maxLength: 200,
              dir: 'ltr',
              hint: tr('اختياري'),
            })}
            {input('phone', tr('الجوال'), { maxLength: 40, dir: 'ltr' })}
            {input('email', tr('البريد الإلكتروني'), { type: 'email', dir: 'ltr' })}
          </>
        ) : (
          <PickCustomer value={customerId} onChange={setCustomerId} />
        )}
      </form>
    </Dialog>
  );
}

function PickCustomer({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const customers = useSearchList<Customer>(CUSTOMERS);
  return (
    <>
      <Field
        label={tr('بحث عن عميل')}
        placeholder={tr('الرمز أو الاسم أو الجوال')}
        maxLength={100}
        hint={customers.error}
        onChange={(e) => void customers.search(e.target.value)}
      />
      <SelectField label={tr('العميل')} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{tr('اختر العميل')}</option>
        {customers.rows
          .filter((c) => c.isActive)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {customerLabel(c)}
            </option>
          ))}
      </SelectField>
    </>
  );
}
