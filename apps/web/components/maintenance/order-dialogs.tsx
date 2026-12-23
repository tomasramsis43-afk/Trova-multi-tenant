'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { latin } from '../inventory/common';
import { DialogButtons, grid, isDecimal, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  MNT,
  PeopleOptions,
  TextArea,
  useMntAccess,
  useMntSave,
  type Options,
  type Order,
} from './data';
import { toIso, toLocalInput } from './format';
import { tr } from '../../lib/i18n';

interface Props {
  order: Order;
  onClose: () => void;
  onDone: () => void;
}

const badCost = (v: string) => (v && !isDecimal(v) ? tr('مبلغ غير صحيح') : null);

function CostFields({
  labour,
  external,
  onChange,
}: {
  labour: string;
  external: string;
  onChange: (patch: { labourCost?: string; externalCost?: string }) => void;
}) {
  return (
    <>
      <Field
        label={tr('أجور العمالة')}
        hint={tr('للمتابعة فقط ولا تُرحّل إلى الحسابات')}
        inputMode="decimal"
        dir="ltr"
        value={labour}
        error={badCost(labour)}
        onChange={(e) => onChange({ labourCost: latin(e.target.value) })}
      />
      <Field
        label={tr('تكلفة خارجية')}
        hint={tr('للمتابعة فقط ولا تُرحّل إلى الحسابات')}
        inputMode="decimal"
        dir="ltr"
        value={external}
        error={badCost(external)}
        onChange={(e) => onChange({ externalCost: latin(e.target.value) })}
      />
    </>
  );
}

