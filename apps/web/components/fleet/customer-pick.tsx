'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { QuickCustomer } from '../journey/quick-customer';
import { CUSTOMERS, type Customer } from '../sales/data';
import { Field, SelectField } from '../ui';

const matches = (c: Customer, q: string) =>
  `${c.nameAr} ${c.nameEn} ${c.code} ${c.phone ?? ''}`
    .toLowerCase()
    .includes(q.trim().toLowerCase());

/** The customer of a trip or a booking: found by name or mobile, or added on the spot. */
export function CustomerPick({
  customers,
  value,
  onChange,
}: {
  customers: Customer[];
  value: string;
  onChange: (id: string) => void;
}) {
  const { access } = useSession();
  const [list, setList] = useState(customers);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  // The list holds the first page only; an older customer is asked for by name or mobile.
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
          setList((old) => [...old, c]);
          onChange(c.id);
          setSearch('');
          setAdding(false);
        }}
      />
    );
  }
  return (
    <>
      <Field label={tr('بحث عن عميل')} value={search} onChange={(e) => find(e.target.value)} />
      <SelectField label={tr('العميل')} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{tr('اختر')}</option>
        {list
          .filter((c) => c.id === value || (c.isActive && matches(c, search)))
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.nameAr}
            </option>
          ))}
      </SelectField>
      {canCompany(access, 'sales.customers.manage') ? (
        <button
          type="button"
          className="t-btn t-btn-ghost t-btn-sm"
          onClick={() => setAdding(true)}
        >
          {tr('عميل جديد')}
        </button>
      ) : null}
    </>
  );
}
