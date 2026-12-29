'use client';

import { compare } from '@trova/money';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import type { Adjustment } from '../../../../../components/inventory/adjustment-types';
import { canPickProject, type ProjectRef } from '../../../../../components/projects/data';
import { ProjectSelect } from '../../../../../components/projects/project-select';
import {
  ADJ_KIND,
  ItemFinder,
  ItemSelect,
  latin,
  offsetChoices,
  PRICE_RE,
  SIGNED_QTY_RE,
  useItems,
  useLoad,
  useOffsetAccounts,
  type Item,
  type Warehouse,
  inventoryMessage,
} from '../../../../../components/inventory/common';
import { Alert, Field, Loading, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { today } from '../../../../../lib/ledger';
import { useSession } from '../../../../../lib/session';
import { tr } from '../../../../../lib/i18n';

interface Line {
  key: number;
  itemId: string;
  qty: string;
  unitCost: string;
  lotCode: string;
  expiryDate: string;
}
let nextKey = 1;
const blank = (itemId = ''): Line => ({
  key: nextKey++,
  itemId,
  qty: '',
  unitCost: '',
  lotCode: '',
  expiryDate: '',
});

/** The quantity as the server takes it: an issue is stock going out. */
const signed = (typed: string, issue: boolean) => {
  const qty = latin(typed);
  return issue && qty ? `-${qty}` : qty;
};

/** What is wrong with one line, in the words the user reads; null when it can be sent. */
function problem(l: Line, kind: string, tracking: Item['tracking']): string | null {
  const qty = latin(l.qty);
  if (!l.itemId) return tr('اختر الصنف');
  if (!SIGNED_QTY_RE.test(qty) || compare(qty, '0') === 0) return tr('أدخل كمية غير صفرية');
  const up = compare(qty, '0') > 0;
  if (!up && kind === 'opening') return tr('الرصيد الافتتاحي موجب فقط');
  if (up && !PRICE_RE.test(latin(l.unitCost))) return tr('أدخل تكلفة الوحدة');
  if (tracking !== 'none' && !l.lotCode.trim()) return tr('أدخل التشغيلة أو الرقم التسلسلي');
  if (tracking === 'serial' && compare(qty.replace('-', ''), '1') !== 0) {
    return tr('كمية الرقم التسلسلي 1');
  }
  return null;
}

function Editor() {
  const router = useRouter();
  const params = useSearchParams();
  const draftId = params.get('draft');
  const { access } = useSession();
  /** Null: never had one and none was picked, so nothing is said about it. */
  const [projectId, setProjectId] = useState<string | null>(draftId ? null : params.get('project'));
  const [project, setProject] = useState<ProjectRef | null>(null);
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const accounts = useOffsetAccounts();
  const { items, byId, search, error: itemsError } = useItems();
  const [kind, setKind] = useState<Adjustment['kind']>('adjustment');
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(today());
  const [accountId, setAccountId] = useState('');
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<Line[]>(() => [blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(!draftId);
  /** Materials issued to a contract item: quantities are typed as what leaves the store. */
  const [item, setItem] = useState<{ id: string; name: string } | null>(() => {
    const id = draftId ? null : params.get('line');
    return id ? { id, name: params.get('lineName') ?? '' } : null;
  });

  useEffect(() => {
    if (!draftId) return;
    let stop = false;
    api<Adjustment>(`/v1/inventory/adjustments/${draftId}`)
      .then((d) => {
        if (stop) return;
        setKind(d.kind);
        setWarehouseId(d.warehouseId);
        setDate(d.date);
        setAccountId(d.offsetAccountId);
        setMemo(d.memo ?? '');
        setProjectId(d.projectId ?? '');
        setProject(d.project ?? null);
        const toItem = !!d.contractLineId;
        if (toItem) setItem({ id: d.contractLineId!, name: d.contractLineName ?? '' });
        setLines(
          d.lines.map((l) => ({
            key: nextKey++,
            itemId: l.itemId,
            qty: toItem ? l.qty.replace(/^-/, '') : l.qty,
            unitCost: l.unitCost ?? '',
            lotCode: l.lotCode ?? '',
            expiryDate: l.expiryDate ?? '',
          })),
        );
        setReady(true);
      })
      .catch((err) => !stop && setError(inventoryMessage(err)));
    return () => {
      stop = true;
    };
  }, [draftId]);

  const trackingOf = (l: Line): Item['tracking'] =>
    byId.get(l.itemId)?.tracking ?? (l.lotCode ? 'batch' : 'none');
  const used = lines.filter((l) => l.itemId || l.qty);
  const keys = used.map((l) => `${l.itemId} ${trackingOf(l) === 'none' ? '' : l.lotCode.trim()}`);
  const duplicate = new Set(keys).size !== keys.length;
  // Material issued to a project is a cost (or gives income back), never an opening balance.
  const picked = kind === 'opening' ? '' : (projectId ?? '');
  const sent = (l: Line): Line => ({ ...l, qty: signed(l.qty, !!item) });
  const offset = accounts.data?.find((a) => a.id === accountId);
  const wrongAccount =
    canPickProject(access) &&
    !!picked &&
    !!offset &&
    offset.type !== 'expense' &&
    offset.type !== 'revenue';
  const valid =
    !wrongAccount &&
    !!warehouseId &&
    !!accountId &&
    !!date &&
    used.length > 0 &&
    used.length <= 500 &&
    !duplicate &&
    used.every((l) => !problem(sent(l), kind, trackingOf(l))) &&
    (!item || (!!picked && offset?.type === 'expense'));

  const set = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function add(item: Item) {
    setLines((ls) => [...ls.filter((l) => l.itemId || l.qty), blank(item.id)]);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    const body = {
      kind,
      // Without the right to pick, the server keeps the link it has.
      ...(canPickProject(access) && projectId !== null ? { projectId: picked || null } : {}),
      warehouseId,
      date,
      offsetAccountId: accountId,
      memo: memo.trim() || undefined,
      ...(item ? { contractLineId: item.id } : {}),
      lines: used.map((l) => {
        const qty = signed(l.qty, !!item);
        const up = compare(qty, '0') > 0;
        const tracked = trackingOf(l) !== 'none';
        return {
          itemId: l.itemId,
          qty,
          ...(up ? { unitCost: latin(l.unitCost) } : {}),
          ...(tracked ? { lotCode: l.lotCode.trim() } : {}),
          ...(tracked && up && l.expiryDate ? { expiryDate: l.expiryDate } : {}),
        };
      }),
    };
    try {
      if (draftId) {
        await api(`/v1/inventory/adjustments/${draftId}`, { method: 'PUT', body });
        router.push(`/inventory/adjustments/${draftId}`);
      } else {
        const r = await api<{ id: string }>('/v1/inventory/adjustments', { method: 'POST', body });
        router.push(`/inventory/adjustments/${r.id}`);
      }
    } catch (err) {
      setError(inventoryMessage(err));
      setBusy(false);
    }
  }

  const loadError = warehouses.error ?? accounts.error ?? itemsError;
  if (!ready || !warehouses.data || !accounts.data) {
    return (error ?? loadError) ? <Alert tone="bad" title={error ?? loadError!} /> : <Loading />;
  }

  const choices = offsetChoices(accounts.data).filter((a) =>
    item ? a.type === 'expense' : kind !== 'opening' || a.type === 'equity',
  );

  return (
    <form onSubmit={submit} noValidate>
      <div className="t-ph">
        <h1>
          {item ? tr('صرف مواد على بند') : draftId ? tr('تعديل مسودة تسوية') : tr('تسوية جديدة')}
        </h1>
      </div>
      {item ? <p>{tr('البند: {name}', { name: item.name })}</p> : null}
      {(error ?? loadError) ? <Alert tone="bad" title={error ?? loadError!} /> : null}
      <section className="t-panel">
        <div
          className="t-panel-b"
          style={{
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          }}
        >
          {item ? null : (
            <SelectField
              label={tr('النوع')}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as Adjustment['kind']);
                setAccountId('');
              }}
            >
              {Object.entries(ADJ_KIND).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </SelectField>
          )}
          <SelectField
            label={tr('المستودع')}
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">{tr('اختر مستودعًا')}</option>
            {warehouses.data
              .filter((w) => w.isActive || w.id === warehouseId)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} {w.nameAr}
                </option>
              ))}
          </SelectField>
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {kind === 'opening' || item ? null : (
            <ProjectSelect value={picked} current={project} onChange={setProjectId} />
          )}
          <SelectField
            label={tr('الحساب المقابل')}
            value={accountId}
            error={wrongAccount ? tr('مع المشروع اختر حساب مصروف أو إيراد') : null}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">{tr('اختر حسابًا')}</option>
            {choices.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.nameAr}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('البيان')}
            value={memo}
            maxLength={500}
            onChange={(e) => setMemo(e.target.value)}
          />
        </div>
        <div className="t-panel-b">
          <ItemFinder search={search} onPick={add} />
          {kind === 'adjustment' && !item ? (
            <span className="t-hint">{tr('الكمية الموجبة تزيد المخزون، والسالبة تنقصه.')}</span>
          ) : null}
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th style={{ minWidth: 200 }}>{tr('الصنف')}</th>
                <th style={{ minWidth: 100 }}>{tr('الكمية')}</th>
                <th style={{ minWidth: 110 }}>{tr('تكلفة الوحدة')}</th>
                <th style={{ minWidth: 160 }}>{tr('التشغيلة / التسلسلي')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const tracking = trackingOf(l);
                const qty = latin(l.qty);
                const down = !!item || qty.startsWith('-');
                const why = l.itemId || l.qty ? problem(sent(l), kind, tracking) : null;
                return (
                  <tr key={l.key}>
                    <td>
                      <ItemSelect
                        label={tr('الصنف، السطر {n}', { n: i + 1 })}
                        value={l.itemId}
                        items={items}
                        onChange={(itemId) => set(l.key, { itemId, lotCode: '', expiryDate: '' })}
                      />
                      {why ? <span className="t-error">{why}</span> : null}
                    </td>
                    <td>
                      <input
                        className="t-input t-num"
                        dir="ltr"
                        aria-label={tr('الكمية، السطر {n}', { n: i + 1 })}
                        value={l.qty}
                        onChange={(e) => set(l.key, { qty: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className="t-input t-num"
                        dir="ltr"
                        inputMode="decimal"
                        aria-label={tr('تكلفة الوحدة، السطر {n}', { n: i + 1 })}
                        value={down ? '' : l.unitCost}
                        disabled={down}
                        onChange={(e) => set(l.key, { unitCost: e.target.value })}
                      />
                    </td>
                    <td>
                      {tracking !== 'none' ? (
                        <>
                          <input
                            className="t-input"
                            dir="ltr"
                            maxLength={80}
                            aria-label={tr('التشغيلة، السطر {n}', { n: i + 1 })}
                            value={l.lotCode}
                            onChange={(e) => set(l.key, { lotCode: e.target.value })}
                          />
                          {!down ? (
                            <input
                              className="t-input"
                              type="date"
                              aria-label={tr('تاريخ الانتهاء، السطر {n}', { n: i + 1 })}
                              value={l.expiryDate}
                              onChange={(e) => set(l.key, { expiryDate: e.target.value })}
                            />
                          ) : null}
                        </>
                      ) : (
                        <span className="t-faint">—</span>
                      )}
                    </td>
                    <td>
                      {lines.length > 1 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-icon t-btn-ghost"
                          aria-label={tr('حذف السطر {n}', { n: i + 1 })}
                          onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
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
        {duplicate ? <Alert tone="warn" title={tr('الصنف مكرر بنفس التشغيلة.')} /> : null}
        <div className="t-panel-f">
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            onClick={() => setLines((ls) => [...ls, blank()])}
          >
            {tr('إضافة سطر')}
          </button>
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ كمسودة')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-ghost"
            onClick={() => router.back()}
            disabled={busy}
          >
            {tr('إلغاء')}
          </button>
        </div>
      </section>
    </form>
  );
}

export default function NewAdjustmentPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
