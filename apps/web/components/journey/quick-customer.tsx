'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { CUSTOMERS, type Customer } from '../sales/data';
import { Messages, useAction } from '../sales/common';
import { Field } from '../ui';
import { tr } from '../../lib/i18n';

const PAGE = 200;

/** The next free code of the form C-0001, as projects and equipment number themselves. */
async function nextCode(skip: number): Promise<string> {
  let last = 0;
  // Every page: the list is in the order of the code, so the last number is at its end.
  for (let offset = 0; ; offset += PAGE) {
    const rows = await api<{ code: string }[]>(`${CUSTOMERS}?q=C-&limit=${PAGE}&offset=${offset}`);
    last = Math.max(last, ...rows.map((r) => Number(/^C-(\d+)$/.exec(r.code)?.[1] ?? 0)));
    if (rows.length < PAGE) break;
  }
  return `C-${String(last + 1 + skip).padStart(4, '0')}`;
}

export async function createCustomer(name: string, phone: string): Promise<Customer> {
  for (let skip = 0; ; skip++) {
    const code = await nextCode(skip);
    try {
      const r = await api<{ id: string; code: string }>(CUSTOMERS, {
        method: 'POST',
        body: { code, nameAr: name, nameEn: name, ...(phone ? { phone } : {}) },
      });
      return { id: r.id, code, nameAr: name, nameEn: name, phone, isActive: true } as Customer;
    } catch (err) {
      // Someone else took the number meanwhile.
      if (!(err instanceof ApiError) || err.code !== 'CUSTOMER_CODE_TAKEN' || skip >= 4) throw err;
    }
  }
}

/** A customer with a name and a mobile only. Not a form of its own: it sits inside others. */
export function QuickCustomer({
  onCreated,
  onCancel,
}: {
  onCreated: (customer: Customer) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const { busy, error, run } = useAction();

  function save() {
    if (!name.trim() || busy) return;
    void run(async () => onCreated(await createCustomer(name.trim(), phone.trim())));
  }
  const enter = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    save();
  };

  return (
    <fieldset className="t-stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="t-label">{tr('عميل جديد')}</legend>
      <Messages error={error} />
      <div className="t-line-fields">
        <Field
          label={tr('اسم العميل')}
          maxLength={200}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={enter}
        />
        <Field
          label={tr('جوال العميل')}
          type="tel"
          dir="ltr"
          maxLength={40}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          onKeyDown={enter}
        />
      </div>
      <div className="t-row">
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || !name.trim()}
          onClick={save}
        >
          {tr('أضف العميل')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onCancel}>
          {tr('إلغاء')}
        </button>
      </div>
    </fieldset>
  );
}
