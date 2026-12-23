'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tableLabel } from '../../lib/pos/orders';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, Loading, SelectField } from '../ui';
import { R, useLive, type Area, type Order, type OrderLine } from './data';
import { Stepper } from './stepper';

/** Sends one change to the order; answers whether it went through. */
export type Act = (method: 'POST' | 'PATCH', path: string, body: unknown) => Promise<boolean>;

interface Props {
  busy: boolean;
  error: string | null;
  act: Act;
  onClose: () => void;
}

function Frame({
  title,
  confirm,
  danger,
  disabled,
  error,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  confirm: string;
  danger?: boolean;
  disabled: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            تراجع
          </button>
          <button
            type="button"
            className={`t-btn ${danger ? 't-btn-danger' : 't-btn-primary'}`}
            disabled={disabled}
            onClick={onConfirm}
          >
            {confirm}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {children}
    </Dialog>
  );
}

export function NoteDialog({ line, busy, error, act, onClose }: Props & { line: OrderLine }) {
  const [note, setNote] = useState(line.note ?? '');
  return (
    <Frame
      title={`ملاحظة على ${line.name}`}
      confirm="حفظ"
      disabled={busy}
      error={error}
      onClose={onClose}
      onConfirm={() =>
        void act('PATCH', `lines/${line.id}`, { note: note.trim() || null }).then(
          (ok) => ok && onClose(),
        )
      }
    >
      <Field
        label="ملاحظة للمطبخ"
        maxLength={200}
        autoFocus
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Frame>
  );
}

export function VoidDialog({ line, busy, error, act, onClose }: Props & { line: OrderLine }) {
  const most = line.qty - line.paidQty;
  const [qty, setQty] = useState(most);
  const [reason, setReason] = useState('');
  return (
    <Frame
      title={`إلغاء ${line.name}`}
      confirm="إلغاء الصنف"
      danger
      disabled={busy || !reason.trim()}
      error={error}
      onClose={onClose}
      onConfirm={() =>
        void act('POST', `lines/${line.id}/void`, { qty, reason: reason.trim() }).then(
          (ok) => ok && onClose(),
        )
      }
    >
      {most > 1 ? (
        <Stepper label="الإلغاء" value={qty} min={1} max={most} onChange={setQty} />
      ) : null}
      <Field
        label="سبب الإلغاء"
        maxLength={200}
        autoFocus
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Frame>
  );
}

export function CancelDialog({ busy, error, act, onClose }: Props) {
  const [reason, setReason] = useState('');
  return (
    <Frame
      title="إلغاء الطلب"
      confirm="تأكيد الإلغاء"
      danger
      disabled={busy || !reason.trim()}
      error={error}
      onClose={onClose}
      onConfirm={() =>
        void act('POST', 'cancel', { reason: reason.trim() }).then((ok) => ok && onClose())
      }
    >
      <Field
        label="سبب الإلغاء"
        maxLength={200}
        autoFocus
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Frame>
  );
}

export function MoveDialog({ order, busy, error, act, onClose }: Props & { order: Order }) {
  const floor = useLive(
    () => api<{ areas: Area[] }>(`${R}/floor?branchId=${order.branchId}`),
    order.branchId,
  );
  const [tableId, setTableId] = useState('');
  const free = (floor.data?.areas ?? []).flatMap((a) =>
    a.tables
      .filter((t) => t.isActive && !t.order)
      .map((t) => ({ id: t.id, label: `${a.name}، ${tableLabel(t.name)}` })),
  );
  return (
    <Frame
      title="نقل الطاولة"
      confirm="نقل"
      disabled={busy || !tableId}
      error={error ?? floor.error}
      onClose={onClose}
      onConfirm={() => void act('PATCH', '', { tableId }).then((ok) => ok && onClose())}
    >
      {!floor.data ? (
        floor.error ? null : (
          <Loading />
        )
      ) : free.length ? (
        <SelectField label="إلى طاولة" value={tableId} onChange={(e) => setTableId(e.target.value)}>
          <option value="">اختر طاولة فارغة</option>
          {free.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </SelectField>
      ) : (
        <p>لا توجد طاولة فارغة.</p>
      )}
    </Frame>
  );
}

export function DetailsDialog({ order, busy, error, act, onClose }: Props & { order: Order }) {
  const [form, setForm] = useState({
    guests: order.guests === null ? '' : String(order.guests),
    customerName: order.customerName ?? '',
    phone: order.phone ?? '',
    address: order.address ?? '',
    notes: order.notes ?? '',
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const dineIn = order.kind === 'dine_in';
  const delivery = order.kind === 'delivery';
  const guests = latin(form.guests);
  const valid =
    (guests === '' || /^[1-9]\d{0,2}$/.test(guests)) &&
    (!delivery || (form.phone.trim() !== '' && form.address.trim() !== ''));
  return (
    <Frame
      title="بيانات الطلب"
      confirm="حفظ"
      disabled={busy || !valid}
      error={error}
      onClose={onClose}
      onConfirm={() =>
        void act('PATCH', '', {
          ...(dineIn
            ? { guests: guests ? Number(guests) : null }
            : {
                customerName: form.customerName.trim() || null,
                phone: latin(form.phone) || null,
              }),
          ...(delivery ? { address: form.address.trim() } : {}),
          notes: form.notes.trim() || null,
        }).then((ok) => ok && onClose())
      }
    >
      {dineIn ? (
        <Field
          label="عدد الضيوف"
          inputMode="numeric"
          value={form.guests}
          onChange={set('guests')}
        />
      ) : (
        <>
          <Field
            label="اسم العميل"
            maxLength={200}
            value={form.customerName}
            onChange={set('customerName')}
          />
          <Field
            label="الجوال"
            dir="ltr"
            inputMode="tel"
            maxLength={40}
            value={form.phone}
            onChange={set('phone')}
          />
        </>
      )}
      {delivery ? (
        <Field label="العنوان" maxLength={500} value={form.address} onChange={set('address')} />
      ) : null}
      <Field label="ملاحظات للمطبخ" maxLength={1000} value={form.notes} onChange={set('notes')} />
    </Frame>
  );
}
