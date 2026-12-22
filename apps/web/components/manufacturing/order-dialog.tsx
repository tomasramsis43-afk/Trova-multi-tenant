'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { isQty, latin } from '../inventory/common';
import { DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import { FailureAlert, MFG, useMfgSave, type Options, type OrderDetail } from './data';

/** Plans a production order, or edits a planned one. */
export function OrderDialog({
  order,
  onClose,
  onSaved,
}: {
  order?: OrderDetail;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const options = useLoad(() => api<Options>(`${MFG}/options`), '', MANUFACTURING_ERRORS);
  const [form, setForm] = useState({
    itemId: order?.item.id ?? '',
    plannedQty: order?.plannedQty ?? '',
    warehouseId: order?.warehouse.id ?? '',
    outputWarehouseId:
      order && order.outputWarehouse.id !== order.warehouse.id ? order.outputWarehouse.id : '',
    plannedDate: order?.plannedDate.slice(0, 10) ?? today(),
    notes: order?.notes ?? '',
  });
  const { busy, failure, save } = useMfgSave();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const warehouses = options.data?.warehouses ?? [];
  const warehouseId = form.warehouseId || (warehouses.length === 1 ? warehouses[0]!.id : '');
  const branch = warehouses.find((w) => w.id === warehouseId)?.branchId;
  const outputs = warehouses.filter((w) => w.branchId === branch && w.id !== warehouseId);
  const quantity = latin(form.plannedQty);
  const valid =
    Boolean(options.data && form.itemId && warehouseId && form.plannedDate) && isQty(quantity);

  async function submit() {
    const output = form.outputWarehouseId || warehouseId;
    const values = {
      plannedQty: quantity,
      warehouseId,
      outputWarehouseId: output,
      plannedDate: form.plannedDate,
      notes: form.notes.trim() || null,
    };
    await save(async () => {
      if (!order) {
        const made = await api<{ id: string }>(`${MFG}/orders`, {
          method: 'POST',
          body: { itemId: form.itemId, ...values },
        });
        onSaved(made.id);
        return;
      }
      // Only what changed: a new quantity makes the server scale the materials again.
      const before: typeof values = {
        plannedQty: order.plannedQty,
        warehouseId: order.warehouse.id,
        outputWarehouseId: order.outputWarehouse.id,
        plannedDate: order.plannedDate.slice(0, 10),
        notes: order.notes,
      };
      const body = Object.fromEntries(
        Object.entries(values).filter(([k, v]) => before[k as keyof typeof values] !== v),
      );
      if (Object.keys(body).length) {
        await api(`${MFG}/orders/${order.id}`, { method: 'PATCH', body });
      }
      onSaved(order.id);
    });
  }

  return (
    <Dialog
      wide
      title={order ? 'تعديل أمر الإنتاج' : 'أمر إنتاج جديد'}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void submit()}
          disabled={busy || !valid}
          label={order ? 'حفظ' : 'إنشاء الأمر'}
        />
      }
    >
      <FailureAlert failure={failure} />
      {!options.data ? (
        <Pending error={options.error} retry={options.reload} />
      ) : (
        <div style={grid}>
          {order ? (
            <Field label="المنتج" value={order.item.nameAr} readOnly />
          ) : (
            <SelectField
              label="المنتج"
              value={form.itemId}
              onChange={(e) => set({ itemId: e.target.value })}
            >
              <option value="">اختر منتجًا له وصفة</option>
              {options.data.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} {p.nameAr}
                </option>
              ))}
            </SelectField>
          )}
          <Field
            label="الكمية المطلوبة"
            inputMode="decimal"
            dir="ltr"
            value={form.plannedQty}
            error={quantity && !isQty(quantity) ? 'كمية غير صحيحة' : null}
            onChange={(e) => set({ plannedQty: latin(e.target.value) })}
          />
          <SelectField
            label="مستودع الخامات"
            value={warehouseId}
            onChange={(e) => set({ warehouseId: e.target.value, outputWarehouseId: '' })}
          >
            <option value="">اختر مستودعًا</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="مستودع المنتج التام"
            value={form.outputWarehouseId}
            onChange={(e) => set({ outputWarehouseId: e.target.value })}
          >
            <option value="">نفس مستودع الخامات</option>
            {outputs.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
          <Field
            label="التاريخ المخطط"
            type="date"
            value={form.plannedDate}
            onChange={(e) => set({ plannedDate: e.target.value })}
          />
          <Field
            label="ملاحظات"
            maxLength={1000}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </div>
      )}
    </Dialog>
  );
}
