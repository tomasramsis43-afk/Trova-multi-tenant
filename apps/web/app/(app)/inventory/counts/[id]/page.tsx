'use client';

import { compare, sub } from '@trova/money';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  Confirm,
  COUNT_COST_RE,
  COUNT_QTY_RE,
  COUNT_STATUS,
  formatQty,
  itemLabel,
  latin,
  useItems,
  useLoad,
  type Item,
  type Warehouse,
  inventoryMessage,
} from '../../../../../components/inventory/common';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import { tr } from '../../../../../lib/i18n';

interface Count {
  id: string;
  warehouseId: string;
  date: string;
  status: keyof typeof COUNT_STATUS;
  memo: string | null;
  adjustmentId: string | null;
  lines: {
    itemId: string;
    lotCode: string | null;
    location?: string | null;
    bookQty: string;
    countedQty: string | null;
    unitCost: string;
  }[];
}

interface Entry {
  qty: string;
  unit: string;
  unitCost: string;
}
const NO_ENTRY: Entry = { qty: '', unit: '', unitCost: '' };

interface SendLine {
  itemId: string;
  qty: string;
  unit?: string;
  unitCost?: string;
  lotCode?: string;
}

/** A lot found on the shelf that the books do not know. */
function FoundLot({ items, save }: { items: Item[]; save: (l: SendLine) => Promise<boolean> }) {
  const [itemId, setItemId] = useState('');
  const [lotCode, setLotCode] = useState('');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const valid =
    !!itemId &&
    !!lotCode.trim() &&
    COUNT_QTY_RE.test(latin(qty)) &&
    (!cost || COUNT_COST_RE.test(latin(cost)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const ok = await save({
      itemId,
      lotCode: lotCode.trim(),
      qty: latin(qty),
      ...(cost ? { unitCost: latin(cost) } : {}),
    });
    if (ok) {
      setLotCode('');
      setQty('');
      setCost('');
    }
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">{tr('تشغيلة أو رقم تسلسلي غير مسجل')}</div>
      <form className="t-panel-b t-row" style={{ flexWrap: 'wrap' }} onSubmit={submit}>
        <SelectField
          label={tr('الصنف المتتبَّع')}
          value={itemId}
          onChange={(e) => setItemId(e.target.value)}
        >
          <option value="">{tr('اختر صنفًا')}</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {itemLabel(i)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('رقم التشغيلة')}
          value={lotCode}
          maxLength={80}
          dir="ltr"
          onChange={(e) => setLotCode(e.target.value)}
        />
        <Field
          label={tr('الكمية المعدودة')}
          value={qty}
          dir="ltr"
          onChange={(e) => setQty(e.target.value)}
        />
        <Field
          label={tr('التكلفة')}
          value={cost}
          dir="ltr"
          onChange={(e) => setCost(e.target.value)}
        />
        <button type="submit" className="t-btn t-btn-secondary" disabled={!valid}>
          {tr('إضافة للجرد')}
        </button>
      </form>
    </section>
  );
}

export default function CountPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const count = useLoad<Count>(`/v1/inventory/counts/${id}`);
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const { items, byId } = useItems();
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [units, setUnits] = useState<Record<string, string[]>>({});
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState<'complete' | 'cancel' | null>(null);

  const c = count.data;
  if (!c) return count.error ? <Alert tone="bad" title={count.error} /> : <Loading />;

  const manage = can(access, 'inventory.counts.manage');
  const editable = manage && c.status === 'open';
  const keyOf = (l: { itemId: string; lotCode: string | null }) => `${l.itemId}|${l.lotCode ?? ''}`;
  const entry = (k: string) => entries[k] ?? NO_ENTRY;
  const set = (k: string, patch: Partial<Entry>) =>
    setEntries((e) => ({ ...e, [k]: { ...(e[k] ?? NO_ENTRY), ...patch } }));

  const pending: SendLine[] = [];
  let bad = false;
  for (const l of c.lines) {
    const e = entry(keyOf(l));
    if (!e.qty && !e.unitCost) continue;
    // A cost alone re-sends the saved quantity, which is already in the base unit.
    const qty = latin(e.qty) || (e.unit ? '' : (l.countedQty ?? ''));
    const cost = latin(e.unitCost);
    if (!COUNT_QTY_RE.test(qty) || (cost && !COUNT_COST_RE.test(cost))) {
      bad = true;
      continue;
    }
    pending.push({
      itemId: l.itemId,
      qty,
      ...(e.unit ? { unit: e.unit } : {}),
      ...(cost ? { unitCost: cost } : {}),
      ...(l.lotCode ? { lotCode: l.lotCode } : {}),
    });
  }
  const uncounted = c.lines.filter((l) => l.countedQty === null).length;
  const dirty = Object.values(entries).some((e) => e.qty || e.unitCost);
  // A surplus with no cost would enter the books for nothing.
  const free = c.lines.filter(
    (l) =>
      l.countedQty !== null &&
      compare(l.countedQty, l.bookQty) > 0 &&
      compare(l.unitCost, '0') === 0,
  ).length;
  const freeWarning = tr(
    '{free} سطرًا فيه زيادة بلا تكلفة، وستُضاف للمخزون بقيمة صفر. اكتب التكلفة واحفظ العدّ.',
    { free },
    free === 1 ? 'one' : undefined,
  );

  async function send(lines: SendLine[]): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      for (let i = 0; i < lines.length; i += 500) {
        await api(`/v1/inventory/counts/${id}/lines`, {
          method: 'PUT',
          body: { lines: lines.slice(i, i + 500) },
        });
      }
      await count.reload();
      setNotice(tr('حُفظت الكميات.'));
      return true;
    } catch (err) {
      setError(inventoryMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function finish(action: 'complete' | 'cancel') {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ adjustmentId: string | null } | undefined>(
        `/v1/inventory/counts/${id}/${action}`,
        { method: 'POST' },
      );
      if (action === 'complete') {
        setNotice(
          r?.adjustmentId
            ? tr('انتهى الجرد، وأُنشئت مسودة تسوية بالفروق. راجعها ثم رحّلها.')
            : tr('انتهى الجرد ولا توجد فروق.'),
        );
      }
      await count.reload();
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  async function loadUnits(itemId: string) {
    if (units[itemId]) return;
    try {
      const rows = await api<{ unit: string }[]>(`/v1/inventory/items/${itemId}/units`);
      setUnits((u) => ({ ...u, [itemId]: rows.map((r) => r.unit) }));
    } catch (err) {
      setError(inventoryMessage(err));
    }
  }

  const name = (itemId: string) => {
    const i = byId.get(itemId);
    return i ? itemLabel(i) : itemId;
  };
  const q = filter.trim().toLowerCase();
  const shown = c.lines.filter((l) => {
    if (!q) return true;
    const i = byId.get(l.itemId);
    const codes = [i?.barcode ?? '', ...(i?.barcodes ?? [])].join(' ');
    return `${name(l.itemId)} ${codes} ${l.lotCode ?? ''} ${l.location ?? ''}`
      .toLowerCase()
      .includes(q);
  });
  const st = COUNT_STATUS[c.status];

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {tr('جرد')} {formatDate(c.date)}
          </h1>
          <p className="t-muted">
            {warehouses.data?.find((w) => w.id === c.warehouseId)?.nameAr ?? ''}
            {c.memo ? ` · ${c.memo}` : ''}
          </p>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${st.tone}`}>{tr(st.text)}</span>
          {editable ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={busy}
                onClick={() => setAsking('cancel')}
              >
                {tr('إلغاء الجرد')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy || dirty || uncounted > 0}
                onClick={() => setAsking('complete')}
              >
                {tr('إنهاء الجرد')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {c.adjustmentId ? (
        <p>
          <Link href={`/inventory/adjustments/${c.adjustmentId}`}>{tr('عرض تسوية الفروق')}</Link>
        </p>
      ) : null}
      {editable && uncounted > 0 ? (
        <p className="t-muted">
          {uncounted === 1
            ? tr('متبقٍ {uncounted} سطرًا بلا عدّ. أدخل 0 لما لم تجده.', { uncounted }, 'one')
            : tr('متبقٍ {uncounted} سطرًا بلا عدّ. أدخل 0 لما لم تجده.', { uncounted })}
        </p>
      ) : null}
      {editable && free > 0 ? <Alert tone="warn" title={freeWarning} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <input
            className="t-input"
            style={{ flex: 1, minWidth: 200 }}
            aria-label={tr('تصفية الأسطر')}
            placeholder={tr('الاسم أو الرمز أو الباركود')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        {c.lines.length === 0 ? (
          <Empty title={tr('لا توجد أرصدة دفترية في هذا الجرد')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الصنف')}</th>
                  <th className="n">{tr('الدفتري')}</th>
                  <th className="n">{tr('المعدود')}</th>
                  <th className="n">{tr('الفرق')}</th>
                  <th className="n">{tr('التكلفة')}</th>
                  {editable ? <th style={{ minWidth: 260 }}>{tr('إدخال العدّ')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => {
                  const k = keyOf(l);
                  const e = entry(k);
                  const label = `${name(l.itemId)}${l.lotCode ? ` ${l.lotCode}` : ''}`;
                  return (
                    <tr key={k}>
                      <td>
                        {name(l.itemId)}
                        {l.lotCode ? <span className="t-sub t-num">{l.lotCode}</span> : null}
                        {l.location ? <span className="t-sub">{l.location}</span> : null}
                      </td>
                      <td className="n t-num">{formatQty(l.bookQty)}</td>
                      <td className="n t-num">
                        {l.countedQty === null ? '—' : formatQty(l.countedQty)}
                      </td>
                      <td className="n t-num" dir="ltr">
                        {l.countedQty === null ? '' : formatQty(sub(l.countedQty, l.bookQty))}
                      </td>
                      <td className="n t-num">{formatAmount(l.unitCost, 4)}</td>
                      {editable ? (
                        <td>
                          <div className="t-row">
                            <input
                              className="t-input t-num"
                              style={{ width: 90 }}
                              dir="ltr"
                              inputMode="decimal"
                              aria-label={tr('الكمية المعدودة {label}', { label })}
                              value={e.qty}
                              onChange={(ev) => set(k, { qty: ev.target.value })}
                            />
                            <select
                              className="t-select"
                              aria-label={tr('الوحدة {label}', { label })}
                              value={e.unit}
                              onFocus={() => void loadUnits(l.itemId)}
                              onChange={(ev) => set(k, { unit: ev.target.value })}
                            >
                              <option value="">
                                {byId.get(l.itemId)?.baseUnit ?? tr('الأساس')}
                              </option>
                              {(units[l.itemId] ?? []).map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                            <input
                              className="t-input t-num"
                              style={{ width: 90 }}
                              dir="ltr"
                              inputMode="decimal"
                              placeholder={tr('تكلفة')}
                              aria-label={tr('تكلفة الوحدة {label}', { label })}
                              value={e.unitCost}
                              onChange={(ev) => set(k, { unitCost: ev.target.value })}
                            />
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {editable ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || bad || pending.length === 0}
              onClick={() => void send(pending).then((ok) => ok && setEntries({}))}
            >
              {tr('حفظ العدّ')}
            </button>
            {bad ? <span className="t-error">{tr('راجع الأرقام المدخلة.')}</span> : null}
          </div>
        ) : null}
      </section>
      {editable ? (
        <FoundLot
          items={items.filter((i) => i.isActive && i.tracking !== 'none')}
          save={(l) => send([l])}
        />
      ) : null}
      {asking === 'complete' ? (
        <Confirm
          title={tr('إنهاء الجرد')}
          action={tr('تأكيد الإنهاء')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void finish('complete')}
        >
          {tr('سيُقفل الجرد وتُنشأ مسودة تسوية بالفروق. لا يمكن تعديل العدّ بعدها.')}
          {free > 0 ? <span className="t-error">{freeWarning}</span> : null}
        </Confirm>
      ) : null}
      {asking === 'cancel' ? (
        <Confirm
          title={tr('إلغاء الجرد')}
          action={tr('تأكيد الإلغاء')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void finish('cancel')}
        >
          {tr('سيُلغى الجرد وتُهمل الكميات المدخلة، ولا تتغير الأرصدة.')}
        </Confirm>
      ) : null}
    </>
  );
}
