'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { latin } from '../inventory/common';
import { DialogButtons, grid, isPrice, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { FailureAlert, MFG, useMfgSave, type OrderDetail } from './data';

interface BillOptions {
  items: { id: string; name: string }[];
  taxCodes: { id: string; name: string; rate: string }[];
}

/** The subcontractor's charge for an order, saved as a draft purchase invoice. */
export function BillDialog({
  order,
  onClose,
  onSaved,
}: {
  order: OrderDetail;
  onClose: () => void;
  onSaved: (invoiceId: string) => void;
}) {
  const options = useLoad(
    () => api<BillOptions>(`${MFG}/subcontract-options`),
    'subcontract-options',
    MANUFACTURING_ERRORS,
  );
  const [form, setForm] = useState({
    itemId: '',
    taxCodeId: '',
    supplierRef: '',
    date: today(),
    amount: order.labourCost ?? '',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, failure, save } = useMfgSave();
  const amount = latin(form.amount);
  const valid =
    Boolean(form.itemId && form.taxCodeId && form.date && form.supplierRef.trim()) &&
    isPrice(amount) &&
    /[1-9]/.test(amount);

  return (
    <Dialog
      wide
      title={tr('فاتورة المورد المُصنِّع')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          label={tr('إنشاء مسودة الفاتورة')}
          onSave={() =>
            void save(async () => {
              const made = await api<{ id: string }>(
                `${MFG}/orders/${order.id}/subcontract-invoice`,
                {
                  method: 'POST',
                  body: { ...form, supplierRef: form.supplierRef.trim(), amount },
                },
              );
              onSaved(made.id);
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      {!options.data ? (
        <Pending error={options.error} retry={options.reload} />
      ) : (
        <>
          {!options.data.items.length ? (
            <Alert tone="info">
              {tr('أضف صنف خدمة (غير مخزني) لأجر التصنيع من شاشة الأصناف.')}
            </Alert>
          ) : null}
          <div style={grid}>
            <SelectField
              label={tr('بند الخدمة')}
              value={form.itemId}
              onChange={(e) => set({ itemId: e.target.value })}
            >
              <option value="">{tr('اختر صنفًا')}</option>
              {options.data.items.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('رمز الضريبة')}
              value={form.taxCodeId}
              onChange={(e) => set({ taxCodeId: e.target.value })}
            >
              <option value="">{tr('اختر رمز الضريبة')}</option>
              {options.data.taxCodes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.rate}%)
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('المبلغ قبل الضريبة')}
              inputMode="decimal"
              dir="ltr"
              value={form.amount}
              onChange={(e) => set({ amount: latin(e.target.value) })}
            />
            <Field
              label={tr('رقم فاتورة المورد')}
              maxLength={60}
              value={form.supplierRef}
              onChange={(e) => set({ supplierRef: e.target.value })}
            />
            <Field
              label={tr('تاريخ الفاتورة')}
              type="date"
              value={form.date}
              onChange={(e) => set({ date: e.target.value })}
            />
          </div>
        </>
      )}
    </Dialog>
  );
}
