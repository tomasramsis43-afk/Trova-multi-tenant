'use client';

import { useId, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { isQty, latin, PRICE_RE, QTY_RE } from '../inventory/common';
import { DialogButtons, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  MFG,
  qty,
  useMfgAccess,
  useMfgSave,
  type Options,
  type OrderDetail,
} from './data';
import { MINUTES_RE } from './routing-fields';
import { materialsOf, outputsOf, rowsOf, serialsOf, type Output, type Row } from './step-rows';
import { tr } from '../../lib/i18n';

const block = {
  display: 'grid',
  gap: 8,
  padding: 12,
  border: '1px solid var(--border)',
  borderRadius: 'var(--r-md)',
} as const;

/** Starting takes materials out; finishing states what was really used and made. */
/** What the floor's timer recorded for a step, if anything. */
const timed = (s: { spentMinutes?: string }) =>
  s.spentMinutes && /[1-9]/.test(s.spentMinutes) ? s.spentMinutes : '';

export function StepDialog({
  order,
  mode,
  onClose,
  onDone,
}: {
  order: OrderDetail;
  mode: 'start' | 'finish';
  onClose: () => void;
  onDone: () => void;
}) {
  const { may } = useMfgAccess();
  const costs = may('costs.view');
  const finish = mode === 'finish';
  const direct = finish && order.status === 'planned';
  const options = useLoad(() => api<Options>(`${MFG}/options`), '', MANUFACTURING_ERRORS);
  const [rows, setRows] = useState<Row[]>(() => rowsOf(order));
  const [date, setDate] = useState(today());
  const [outputs, setOutputs] = useState<Output[]>([
    { qty: order.plannedQty, lotCode: '', expiryDate: '' },
  ]);
  const [serials, setSerials] = useState('');
  const [expiry, setExpiry] = useState('');
  const [scrap, setScrap] = useState('');
  const [labour, setLabour] = useState(order.labourCost ?? '');
  const [overhead, setOverhead] = useState(order.overheadCost ?? '');
  const [minutes, setMinutes] = useState<Record<number, string>>({});
  const [byQty, setByQty] = useState<Record<string, string>>({});
  const serialsId = useId();
  const names = useMemo(() => new Map(rows.map((r) => [r.itemId, r.name])), [rows]);
  const { busy, failure, save } = useMfgSave(names);

  const used = materialsOf(rows);
  const made = outputsOf(order.item.tracking, outputs, serials, expiry);
  const amountOk = (v: string) => !v || PRICE_RE.test(v);
  const scrapOk = !scrap || QTY_RE.test(scrap);
  const hasCost = [labour, overhead].some((v) => amountOk(v) && /[1-9]/.test(v));
  const firstDay = order.startedOn?.slice(0, 10);
  const problem =
    used.problem ??
    (finish ? made.problem : null) ??
    (firstDay && date < firstDay ? tr('التاريخ قبل تاريخ بدء الإنتاج') : null) ??
    (date > today() ? tr('لا يُقبل تاريخ في المستقبل') : null) ??
    // Without the right to see costs, the order's own labour may still carry it.
    (!used.materials.length && (!finish || (costs && !hasCost))
      ? tr('أضف مادة واحدة على الأقل')
      : null);
  const routed = order.steps.length > 0;
  const routingOk =
    Object.values(minutes).every((v) => !v || MINUTES_RE.test(v)) &&
    Object.values(byQty).every((v) => !v || QTY_RE.test(v));
  const valid =
    !problem && Boolean(date) && routingOk && scrapOk && amountOk(labour) && amountOk(overhead);

  async function submit() {
    await save(async () => {
      await api(`${MFG}/orders/${order.id}/${mode}`, {
        method: 'POST',
        body: {
          date,
          materials: used.materials,
          ...(finish
            ? {
                outputs: made.outputs,
                ...(scrap ? { scrapQty: scrap } : {}),
                ...(costs
                  ? {
                      ...(routed ? {} : { labourCost: labour || '0' }),
                      overheadCost: overhead || '0',
                    }
                  : {}),
                ...(routed
                  ? {
                      // Only what was typed: the server takes the floor's timer for the rest,
                      // a running session included, or else the planned minutes.
                      steps: order.steps
                        .filter((s) => minutes[s.no])
                        .map((s) => ({ no: s.no, minutes: minutes[s.no]! })),
                    }
                  : {}),
                ...(order.byProducts.length
                  ? {
                      byProducts: order.byProducts.map((b) => ({
                        itemId: b.id,
                        qty: byQty[b.id] || b.plannedQty,
                      })),
                    }
                  : {}),
              }
            : {}),
        },
      });
      onDone();
    });
  }

  const patch = (i: number, next: Partial<Row>) =>
    setRows((all) => all.map((r, at) => (at === i ? { ...r, ...next } : r)));
  const patchOutput = (i: number, next: Partial<Output>) =>
    setOutputs((all) => all.map((o, at) => (at === i ? { ...o, ...next } : o)));
  const extras = (options.data?.materials ?? []).filter(
    (m) => m.id !== order.item.id && !rows.some((r) => r.itemId === m.id),
  );

  return (
    <Dialog
      wide
      title={
        direct
          ? tr('إنتاج وإنهاء مباشرة')
          : finish
            ? tr('إنهاء الإنتاج', undefined, 'do')
            : tr('بدء الإنتاج', undefined, 'do')
      }
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void submit()}
          disabled={busy || !valid}
          label={finish ? tr('إنهاء الإنتاج', undefined, 'do') : tr('بدء الإنتاج', undefined, 'do')}
        />
      }
    >
      <p className="t-muted">
        {finish
          ? tr('اكتب ما استُهلك فعلًا وما أُنتج. الزيادة تُصرف من المخزون والباقي يرجع إليه.')
          : tr('تخرج هذه المواد الخام من المخزون إلى الإنتاج.')}
      </p>
      <Field
        label={finish ? tr('تاريخ الإنهاء') : tr('تاريخ البدء')}
        type="date"
        value={date}
        min={firstDay}
        max={today()}
        onChange={(e) => setDate(e.target.value)}
      />

      <h3>{tr('المواد الخام')}</h3>
      {rows.map((r, i) => (
        <div key={r.itemId} style={block} role="group" aria-label={r.name}>
          <b>
            {r.name} <span className="t-muted">({r.unit})</span>
          </b>
          {r.picks.map((p, j) => {
            const setPick = (next: Partial<typeof p>) =>
              patch(i, { picks: r.picks.map((x, at) => (at === j ? { ...x, ...next } : x)) });
            const nth = r.picks.length > 1 ? ` ${j + 1}` : '';
            return (
              <div key={j} className="t-row">
                {r.tracking === 'none' ? null : r.lots.length ? (
                  <select
                    className="t-select"
                    style={{ flex: '2 1 180px', width: 'auto' }}
                    aria-label={tr('تشغيلة {name}{nth}', { name: r.name, nth })}
                    value={p.lotCode}
                    onChange={(e) => setPick({ lotCode: e.target.value })}
                  >
                    <option value="">{tr('اختر التشغيلة')}</option>
                    {r.lots.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.code} ({tr('المتاح {qty}', { qty: qty(l.qty) })}
                        {l.expiryDate
                          ? tr('، تنتهي {value}', { value: l.expiryDate.slice(0, 10) })
                          : ''}
                        )
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="t-input"
                    style={{ flex: '2 1 180px', width: 'auto' }}
                    aria-label={tr('تشغيلة {name}{nth}', { name: r.name, nth })}
                    placeholder={tr('رقم التشغيلة')}
                    maxLength={60}
                    value={p.lotCode}
                    onChange={(e) => setPick({ lotCode: e.target.value })}
                  />
                )}
                <input
                  className="t-input t-num"
                  style={{ flex: '1 1 110px', width: 'auto' }}
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={tr('كمية {name}{nth}', { name: r.name, nth })}
                  value={p.qty}
                  onChange={(e) => setPick({ qty: latin(e.target.value) })}
                />
              </div>
            );
          })}
          {r.tracking !== 'none' ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              style={{ justifySelf: 'start' }}
              onClick={() => patch(i, { picks: [...r.picks, { lotCode: '', qty: '' }] })}
            >
              {tr('تشغيلة أخرى')}
            </button>
          ) : null}
        </div>
      ))}
      {options.error ? <Alert tone="warn" title={options.error} /> : null}
      {extras.length ? (
        <SelectField
          label={tr('إضافة مادة غير مخططة')}
          value=""
          onChange={(e) => {
            const m = extras.find((x) => x.id === e.target.value);
            if (!m) return;
            setRows((all) => [
              ...all,
              {
                itemId: m.id,
                name: m.nameAr,
                unit: m.baseUnit,
                tracking: m.tracking,
                lots: [],
                picks: [{ lotCode: '', qty: '' }],
              },
            ]);
          }}
        >
          <option value="">{tr('اختر مادة')}</option>
          {extras.map((m) => (
            <option key={m.id} value={m.id}>
              {m.sku} {m.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}

      {finish ? (
        <>
          <h3>{tr('المنتج التام: {name}', { name: order.item.nameAr })}</h3>
          {order.item.tracking === 'serial' ? (
            <div className="t-field">
              <label className="t-label" htmlFor={serialsId}>
                {tr('الأرقام التسلسلية (رقم في كل سطر)')}
              </label>
              <textarea
                id={serialsId}
                className="t-textarea"
                dir="ltr"
                rows={4}
                value={serials}
                onChange={(e) => setSerials(e.target.value)}
              />
              <span className="t-hint">
                {tr('الكمية المنتجة: {done} من {total}', {
                  done: serialsOf(serials).length,
                  total: qty(order.plannedQty),
                })}
              </span>
              <Field
                label={tr('تاريخ الانتهاء (اختياري)')}
                type="date"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
              />
            </div>
          ) : (
            outputs.map((o, i) => {
              const nth = outputs.length > 1 ? ` ${i + 1}` : '';
              return (
                <div key={i} style={grid}>
                  <Field
                    label={tr('الكمية المنتجة{nth}', { nth })}
                    inputMode="decimal"
                    dir="ltr"
                    value={o.qty}
                    error={o.qty && !isQty(o.qty) ? tr('كمية غير صحيحة') : null}
                    onChange={(e) => patchOutput(i, { qty: latin(e.target.value) })}
                  />
                  {order.item.tracking === 'batch' ? (
                    <>
                      <Field
                        label={tr('تشغيلة المنتج{nth}', { nth })}
                        dir="ltr"
                        maxLength={60}
                        value={o.lotCode}
                        onChange={(e) => patchOutput(i, { lotCode: e.target.value })}
                      />
                      <Field
                        label={tr('تاريخ الانتهاء{nth}', { nth })}
                        type="date"
                        value={o.expiryDate}
                        onChange={(e) => patchOutput(i, { expiryDate: e.target.value })}
                      />
                    </>
                  ) : null}
                </div>
              );
            })
          )}
          {order.item.tracking === 'batch' ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              style={{ alignSelf: 'start' }}
              onClick={() =>
                setOutputs((all) => [...all, { qty: '', lotCode: '', expiryDate: '' }])
              }
            >
              {tr('تشغيلة أخرى للمنتج')}
            </button>
          ) : null}
          <div style={grid}>
            <Field
              label={tr('كمية التالف (اختياري)')}
              inputMode="decimal"
              dir="ltr"
              value={scrap}
              error={scrapOk ? null : tr('كمية غير صحيحة')}
              onChange={(e) => setScrap(latin(e.target.value))}
            />
            {costs ? (
              <>
                {routed ? null : (
                  <Field
                    label={tr('أجور التصنيع')}
                    inputMode="decimal"
                    dir="ltr"
                    value={labour}
                    error={amountOk(labour) ? null : tr('مبلغ غير صحيح')}
                    onChange={(e) => setLabour(latin(e.target.value))}
                  />
                )}
                <Field
                  label={tr('مصاريف تصنيع أخرى')}
                  inputMode="decimal"
                  dir="ltr"
                  value={overhead}
                  error={amountOk(overhead) ? null : tr('مبلغ غير صحيح')}
                  onChange={(e) => setOverhead(latin(e.target.value))}
                />
              </>
            ) : null}
          </div>
          <div style={grid}>
            {order.steps.map((s) => (
              <Field
                key={s.no}
                label={tr('الدقائق الفعلية: {name}', { name: s.name })}
                inputMode="decimal"
                dir="ltr"
                placeholder={timed(s) || s.plannedMinutes}
                value={minutes[s.no] ?? ''}
                onChange={(e) => setMinutes((all) => ({ ...all, [s.no]: latin(e.target.value) }))}
              />
            ))}
            {order.byProducts.map((b) => (
              <Field
                key={b.id}
                label={tr('منتج ثانوي: {name}', { name: b.nameAr })}
                inputMode="decimal"
                dir="ltr"
                placeholder={b.plannedQty}
                value={byQty[b.id] ?? ''}
                onChange={(e) => setByQty((all) => ({ ...all, [b.id]: latin(e.target.value) }))}
              />
            ))}
          </div>
        </>
      ) : null}
      {problem ? <p className="t-muted">{problem}</p> : null}
      <FailureAlert failure={failure} />
    </Dialog>
  );
}
