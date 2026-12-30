'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { latin } from '../inventory/common';
import { useLoad } from '../purchases/common';
import { Alert, Field } from '../ui';
import { MNT, type PlannedPart } from './data';

type Choice = { id: string; sku: string; nameAr: string; baseUnit: string };

/** The parts a plan replaces every time, picked from stock. */
export function PlanParts({
  parts,
  onChange,
}: {
  parts: PlannedPart[];
  onChange: (parts: PlannedPart[]) => void;
}) {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const found = useLoad(
    () =>
      search
        ? api<Choice[]>(`${MNT}/plan-parts?${new URLSearchParams({ q: search })}`)
        : Promise.resolve([]),
    search,
    MAINTENANCE_ERRORS,
  );
  const left = (found.data ?? []).filter((c) => !parts.some((p) => p.itemId === c.id));
  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <Field
        label={tr('قطع تُستبدل في كل مرة (اختياري)')}
        type="search"
        placeholder={tr('اسم الصنف أو رمزه')}
        maxLength={100}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {found.error ? <Alert tone="bad" title={found.error} /> : null}
      <div className="t-row mnt-hits">
        {search
          ? left.map((c) => (
              <button
                key={c.id}
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                disabled={parts.length >= 30}
                onClick={() => {
                  onChange([...parts, { ...c, itemId: c.id, qty: '1' }]);
                  setQ('');
                  setSearch('');
                }}
              >
                {c.sku} {c.nameAr}
              </button>
            ))
          : null}
      </div>
      {parts.map((p) => (
        <div key={p.itemId} className="t-row">
          <Field
            label={tr('كمية {nameAr} ({baseUnit})', { nameAr: p.nameAr, baseUnit: p.baseUnit })}
            inputMode="decimal"
            dir="ltr"
            value={p.qty}
            onChange={(e) =>
              onChange(
                parts.map((x) =>
                  x.itemId === p.itemId ? { ...x, qty: latin(e.target.value) } : x,
                ),
              )
            }
          />
          <button
            type="button"
            className="t-btn t-btn-danger-quiet t-btn-sm"
            onClick={() => onChange(parts.filter((x) => x.itemId !== p.itemId))}
          >
            {tr('حذف {name}', { name: p.nameAr })}
          </button>
        </div>
      ))}
    </div>
  );
}
