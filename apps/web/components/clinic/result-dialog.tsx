'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Attachments } from '../attachments/attachments';
import { latin } from '../inventory/common';
import { errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog } from '../ui';
import { CLN, useClinicAccess, type OrderDetail, type OrderItem } from './data';
import { isNumberValue, liveFlag, rangeText } from './lab-values';
import { FlagBadge, ResultBadges } from './result-table';

/** The values of one order, to fill, correct or verify. */
export function ResultDialog({
  orderId,
  onClose,
  onSaved,
}: {
  orderId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const order = useLoad(() => api<OrderDetail>(`${CLN}/orders/${orderId}`), orderId, CLINIC_ERRORS);
  if (!order.data) {
    return (
      <Dialog title={tr('النتيجة')} onClose={onClose} footer={null}>
        <Pending error={order.error} retry={order.reload} />
      </Dialog>
    );
  }
  return <ResultForm order={order.data} onClose={onClose} onSaved={onSaved} />;
}

interface Entry {
  value: string;
  abnormal: boolean;
}

function ResultForm({
  order,
  onClose,
  onSaved,
}: {
  order: OrderDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const mayVerify = may('lab.verify');
  // Imaging is a written report; a test with no items is too.
  const items = order.items;
  const measured = order.kind === 'lab' && items.length > 0;
  const [entries, setEntries] = useState<Record<string, Entry>>(() =>
    Object.fromEntries(
      items.map((i) => {
        const line = order.lines.find((l) => l.name === i.name && l.unit === i.unit);
        return [i.id, { value: line?.value ?? '', abnormal: line?.flag === 'abnormal' }];
      }),
    ),
  );
  const [comment, setComment] = useState(order.result ?? '');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const locked = !writable || (order.verifiedAt !== null && !mayVerify);
  const filled = items.filter((i) => entries[i.id]!.value.trim());
  const invalid = filled.some((i) => i.kind === 'number' && !isNumberValue(entries[i.id]!.value));
  const complete = measured ? filled.length > 0 : comment.trim() !== '';
  const canVerifyAsIs = order.status === 'done' && !order.verifiedAt && !dirty;

  async function send(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/orders/${order.id}/${path}`, { method: 'POST', body });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  const save = (verify: boolean) =>
    send('result', {
      resultAt: order.resultAt,
      verify,
      ...(comment.trim() ? { result: comment.trim() } : {}),
      ...(items.length
        ? {
            lines: filled.map((i) => ({
              itemId: i.id,
              value: entries[i.id]!.value.trim(),
              abnormal: entries[i.id]!.abnormal,
            })),
          }
        : {}),
    });

  const set = (id: string, next: Partial<Entry>) => {
    setDirty(true);
    setEntries((all) => ({ ...all, [id]: { ...all[id]!, ...next } }));
  };

  return (
    <Dialog
      wide
      title={`${order.name} · ${order.patient.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          {locked ? null : (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !complete || invalid}
              onClick={() => void save(false)}
            >
              {tr('حفظ كنتيجة أولية')}
            </button>
          )}
          {!locked && mayVerify ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || (!canVerifyAsIs && (!complete || invalid))}
              onClick={() =>
                void (canVerifyAsIs ? send('verify', { resultAt: order.resultAt }) : save(true))
              }
            >
              {canVerifyAsIs ? tr('اعتماد') : tr('حفظ واعتماد')}
            </button>
          ) : null}
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p className="t-muted">
        {order.patient.fileNo} <ResultBadges order={order} />
      </p>
      {order.verifiedAt ? (
        <Alert
          tone="warn"
          title={
            mayVerify
              ? tr('النتيجة معتمدة: أي تغيير يُسجَّل على أنه نتيجة معدلة.')
              : tr('النتيجة معتمدة، ولا يعدّلها إلا من يملك صلاحية الاعتماد.')
          }
        />
      ) : null}
      {items.map((i) => (
        <ItemRow
          key={i.id}
          item={i}
          entry={entries[i.id]!}
          disabled={locked}
          onChange={(next) => set(i.id, next)}
        />
      ))}
      <div className="t-field">
        <label className="t-label" htmlFor="result">
          {measured ? tr('تعليق (اختياري)') : tr('التقرير')}
        </label>
        <textarea
          id="result"
          className="t-input"
          rows={measured ? 3 : 8}
          maxLength={4000}
          disabled={locked}
          value={comment}
          onChange={(e) => {
            setDirty(true);
            setComment(e.target.value);
          }}
        />
      </div>
      <Attachments
        kind="clinic-orders"
        id={order.id}
        canWrite={writable && may('lab.manage')}
        canDelete={writable && may('lab.manage') && (!order.verifiedAt || mayVerify)}
      />
    </Dialog>
  );
}

function ItemRow({
  item,
  entry,
  disabled,
  onChange,
}: {
  item: OrderItem;
  entry: Entry;
  disabled: boolean;
  onChange: (next: Partial<Entry>) => void;
}) {
  const id = `item-${item.id}`;
  const number = item.kind === 'number';
  const bad = number && entry.value.trim() !== '' && !isNumberValue(entry.value);
  const normal = rangeText(
    {
      low: item.range?.low ?? null,
      high: item.range?.high ?? null,
      normalText: item.normalText,
    },
    tr('حتى'),
    tr('بدءًا من'),
  );
  return (
    <div className="t-field">
      <label className="t-label" htmlFor={id}>
        {item.name} {item.unit ? <bdi className="t-muted">{item.unit}</bdi> : null}
      </label>
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        <input
          id={id}
          className="t-input"
          style={{ flex: '1 1 140px' }}
          dir="auto"
          inputMode={number ? 'decimal' : 'text'}
          maxLength={200}
          disabled={disabled}
          aria-invalid={bad || undefined}
          value={entry.value}
          onChange={(e) => onChange({ value: number ? latin(e.target.value) : e.target.value })}
        />
        <FlagBadge flag={entry.abnormal ? 'abnormal' : liveFlag(entry.value, item.range)} />
        {!number || !item.range ? (
          <label className="t-check">
            <input
              type="checkbox"
              checked={entry.abnormal}
              disabled={disabled}
              onChange={(e) => onChange({ abnormal: e.target.checked })}
            />
            {tr('غير طبيعي')}
          </label>
        ) : null}
      </div>
      {bad ? <span className="t-error">{tr('اكتب رقمًا، ويجوز أن تسبقه < أو >')}</span> : null}
      <span className="t-muted">
        {tr('المعدل الطبيعي')}: <bdi>{normal || tr('غير محدد')}</bdi>
        {item.previous ? (
          <>
            {' · '}
            {tr('القيمة السابقة')}: <bdi>{item.previous.value}</bdi> ({formatDate(item.previous.at)}
            )
          </>
        ) : null}
      </span>
    </div>
  );
}
