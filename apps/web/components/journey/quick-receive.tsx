'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { FailureAlert, MNT, useMntSave, type Options } from '../maintenance/data';
import { Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import { createCustomer } from './quick-customer';
import { tr } from '../../lib/i18n';

export { mayReceive } from './may-receive';

/** The shop's everyday job: whose device it is, what it is and what is wrong with it. */
export function QuickReceive({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { access } = useSession();
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const [customerId, setCustomer] = useState('');
  const [added, setAdded] = useState<{ id: string; nameAr: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [branch, setBranch] = useState('');
  const [device, setDevice] = useState('');
  const [known, setKnown] = useState('');
  const [serial, setSerial] = useState('');
  const [problem, setProblem] = useState('');
  const [dueDate, setDue] = useState('');
  const [urgent, setUrgent] = useState(false);
  const { busy, failure, save } = useMntSave();
  // One per dialog: however often it is pressed, the server takes this device in once.
  const [requestId] = useState(() => crypto.randomUUID());
  const customers = [
    ...(added ? [added] : []),
    ...(options.data?.customers ?? []).filter((c) => c.id !== added?.id),
  ];
  const branches = options.data?.branches ?? [];
  const mayAdd = canCompany(access, 'sales.customers.manage') && access.modules.includes('sales');
  const manage = can(access, 'maintenance.orders.manage');
  // A new customer is added by the same press that takes the device in.
  const isNew = Boolean(options.data) && mayAdd && (adding || !customers.length);
  const who = isNew ? newName.trim() : customerId;
  // The devices this customer brought before; one of them may be back.
  const theirs =
    !isNew && customerId
      ? (options.data?.equipment ?? []).filter((e) => e.customerId === customerId)
      : [];
  const back = theirs.find((e) => e.id === known);
  const usual = branches.find((b) => b.id === back?.branchId) ?? branches[0];
  const branchId = branch || usual?.id || '';
  const valid = Boolean(who && branchId && (back || device.trim()) && problem.trim());

  // While it is being sent the window stays, so that nobody starts a second one meanwhile.
  const close = busy ? () => {} : onClose;

  const submit = () =>
    save(async () => {
      let customer = customerId;
      if (isNew) {
        const c = await createCustomer(newName.trim(), phone.trim());
        // Kept, so a second try after a failure uses them instead of adding them twice.
        setAdded({ id: c.id, nameAr: c.nameAr });
        setCustomer(c.id);
        setAdding(false);
        customer = c.id;
      }
      const order = await api<{ id: string }>(`${MNT}/receive`, {
        method: 'POST',
        body: {
          requestId,
          customerId: customer,
          branchId,
          ...(back
            ? { equipmentId: back.id }
            : { name: device.trim(), serialNo: serial.trim() || undefined }),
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
      title={tr('استلام جهاز')}
      onClose={close}
      footer={
        <>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
            onClick={() => void submit()}
          >
            {tr('تم الاستلام')}
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={close}>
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
          {isNew ? (
            <fieldset className="t-stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="t-label">{tr('عميل جديد')}</legend>
              <div className="t-line-fields">
                <Field
                  label={tr('اسم العميل')}
                  maxLength={200}
                  value={newName}
                  onChange={(e) => setName(e.target.value)}
                />
                <Field
                  label={tr('جوال العميل')}
                  type="tel"
                  dir="ltr"
                  maxLength={40}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              {customers.length ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setAdding(false)}
                >
                  {tr('عميل مسجل من قبل')}
                </button>
              ) : null}
            </fieldset>
          ) : !customers.length ? (
            <p className="t-muted">{tr('اطلب ممن يدير العملاء إضافة العميل أولًا.')}</p>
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
          {theirs.length ? (
            <SelectField
              label={tr('أجهزة العميل المسجلة')}
              value={back?.id ?? ''}
              onChange={(e) => setKnown(e.target.value)}
            >
              <option value="">{tr('جهاز جديد')}</option>
              {theirs.map((e) => (
                <option key={e.id} value={e.id}>
                  {[e.name, e.serialNo, e.code].filter(Boolean).join(' · ')}
                </option>
              ))}
            </SelectField>
          ) : null}
          {back?.hasOpenOrder ? (
            <p className="t-muted" role="status">
              {tr('يوجد أمر صيانة مفتوح لهذا الجهاز. راجعه قبل فتح أمر آخر.')}
            </p>
          ) : null}
          {back ? null : (
            <>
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
            </>
          )}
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