export function StartDialog({ order, onClose, onDone }: Props) {
  const [date, setDate] = useState(today());
  const { busy, failure, save } = useMntSave();
  return (
    <Dialog
      title={tr('بدء العمل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد البدء')}
          disabled={busy || !date}
          onSave={() =>
            void save(async () => {
              await api(`${MNT}/orders/${order.id}/start`, { method: 'POST', body: { date } });
              onDone();
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <Field
        label={tr('تاريخ البدء')}
        type="date"
        max={today()}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
    </Dialog>
  );
}

export function FinishDialog({ order, onClose, onDone }: Props) {
  const { may } = useMntAccess();
  const costs = may('costs.view');
  const [form, setForm] = useState({
    date: today(),
    workDone: order.workDone ?? '',
    vendor: order.vendor ?? '',
    labourCost: order.labourCost ?? '',
    externalCost: order.externalCost ?? '',
    downTo: order.isDown ? toLocalInput(new Date()) : '',
  });
  const { busy, failure, save } = useMntSave();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const started = order.startedOn?.slice(0, 10);
  const valid = Boolean(
    form.date &&
    (!started || form.date >= started) &&
    (!order.isDown || form.downTo) &&
    !badCost(form.labourCost) &&
    !badCost(form.externalCost),
  );

  const submit = () =>
    save(async () => {
      await api(`${MNT}/orders/${order.id}/finish`, {
        method: 'POST',
        body: {
          date: form.date,
          workDone: form.workDone.trim() || null,
          vendor: form.vendor.trim() || null,
          labourCost: costs ? form.labourCost || '0' : undefined,
          externalCost: costs ? form.externalCost || '0' : undefined,
          downTo: order.isDown ? toIso(form.downTo) : undefined,
        },
      });
      onDone();
    });

  return (
    <Dialog
      wide
      title={tr('إنهاء أمر الصيانة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد الإنهاء')}
          disabled={busy || !valid}
          onSave={() => void submit()}
        />
      }
    >
      <FailureAlert failure={failure} />
      <div style={grid}>
        <Field
          label={tr('تاريخ الإنهاء')}
          type="date"
          min={started}
          max={today()}
          value={form.date}
          onChange={(e) => set({ date: e.target.value })}
        />
        {order.isDown ? (
          <Field
            label={tr('وقت عودة المعدة للعمل')}
            type="datetime-local"
            min={toLocalInput(order.downFrom)}
            max={toLocalInput(new Date())}
            value={form.downTo}
            onChange={(e) => set({ downTo: e.target.value })}
          />
        ) : null}
        <TextArea
          label={tr('العمل الذي تم')}
          value={form.workDone}
          onChange={(e) => set({ workDone: e.target.value })}
        />
        <Field
          label={tr('جهة خارجية (اختياري)')}
          maxLength={200}
          value={form.vendor}
          onChange={(e) => set({ vendor: e.target.value })}
        />
        {costs ? (
          <CostFields labour={form.labourCost} external={form.externalCost} onChange={set} />
        ) : null}
      </div>
    </Dialog>
  );
}

/** Sends only what changed; the assignee without the right to manage edits the work fields. */
export function EditOrderDialog({ order, onClose, onDone }: Props) {
  const { may } = useMntAccess();
  const manage = order.can.manage;
  const costs = may('costs.view');
  const options = useLoad(
    async () => (manage ? await api<Options>(`${MNT}/options`) : null),
    '',
    MAINTENANCE_ERRORS,
  );
  const [before] = useState(() => ({
    title: order.title,
    description: order.description ?? '',
    urgent: order.urgent,
    dueDate: order.dueDate?.slice(0, 10) ?? '',
    assigneeId: order.assignee?.userId ?? '',
    workDone: order.workDone ?? '',
    vendor: order.vendor ?? '',
    labourCost: order.labourCost ?? '',
    externalCost: order.externalCost ?? '',
    downFrom: toLocalInput(order.downFrom),
    downTo: toLocalInput(order.downTo),
  }));
  const [form, setForm] = useState(before);
  const { busy, failure, save } = useMntSave();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const valid = Boolean(
    form.title.trim() &&
    !badCost(form.labourCost) &&
    !badCost(form.externalCost) &&
    (!form.downTo || (form.downFrom && form.downTo >= form.downFrom)),
  );

  const submit = () =>
    save(async () => {
      const value = (key: keyof typeof form) => {
        const v = form[key];
        if (typeof v === 'boolean') return v;
        const text = v.trim();
        if (key === 'labourCost' || key === 'externalCost') return text || '0';
        if (!text) return null;
        return key === 'downFrom' || key === 'downTo' ? toIso(text) : text;
      };
      const body = Object.fromEntries(
        (Object.keys(form) as (keyof typeof form)[])
          .filter((k) => form[k] !== before[k])
          .map((k) => [k, value(k)]),
      );
      if (Object.keys(body).length) {
        await api(`${MNT}/orders/${order.id}`, { method: 'PATCH', body });
      }
      onDone();
    });

  return (
    <Dialog
      wide
      title={tr('تعديل أمر الصيانة')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      <FailureAlert failure={failure} />
      <div style={grid}>
        {manage ? (
          <>
            <Field
              label={tr('ما العطل أو المطلوب؟')}
              maxLength={200}
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
            />
            <TextArea
              label={tr('التفاصيل')}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
            {options.data ? (
              <SelectField
                label={tr('المسؤول عن التنفيذ')}
                value={form.assigneeId}
                onChange={(e) => set({ assigneeId: e.target.value })}
              >
                <PeopleOptions people={options.data.people} current={order.assignee} />
              </SelectField>
            ) : (
              <Pending error={options.error} retry={options.reload} />
            )}
            <Field
              label={tr('تاريخ الاستحقاق')}
              type="date"
              value={form.dueDate}
              onChange={(e) => set({ dueDate: e.target.value })}
            />
            <label className="t-check">
              <input
                type="checkbox"
                checked={form.urgent}
                onChange={(e) => set({ urgent: e.target.checked })}
              />
              {tr('عاجل')}
            </label>
          </>
        ) : null}
        <Field
          label={tr('متوقفة منذ')}
          type="datetime-local"
          max={toLocalInput(new Date())}
          value={form.downFrom}
          onChange={(e) => set({ downFrom: e.target.value })}
        />
        <Field
          label={tr('عادت للعمل في')}
          type="datetime-local"
          min={form.downFrom}
          max={toLocalInput(new Date())}
          value={form.downTo}
          onChange={(e) => set({ downTo: e.target.value })}
        />
        <TextArea
          label={tr('العمل الذي تم')}
          value={form.workDone}
          onChange={(e) => set({ workDone: e.target.value })}
        />
        <Field
          label={tr('جهة خارجية')}
          maxLength={200}
          value={form.vendor}
          onChange={(e) => set({ vendor: e.target.value })}
        />
        {costs ? (
          <CostFields labour={form.labourCost} external={form.externalCost} onChange={set} />
        ) : null}
      </div>
    </Dialog>
  );
}

export function CancelDialog({ order, onClose, onDone }: Props) {
  const [reason, setReason] = useState('');
  const { busy, failure, save } = useMntSave();
  return (
    <Dialog
      title={tr('إلغاء أمر الصيانة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد الإلغاء')}
          disabled={busy}
          onSave={() =>
            void save(async () => {
              await api(`${MNT}/orders/${order.id}/cancel`, {
                method: 'POST',
                body: reason.trim() ? { reason: reason.trim() } : {},
              });
              onDone();
            })
          }
        />
      }
    >
      <p style={{ margin: 0 }}>
        {tr('يبقى الأمر في السجل ملغى ولا يُعاد فتحه.')}
        {order.kind === 'preventive' ? tr(' ويُتخطى هذا الموعد من خطة الصيانة.') : ''}
      </p>
      <FailureAlert failure={failure} />
      <Field
        label={tr('السبب (اختياري)')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
