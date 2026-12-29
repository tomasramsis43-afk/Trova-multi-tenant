'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { grid, useLoad } from '../purchases/common';
import { Field, SelectField } from '../ui';
import { CLN, type SupplyItems } from './data';

/** Gives a stock item to a patient in a bed; from a medication order with its item chosen. */
export function GiveSupply({
  id,
  busy,
  send,
  from: order,
  onGiven,
}: {
  id: string;
  busy: boolean;
  send: (path: string, body: object) => Promise<boolean>;
  from?: { medOrderId: string; itemId: string; itemName: string };
  onGiven?: () => void;
}) {
  const [q, setQ] = useState(order?.itemName ?? '');
  const found = useLoad(
    () =>
      api<SupplyItems>(
        `${CLN}/admissions/${id}/supply-items${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
      ),
    q.trim(),
    CLINIC_ERRORS,
  );
  const [item, setItem] = useState(order?.itemId ?? '');
  const [warehouse, setWarehouse] = useState('');
  const [qty, setQty] = useState('1');
  const [lot, setLot] = useState('');
  // One number for one give: sending it again after a lost answer gives once.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const picked = found.data?.items.find((i) => i.id === item);
  const from = warehouse || found.data?.warehouses[0]?.id || '';
  const qtyOk = /^\d{1,9}(\.\d{1,4})?$/.test(qty) && Number(qty) > 0;
  return (
    <>
      <div style={grid}>
        <Field label={tr('ابحث عن صنف')} value={q} onChange={(e) => setQ(e.target.value)} />
        <SelectField label={tr('الصنف')} value={item} onChange={(e) => setItem(e.target.value)}>
          <option value="">{tr('اختر')}</option>
          {found.data?.items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.nameAr}
            </option>
          ))}
        </SelectField>
        {(found.data?.warehouses.length ?? 0) > 1 ? (
          <SelectField
            label={tr('من مستودع')}
            value={from}
            onChange={(e) => setWarehouse(e.target.value)}
          >
            {found.data!.warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.nameAr}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Field
          label={tr('الكمية')}
          inputMode="decimal"
          dir="ltr"
          value={qty}
          onChange={(e) => setQty(latin(e.target.value))}
        />
        {picked && picked.tracking !== 'none' ? (
          <Field label={tr('رقم التشغيلة')} value={lot} onChange={(e) => setLot(e.target.value)} />
        ) : null}
      </div>
      <button
        type="button"
        className="t-btn t-btn-secondary"
        disabled={busy || !picked || !from || !qtyOk || (picked.tracking !== 'none' && !lot.trim())}
        onClick={() =>
          void send(`admissions/${id}/supplies`, {
            requestId,
            itemId: item,
            warehouseId: from,
            qty,
            ...(picked!.tracking === 'none' ? {} : { lotCode: lot.trim() }),
            ...(order ? { medOrderId: order.medOrderId } : {}),
          }).then((ok) => {
            if (ok) {
              setItem('');
              setQty('1');
              setLot('');
              setRequestId(crypto.randomUUID());
              onGiven?.();
            }
          })
        }
      >
        {tr('صرف', undefined, 'supplies')}
      </button>
    </>
  );
}
