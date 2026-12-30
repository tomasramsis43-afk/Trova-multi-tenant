'use client';

import { useState } from 'react';
import { latin } from '../../../../components/inventory/common';
import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import { R, restaurantMessage, useBranch, useLive } from '../../../../components/restaurant/data';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const REASONS = {
  expired: 'انتهاء الصلاحية',
  spoiled: 'تلف أو فساد',
  preparation: 'خطأ في التحضير',
  returned: 'مرتجع من العميل',
  breakage: 'كسر أو انسكاب',
  other: 'سبب آخر',
};

const STATUS: Record<string, string> = {
  draft: 'مسودة في المخزون',
  pending_approval: 'بانتظار الاعتماد',
  rejected: 'مرفوض',
  reversed: 'معكوس',
};

interface Options {
  warehouses: { id: string; name: string }[];
  items: { id: string; name: string; unit: string | null; tracked: boolean }[];
  lots: { itemId: string; warehouseId: string; lotCode: string; qty: string }[];
}
interface Entry {
  id: string;
  date: string;
  reason: keyof typeof REASONS;
  note: string | null;
  status: string;
  number: string | null;
  dishes: { name: string; qty: string }[];
  lines: { name: string; unit: string; qty: string }[];
  cost: string | null;
}
interface Line {
  itemId: string;
  qty: string;
  lotCode: string;
}

const listed = (rows: { name: string; qty: string }[]) =>
  rows.map((l) => `${l.name} × ${latin(l.qty)}`).join('، '); // i18n-ignore
const blank = (): Line => ({ itemId: '', qty: '', lotCode: '' });
const monthStart = () => `${today().slice(0, 7)}-01`;
const valid = (q: string) => /^\d{1,12}(\.\d{1,4})?$/.test(q) && Number(q) > 0;

