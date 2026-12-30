'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { QuickCustomer } from '../journey/quick-customer';
import { CUSTOMERS, type Customer } from '../sales/data';
import { Field, SelectField } from '../ui';

const matches = (c: Customer, q: string) =>
  `${c.nameAr} ${c.nameEn} ${c.code} ${c.phone ?? ''}`
    .toLowerCase()
    .includes(q.trim().toLowerCase());

/** Finds a customer by name or mobile, or adds one on the spot. */
export function GuestPicker({
  customers,
  value,
  label,
  onChange,
}: {
  customers: Customer[];
  value: string;
  label: string;
  onChange: (id: string) => void;
}) {
  const [list, setList] = useState(customers);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  // The list holds the first page only; an older guest is found by name or mobile.
  const find = (q: string) => {
    setSearch(q);
    if (q.trim().length < 2) return;
    void api<Customer[]>(`${CUSTOMERS}?q=${encodeURIComponent(q.trim())}&limit=50`).then(
      (found) =>
        setList((old) => [...old, ...found.filter((c) => !old.some((o) => o.id === c.id))]),
      () => undefined,
    );
  };
  if (adding) {
    return (
      <QuickCustomer
        onCancel={() => setAdding(false)}
        onCreated={(c) => {
          setList([...list, c]);
          onChange(c.id);
          setAdding(false);
        }}
      />
    );
  }
  return (
    <>
      <Field label={tr('بحث عن نزيل')} value={search} onChange={(e) => find(e.target.value)} />
      <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{tr('اختر النزيل')}</option>
        {list
          .filter((c) => c.isActive && (c.id === value || matches(c, search)))
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.nameAr} {c.phone ?? ''}
            </option>
          ))}
      </SelectField>
      <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={() => setAdding(true)}>
        {tr('نزيل جديد')}
      </button>
    </>
  );
}
