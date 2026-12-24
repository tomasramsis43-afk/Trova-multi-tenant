'use client';

import { useRef, useState, type FormEvent } from 'react';
import {
  Confirm,
  formatQty,
  isQty,
  ItemFinder,
  ItemSelect,
  itemLabel,
  latin,
  useItems,
  useLoad,
  type Item,
  type Warehouse,
  inventoryMessage,
} from '../../../../components/inventory/common';
import { QtyPaper } from '../../../../components/print/qty-paper';
import { Alert, Dialog, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

interface Line {
  key: number;
  itemId: string;
  qty: string;
  lotCode: string;
}
let nextKey = 1;
const blank = (itemId = ''): Line => ({ key: nextKey++, itemId, qty: '', lotCode: '' });

interface Moved {
  lineNo: number;
  itemId: string;
  qty: string;
  totalCost: string;
}
interface Past {
  id: string;
  number?: string | null;
  date: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  memo: string | null;
  lineCount: number;
  value: string;
}
interface Draft {
  id: string;
  date: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  memo: string | null;
  lines: { itemId: string; qty: string; lotCode: string | null }[];
}
interface TransferDoc {
  number: string | null;
  status: string;
  date: string;
  memo: string | null;
  from: { code: string; name: string };
  to: { code: string; name: string };
  lines: {
    lineNo: number;
    itemId: string;
    code: string;
    nameAr: string;
    unit: string;
    qty: string;
    lotCode: string | null;
    expiryDate: string | null;
  }[];
}
interface Balance {
  itemId: string;
  qty: string;
}
interface Lot {
  itemId: string;
  lotCode: string;
  qty: string;
  expiryDate: string | null;
}

export default function TransfersPage() {
  const { access } = useSession();
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const { items, byId, search, error: itemsError } = useItems();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [date, setDate] = useState(today());
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<Line[]>(() => [blank()]);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Moved[] | null>(null);
  const past = useLoad<Past[]>(
    can(access, 'inventory.stock.view') ? '/v1/inventory/transfers' : null,
  );
  const drafts = useLoad<Draft[]>(
    can(access, 'inventory.stock.view') ? '/v1/inventory/transfers/drafts' : null,
  );
  // The saved draft the form is editing, if any.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [printing, setPrinting] = useState<TransferDoc | null>(null);
  // Balances and lots of the source help the user; the server is what decides.
  const view = can(access, 'inventory.stock.view') && from;
  const balances = useLoad<Balance[]>(view ? `/v1/inventory/stock?warehouseId=${from}` : null);
  const lots = useLoad<Lot[]>(view ? `/v1/inventory/lots?warehouseId=${from}` : null);

  // The transfer id makes a repeated send move nothing. It stays until the form changes.
  const transferId = useRef<string | null>(null);
  const changed = () => {
    transferId.current = null;
    setDone(null);
  };

  const onHand = new Map((view ? (balances.data ?? []) : []).map((b) => [b.itemId, b.qty]));
  const used = lines.filter((l) => l.itemId || l.qty);
  const tracked = (l: Line) => (byId.get(l.itemId)?.tracking ?? 'none') !== 'none';
  const problem = (l: Line) => {
    if (!l.itemId) return tr('اختر الصنف');
    if (!isQty(latin(l.qty))) return tr('أدخل كمية أكبر من صفر');
    if (tracked(l) && !l.lotCode.trim()) return tr('أدخل التشغيلة أو الرقم التسلسلي');
    return null;
  };
  const valid =
    !!from &&
    !!to &&
    from !== to &&
    !!date &&
    used.length > 0 &&
    used.length <= 500 &&
    used.every((l) => !problem(l));

  const set = (key: number, patch: Partial<Line>) => {
    changed();
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };
  const add = (item: Item) => {
    changed();
    setLines((ls) => [...ls.filter((l) => l.itemId || l.qty), blank(item.id)]);
  };

  const body = () => ({
    fromWarehouseId: from,
    toWarehouseId: to,
    date,
    memo: memo.trim() || undefined,
    lines: used.map((l) => {
      const lotCode = tracked(l) ? l.lotCode.trim() : '';
      const expiry = lots.data?.find(
        (x) => x.itemId === l.itemId && x.lotCode === lotCode,
      )?.expiryDate;
      return {
        itemId: l.itemId,
        qty: latin(l.qty),
        ...(lotCode ? { lotCode } : {}),
        ...(expiry ? { expiryDate: expiry } : {}),
      };
    }),
  });

  const clear = () => {
    changed();
    setDraftId(null);
    setLines([blank()]);
    setMemo('');
  };
  const reload = () =>
    Promise.all([balances.reload(), lots.reload(), past.reload(), drafts.reload()]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }

  const saveDraft = () =>
    api<{ id: string }>(`/v1/inventory/transfers/drafts${draftId ? `/${draftId}` : ''}`, {
      method: draftId ? 'PUT' : 'POST',
      body: body(),
    });

  const send = () =>
    run(async () => {
      let r: { lines: Moved[] | number };
      if (draftId) {
        // Posting a draft moves what was last typed.
        await saveDraft();
        r = await api(`/v1/inventory/transfers/drafts/${draftId}/post`, { method: 'POST' });
      } else {
        transferId.current ??= crypto.randomUUID();
        r = await api('/v1/inventory/transfers', {
          method: 'POST',
          body: { id: transferId.current, ...body() },
        });
      }
      transferId.current = null;
      clear();
      setDone(Array.isArray(r.lines) ? r.lines : []);
      await reload();
    });

  const save = () =>
    run(async () => {
      await saveDraft();
      clear();
      await drafts.reload();
    });

  const edit = (d: Draft) => {
    changed();
    setDraftId(d.id);
    setFrom(d.fromWarehouseId);
    setTo(d.toWarehouseId);
    setDate(d.date);
    setMemo(d.memo ?? '');
    setLines(d.lines.map((l) => ({ ...blank(l.itemId), qty: l.qty, lotCode: l.lotCode ?? '' })));
  };

  const remove = (d: Draft) => {
    if (!window.confirm(tr('حذف المسودة؟'))) return;
    void run(async () => {
      await api(`/v1/inventory/transfers/drafts/${d.id}`, { method: 'DELETE' });
      if (draftId === d.id) clear();
      await drafts.reload();
    });
  };

  const print = (id: string) =>
    run(async () => setPrinting(await api<TransferDoc>(`/v1/inventory/transfers/${id}`)));

  if (!warehouses.data) {
    return warehouses.error ? <Alert tone="bad" title={warehouses.error} /> : <Loading />;
  }
  const active = warehouses.data.filter((w) => w.isActive);
  const options = active.map((w) => (
    <option key={w.id} value={w.id}>
      {w.code} {w.nameAr}
    </option>
  ));
  const nameOf = (id: string) => warehouses.data!.find((w) => w.id === id)?.nameAr ?? '';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) setAsking(true);
  };

  return (
    <form onSubmit={submit} noValidate>
      <div className="t-ph">
        <h1>{tr('تحويل بين المستودعات')}</h1>
      </div>
      {(error ?? itemsError) ? <Alert tone="bad" title={error ?? itemsError!} /> : null}
      {done ? (
        <Alert tone="info" title={tr('تم التحويل')}>
          {done
            .map((m) => {
              const i = byId.get(m.itemId);
              return `${i ? itemLabel(i) : m.itemId}: ${formatQty(m.qty)} (${formatAmount(m.totalCost)})`;
            })
            .join(tr('، '))}
        </Alert>
      ) : null}
      <section className="t-panel">
        <div
          className="t-panel-b"
          style={{
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          }}
        >
          <SelectField
            label={tr('من مستودع')}
            value={from}
            onChange={(e) => {
              changed();
              setFrom(e.target.value);
            }}
          >
            <option value="">{tr('اختر مستودعًا')}</option>
            {options}
          </SelectField>
          <SelectField
            label={tr('إلى مستودع')}
            value={to}
            error={from && from === to ? tr('اختر مستودعين مختلفين') : null}
            onChange={(e) => {
              changed();
              setTo(e.target.value);
            }}
          >
            <option value="">{tr('اختر مستودعًا')}</option>
            {options}
          </SelectField>
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => {
              changed();
              setDate(e.target.value);
            }}
          />
          <Field
            label={tr('البيان')}
            value={memo}
            maxLength={500}
            onChange={(e) => {
              changed();
              setMemo(e.target.value);
            }}
          />
        </div>
        <div className="t-panel-b">
          <ItemFinder search={search} onPick={add} />
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th style={{ minWidth: 200 }}>{tr('الصنف')}</th>
                <th style={{ minWidth: 100 }}>{tr('الكمية')}</th>
                <th style={{ minWidth: 160 }}>{tr('التشغيلة / التسلسلي')}</th>
                <th className="n">{tr('المتاح')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const why = l.itemId || l.qty ? problem(l) : null;
                const available = onHand.get(l.itemId);
                const known = (lots.data ?? []).filter((x) => x.itemId === l.itemId);
                return (
                  <tr key={l.key}>
                    <td>
                      <ItemSelect
                        label={tr('الصنف، السطر {n}', { n: i + 1 })}
                        value={l.itemId}
                        items={items}
                        onChange={(itemId) => set(l.key, { itemId, lotCode: '' })}
                      />
                      {why ? <span className="t-error">{why}</span> : null}
                    </td>
                    <td>
                      <input
                        className="t-input t-num"
                        dir="ltr"
                        inputMode="decimal"
                        aria-label={tr('الكمية، السطر {n}', { n: i + 1 })}
                        value={l.qty}
                        onChange={(e) => set(l.key, { qty: e.target.value })}
                      />
                    </td>
                    <td>
                      {tracked(l) ? (
                        <>
                          <input
                            className="t-input"
                            dir="ltr"
                            maxLength={80}
                            list={`lots-${l.key}`}
                            aria-label={tr('التشغيلة، السطر {n}', { n: i + 1 })}
                            value={l.lotCode}
                            onChange={(e) => set(l.key, { lotCode: e.target.value })}
                          />
                          <datalist id={`lots-${l.key}`}>
                            {known.map((x) => (
                              <option key={x.lotCode} value={x.lotCode}>
                                {formatQty(x.qty)}
                              </option>
                            ))}
                          </datalist>
                        </>
                      ) : (
                        <span className="t-faint">—</span>
                      )}
                    </td>
                    <td className="n t-num">{available ? formatQty(available) : ''}</td>
                    <td>
                      {lines.length > 1 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-icon t-btn-ghost"
                          aria-label={tr('حذف السطر {n}', { n: i + 1 })}
                          onClick={() => {
                            changed();
                            setLines((ls) => ls.filter((x) => x.key !== l.key));
                          }}
                        >
                          ×
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="t-panel-f">
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            onClick={() => {
              changed();
              setLines((ls) => [...ls, blank()]);
            }}
          >
            {tr('إضافة سطر')}
          </button>
          {draftId ? (
            <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={clear}>
              {tr('تحويل جديد')}
            </button>
          ) : null}
          {can(access, 'inventory.transfers.create') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !valid}
              onClick={() => void save()}
            >
              {tr('حفظ كمسودة')}
            </button>
          ) : null}
          {can(access, 'inventory.transfers.create') ? (
            <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
              {tr('تحويل')}
            </button>
          ) : null}
        </div>
      </section>
      {drafts.data && drafts.data.length > 0 ? (
        <section className="t-panel" aria-labelledby="draft-transfers">
          <div className="t-panel-h">
            <h2 id="draft-transfers">{tr('مسودات التحويل')}</h2>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <tbody>
                {drafts.data.map((d) => (
                  <tr key={d.id}>
                    <td className="t-num">{d.date}</td>
                    <td>{nameOf(d.fromWarehouseId)}</td>
                    <td>{nameOf(d.toWarehouseId)}</td>
                    <td className="n t-num">{d.lines.length}</td>
                    <td>{d.memo}</td>
                    <td>
                      {can(access, 'inventory.transfers.create') ? (
                        <>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={busy}
                            onClick={() => edit(d)}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={busy}
                            onClick={() => remove(d)}
                          >
                            {tr('حذف')}
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {past.data && past.data.length > 0 ? (
        <section className="t-panel" aria-labelledby="past-transfers">
          <div className="t-panel-h">
            <h2 id="past-transfers">{tr('آخر التحويلات')}</h2>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('من')}</th>
                  <th>{tr('إلى')}</th>
                  <th className="n">{tr('عدد الأسطر')}</th>
                  <th className="n">{tr('التكلفة')}</th>
                  <th>{tr('البيان')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {past.data.map((t) => (
                  <tr key={t.id}>
                    <td className="t-num">{t.number}</td>
                    <td className="t-num">{t.date}</td>
                    <td>{nameOf(t.fromWarehouseId)}</td>
                    <td>{nameOf(t.toWarehouseId)}</td>
                    <td className="n t-num">{t.lineCount}</td>
                    <td className="n t-num">{formatAmount(t.value)}</td>
                    <td>{t.memo}</td>
                    <td>
                      {t.number ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() => void print(t.id)}
                        >
                          {tr('طباعة', undefined, 'action')}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {printing ? (
        <Dialog
          title={tr('تحويل {number}', { number: printing.number ?? '' })}
          onClose={() => setPrinting(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setPrinting(null)}>
                {tr('إغلاق')}
              </button>
              <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
                {tr('طباعة', undefined, 'action')}
              </button>
            </>
          }
        >
          <ul>
            {printing.lines.map((l) => (
              <li key={l.lineNo}>
                {l.code} {l.nameAr}: {formatQty(l.qty)}
              </li>
            ))}
          </ul>
          <QtyPaper
            title="سند تحويل مخزني" // i18n-ignore
            number={printing.number}
            warning={null}
            partyLabel="إلى مستودع" // i18n-ignore
            party={`${printing.to.code} ${printing.to.name}`}
            date={printing.date}
            lines={printing.lines.map((l) => ({
              key: l.lineNo,
              name: `${l.code} ${l.nameAr}`,
              qty: `${formatQty(l.qty)} ${l.unit}`,
              note: l.lotCode,
            }))}
            notes={[`من مستودع: ${printing.from.code} ${printing.from.name}`, printing.memo]} // i18n-ignore
          />
        </Dialog>
      ) : null}
      {asking ? (
        <Confirm
          title={tr('تأكيد التحويل')}
          action={tr('تنفيذ التحويل')}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void send()}
        >
          {tr(
            'سينتقل مخزون {count} سطرًا من «{from}» إلى «{to}» فورًا.',
            { count: used.length, from: nameOf(from), to: nameOf(to) },
            used.length === 1 ? 'one' : undefined,
          )}
        </Confirm>
      ) : null}
    </form>
  );
}
