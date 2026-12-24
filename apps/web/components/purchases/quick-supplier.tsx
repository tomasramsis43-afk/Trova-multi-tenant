'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { Messages, useAction } from '../sales/common';
import { Field } from '../ui';
import type { Supplier } from './types';

const SUPPLIERS = '/v1/purchases/suppliers';
const PAGE = 200;

/** The next free code of the form S-0001, as customers number themselves. */
async function nextCode(skip: number): Promise<string> {
  let last = 0;
  for (let offset = 0; ; offset += PAGE) {
    const rows = await api<{ code: string }[]>(`${SUPPLIERS}?q=S-&limit=${PAGE}&offset=${offset}`);
    last = Math.max(last, ...rows.map((r) => Number(/^S-(\d+)$/.exec(r.code)?.[1] ?? 0)));
    if (rows.length < PAGE) break;
  }
  return `S-${String(last + 1 + skip).padStart(4, '0')}`;
}

async function create(name: string, phone: string): Promise<Supplier> {
  for (let skip = 0; ; skip++) {
    const code = await nextCode(skip);
    try {
      const r = await api<{ id: string }>(SUPPLIERS, {
        method: 'POST',
        body: { code, nameAr: name, nameEn: name, ...(phone ? { phone } : {}) },
      });
      return { id: r.id, code, nameAr: name, nameEn: name, isActive: true } as Supplier;
    } catch (err) {
      // Someone else took the number meanwhile.
      if (!(err instanceof ApiError) || err.code !== 'SUPPLIER_CODE_TAKEN' || skip >= 4) throw err;
    }
  }
}

/** A supplier with a name and a mobile only. Not a form of its own: it sits inside one. */
export function QuickSupplier({
  onCreated,
  onCancel,
}: {
  onCreated: (supplier: Supplier) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const { busy, error, run } = useAction();

  function save() {
    if (!name.trim() || busy) return;
    void run(async () => onCreated(await create(name.trim(), phone.trim())));
  }
  const enter = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    save();
  };

  return (
    <fieldset className="t-stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="t-label">{tr('مورد جديد')}</legend>
      <Messages error={error} />
      <div className="t-line-fields">
        <Field
          label={tr('اسم المورد')}
          maxLength={200}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={enter}
        />
        <Field
          label={tr('جوال المورد (اختياري)')}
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
          {tr('أضف المورد')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onCancel}>
          {tr('إلغاء')}
        </button>
      </div>
    </fieldset>
  );
}
