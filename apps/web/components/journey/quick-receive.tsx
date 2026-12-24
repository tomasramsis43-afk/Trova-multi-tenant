'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { can, canCompany, type Access } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { FailureAlert, MNT, useMntSave, type Options } from '../maintenance/data';
import { Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import { QuickCustomer } from './quick-customer';
import { tr } from '../../lib/i18n';

/** Taking a device in writes a record of it and an order, so it takes the right to both. */
export const mayReceive = (access: Access) =>
  access.modules.includes('maintenance') &&
  canCompany(access, 'maintenance.equipment.manage') &&
  (canCompany(access, 'maintenance.orders.manage') ||
    canCompany(access, 'maintenance.orders.report'));

/** The shop's everyday job: whose device it is, what it is and what is wrong with it. */
export function QuickReceive({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { access } = useSession();
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const [customerId, setCustomer] = useState('');
  const [added, setAdded] = useState<{ id: string; nameAr: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [branch, setBranch] = useState('');
  const [device, setDevice] = useState('');
  const [serial, setSerial] = useState('');
  const [problem, setProblem] = useState('');
  const [dueDate, setDue] = useState('');
  const [urgent, setUrgent] = useState(false);
  const { busy, failure, save } = useMntSave();
  // The device already written by a try whose order failed: it is not written twice.
  const made = useRef<{ key: string; id: string } | null>(null);

  const customers = [
    ...(added ? [added] : []),
    ...(options.data?.customers ?? []).filter((c) => c.id !== added?.id),
  ];
  const branches = options.data?.branches ?? [];
  const branchId = branch || branches[0]?.id || '';
  const mayAdd = canCompany(access, 'sales.customers.manage') && access.modules.includes('sales');
  const manage = can(access, 'maintenance.orders.manage');
  const valid = Boolean(customerId && branchId && device.trim() && problem.trim());

  const submit = () =>
    save(async () => {
      const key = JSON.stringify([customerId, branchId, device.trim(), serial.trim()]);
      if (made.current?.key !== key) {
        const equipment = await api<{ id: string }>(`${MNT}/equipment`, {
          method: 'POST',
          body: {
            name: device.trim(),
            branchId,
            customerId,
            serialNo: serial.trim() || undefined,
          },
        });
        made.current = { key, id: equipment.id };
      }
      const order = await api<{ id: string }>(`${MNT}/orders`, {
        method: 'POST',
        body: {
          equipmentId: made.current.id,
          title: problem.trim(),
          urgent,
          dueDate: manage && dueDate ? dueDate : undefined,
        },
      });
      router.push(`/maintenance/orders/${order.id}`);
      onClose();
    });

  return (
    <Dialog
      wide
      title={tr('استلم جهاز')}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
            onClick={() => void submit()}
          >
            {tr('استلمته')}
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
        </>
      }
    >
      <FailureAlert failure={failure} />
      {!options.data ? (
        <Pending error={options.error} retry={options.reload} />
      ) : (
        <div className="t-stack">
          {adding || !customers.length ? (
            mayAdd ? (
              <QuickCustomer
                onCancel={() => (customers.length ? setAdding(false) : onClose())}
                onCreated={(c) => {
                  setAdded({ id: c.id, nameAr: c.nameAr });
                  setCustomer(c.id);
                  setAdding(false);
                }}
              />
            ) : (
              <p className="t-muted">{tr('اطلب ممن يدير العملاء إضافة العميل أولًا.')}</p>
            )
          ) : (
            <>
              <SelectField
                label={tr('العميل')}
                value={customerId}
                onChange={(e) => setCustomer(e.target.value)}
              >
                <option value="">{tr('اختر')}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameAr}
                  </option>
                ))}
              </SelectField>
              {mayAdd ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setAdding(true)}
                >
                  {tr('عميل جديد')}
                </button>
              ) : null}
            </>
          )}
          {branches.length > 1 ? (
            <SelectField
              label={tr('الفرع')}
              value={branchId}
              onChange={(e) => setBranch(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          <Field
            label={tr('الجهاز')}
            hint={tr('مثل: غسالة سامسونج 8 كيلو')}
            maxLength={200}
            value={device}
            onChange={(e) => setDevice(e.target.value)}
          />
          <Field
            label={tr('الرقم التسلسلي (اختياري)')}
            dir="ltr"
            maxLength={200}
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
          />
          <Field
            label={tr('العطل')}
            maxLength={200}
            value={problem}
            onChange={(e) => setProblem(e.target.value)}
          />
          {manage ? (
            <Field
              label={tr('موعد التسليم (اختياري)')}
              type="date"
              value={dueDate}
              onChange={(e) => setDue(e.target.value)}
            />
          ) : null}
          <label className="t-check">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
            {tr('عاجل')}
          </label>
        </div>
      )}
    </Dialog>
  );
}
