'use client';

import { ZoneSelect } from './zone-select';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tableLabelText } from '../../lib/pos/orders';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, Loading, SelectField } from '../ui';
import { R, useLive, type Area, type Order, type OrderLine } from './data';
import { Stepper } from './stepper';
import { tr } from '../../lib/i18n';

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
            {tr('تراجع')}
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
      title={tr('ملاحظة على {name}', { name: line.name })}
      confirm={tr('حفظ')}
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
        label={tr('ملاحظة للمطبخ')}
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
      title={tr('إلغاء {name}', { name: line.name })}
      confirm={tr('إلغاء الصنف')}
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
        <Stepper label={tr('الإلغاء')} value={qty} min={1} max={most} onChange={setQty} />
      ) : null}
      <Field
        label={tr('سبب الإلغاء')}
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
      title={tr('إلغاء الطلب', undefined, 'order')}
      confirm={tr('تأكيد الإلغاء')}
      danger
      disabled={busy || !reason.trim()}
      error={error}
      onClose={onClose}
      onConfirm={() =>
        void act('POST', 'cancel', { reason: reason.trim() }).then((ok) => ok && onClose())
      }
    >
      <Field
        label={tr('سبب الإلغاء')}
        maxLength={200}
        autoFocus
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Frame>
  );
}

/** Brings another table's unpaid lines onto this order. */
export function MergeDialog({ order, busy, error, act, onClose }: Props & { order: Order }) {
  const floor = useLive(
    () => api<{ areas: Area[] }>(`${R}/floor?branchId=${order.branchId}`),
    order.branchId,
  );
  const [fromId, setFromId] = useState('');
  const others = (floor.data?.areas ?? []).flatMap((a) =>
    a.tables.flatMap((t) =>
      t.order && t.order.id !== order.id
        ? [{ id: t.order.id, label: `${a.name}${tr('،')} ${tableLabelText(t.name)}` }]
        : [],
    ),
  );
  return (
    <Frame
      title={tr('دمج طاولة')}
      confirm={tr('دمج')}
      disabled={busy || !fromId}
      error={error ?? floor.error}
      onClose={onClose}
      onConfirm={() => void act('POST', 'merge', { fromId }).then((ok) => ok && onClose())}
    >
      <SelectField
        label={tr('من طاولة')}
        value={fromId}
        onChange={(e) => setFromId(e.target.value)}
      >
        <option value="">{tr('اختر طاولة عليها طلب')}</option>
        {others.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </SelectField>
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
      .map((t) => ({ id: t.id, label: `${a.name}${tr('،')} ${tableLabelText(t.name)}` })),
  );
  return (
    <Frame
      title={tr('نقل الطاولة')}
      confirm={tr('نقل')}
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
        <SelectField
          label={tr('إلى طاولة')}
          value={tableId}
          onChange={(e) => setTableId(e.target.value)}
        >
          <option value="">{tr('اختر طاولة فارغة')}</option>
          {free.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </SelectField>
      ) : (
        <p>{tr('لا توجد طاولة فارغة.')}</p>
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
    zoneId: order.zoneId ?? '',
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
      title={tr('بيانات الطلب')}
      confirm={tr('حفظ')}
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
          ...(delivery ? { address: form.address.trim(), zoneId: form.zoneId || null } : {}),
          notes: form.notes.trim() || null,
        }).then((ok) => ok && onClose())
      }
    >
      {dineIn ? (
        <Field
          label={tr('عدد الضيوف')}
          inputMode="numeric"
          value={form.guests}
          onChange={set('guests')}
        />
      ) : (
        <>
          <Field
            label={tr('اسم العميل')}
            maxLength={200}
            value={form.customerName}
            onChange={set('customerName')}
          />
          <Field
            label={tr('الجوال')}
            dir="ltr"
            inputMode="tel"
            maxLength={40}
            value={form.phone}
            onChange={set('phone')}
          />
        </>
      )}
      {delivery ? (
        <Field
          label={tr('العنوان')}
          maxLength={500}
          value={form.address}
          onChange={set('address')}
        />
      ) : null}
      {delivery ? (
        <ZoneSelect
          branchId={order.branchId}
          value={form.zoneId}
          onChange={(zoneId) => setForm((f) => ({ ...f, zoneId }))}
        />
      ) : null}
      <Field
        label={tr('ملاحظات للمطبخ')}
        maxLength={1000}
        value={form.notes}
        onChange={set('notes')}
      />
    </Frame>
  );
}