export default function RestaurantWastePage() {
  const { access } = useSession();
  const { branches, branchId, choose, error: branchError } = useBranch();
  const may = can(access, 'restaurant.waste.manage');
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const options = useLive(
    () => api<Options>(`${R}/waste/options?branchId=${branchId}`),
    may && branchId ? branchId : null,
  );
  const list = useLive(
    () => api<Entry[]>(`${R}/waste?branchId=${branchId}&from=${from}&to=${to}`),
    branchId ? `${branchId}:${from}:${to}` : null,
  );
  const [chosen, setChosen] = useState('');
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState<keyof typeof REASONS>('expired');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([blank()]);
  // One form, one record: sending it again after a lost answer cannot write it off twice.
  const [formId, setFormId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const warehouse =
    options.data?.warehouses.find((w) => w.id === chosen)?.id ?? options.data?.warehouses[0]?.id;
  const item = (id: string) => options.data?.items.find((i) => i.id === id);
  const lotsOf = (id: string) =>
    options.data?.lots.filter((l) => l.itemId === id && l.warehouseId === warehouse) ?? [];
  const filled = lines.filter((l) => l.itemId || l.qty);
  const ready =
    !!warehouse &&
    filled.length > 0 &&
    filled.every((l) => l.itemId && valid(l.qty) && (!item(l.itemId)?.tracked || l.lotCode));

  const change = (i: number, patch: Partial<Line>) =>
    setLines((all) => all.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const res = await api<{ status: string }>(`${R}/waste`, {
        method: 'POST',
        body: {
          id: formId,
          warehouseId: warehouse,
          date,
          reason,
          ...(note.trim() ? { note: note.trim() } : {}),
          lines: filled.map((l) => ({
            itemId: l.itemId,
            qty: l.qty,
            ...(l.lotCode ? { lotCode: l.lotCode } : {}),
          })),
        },
      });
      setSaved(
        res.status === 'posted'
          ? tr('سُجّل الهالك وخرج من المخزون.')
          : tr('سُجّل الهالك وأُرسل للاعتماد.'),
      );
      setLines([blank()]);
      setNote('');
      setFormId(crypto.randomUUID());
      list.reload();
      options.reload();
    } catch (err) {
      setError(restaurantMessage(err));
      // Recorded by an answer that never arrived: start a new form, and show what is there.
      if (err instanceof ApiError && err.code === 'WASTE_ALREADY_RECORDED') {
        setLines([blank()]);
        setNote('');
        setFormId(crypto.randomUUID());
        list.reload();
        options.reload();
      }
    } finally {
      setBusy(false);
    }
  }

  const failed = branchError ?? options.error ?? list.error;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الهالك والتالف')}</h1>
          <p>
            {tr(
              'ما يُرمى من المطبخ يخرج من المخزون بتكلفته. تسجيل الطبق يُخرج مكوناته حسب قائمة المكونات.',
            )}
          </p>
        </div>
        <div className="t-row t-push">
          <BranchPicker
            branches={branches}
            value={branchId}
            onChange={(id) => {
              choose(id);
              setLines((all) => all.map((l) => ({ ...l, lotCode: '' })));
            }}
          />
        </div>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {may && options.data ? (
        <section className="t-panel">
          <h2>{tr('تسجيل جديد')}</h2>
          {error ? <Alert tone="bad" title={error} /> : null}
          {saved ? <Alert tone="info" title={saved} /> : null}
          <div className="t-row">
            <SelectField
              label={tr('المستودع')}
              value={warehouse ?? ''}
              onChange={(e) => {
                setChosen(e.target.value);
                setLines((all) => all.map((l) => ({ ...l, lotCode: '' })));
              }}
            >
              {options.data.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('التاريخ')}
              type="date"
              value={date}
              max={today()}
              onChange={(e) => setDate(e.target.value)}
            />
            <SelectField
              label={tr('السبب')}
              value={reason}
              onChange={(e) => setReason(e.target.value as keyof typeof REASONS)}
            >
              {Object.entries(REASONS).map(([key, name]) => (
                <option key={key} value={key}>
                  {tr(name)}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('ملاحظة')}
              value={note}
              maxLength={300}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {lines.map((line, i) => (
            <div className="t-row" key={i}>
              <SelectField
                label={tr('الصنف')}
                value={line.itemId}
                onChange={(e) => change(i, { itemId: e.target.value, lotCode: '' })}
              >
                <option value="">{tr('اختر')}</option>
                {options.data!.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.unit ? `${it.name} (${it.unit})` : tr('{name} (طبق)', { name: it.name })}
                  </option>
                ))}
              </SelectField>
              {item(line.itemId)?.tracked ? (
                <SelectField
                  label={tr('التشغيلة')}
                  value={line.lotCode}
                  onChange={(e) => change(i, { lotCode: e.target.value })}
                >
                  <option value="">{tr('اختر')}</option>
                  {lotsOf(line.itemId).map((l) => (
                    <option key={l.lotCode} value={l.lotCode}>
                      {`${l.lotCode} (${latin(l.qty)})`}
                    </option>
                  ))}
                </SelectField>
              ) : null}
              <Field
                label={tr('الكمية')}
                inputMode="decimal"
                value={line.qty}
                onChange={(e) => change(i, { qty: latin(e.target.value) })}
              />
              {lines.length > 1 ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setLines((all) => all.filter((_, n) => n !== i))}
                >
                  {tr('حذف')}
                </button>
              ) : null}
            </div>
          ))}
          <div className="t-row">
            <button
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => setLines((all) => [...all, blank()])}
            >
              {tr('إضافة سطر')}
            </button>
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!ready || busy}
              onClick={() => void save()}
            >
              {tr('تسجيل الهالك')}
            </button>
          </div>
        </section>
      ) : null}
      <section className="t-panel">
        <h2>{tr('السجل')}</h2>
        <div className="t-row">
          <Field
            label={tr('من')}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <Field label={tr('إلى')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {!list.data ? (
          failed ? null : (
            <Loading />
          )
        ) : list.data.length ? (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('السبب')}</th>
                  <th>{tr('ما سُجّل')}</th>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التكلفة')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((e) => (
                  <tr key={e.id}>
                    <td data-label={tr('التاريخ')}>{e.date}</td>
                    <td data-label={tr('السبب')}>
                      {tr(REASONS[e.reason])}
                      {e.note ? <div className="t-muted">{e.note}</div> : null}
                    </td>
                    <td data-label={tr('ما سُجّل')}>
                      {listed(e.dishes.length ? e.dishes : e.lines)}
                      {e.dishes.length ? (
                        <div className="t-muted">
                          {tr('المكونات الخارجة: {list}', { list: listed(e.lines) })}
                        </div>
                      ) : null}
                    </td>
                    <td data-label={tr('الرقم')}>
                      {e.number ?? '—'}
                      {STATUS[e.status] ? (
                        <div className="t-muted">{tr(STATUS[e.status]!)}</div>
                      ) : null}
                    </td>
                    <td data-label={tr('التكلفة')}>{e.cost ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={tr('لا يوجد هالك مسجّل في هذه الفترة')} />
        )}
      </section>
    </>
  );
}
