'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { compare, sub } from '@trova/money';
import {
  ConfirmDialog,
  ORDER_STATUS,
  Pending,
  RECEIPT_STATUS,
  StatusBadge,
  errorText,
  money,
  PackQty,
  useLoad,
} from '../../../../components/purchases/common';
import { ProjectLink } from '../../../../components/projects/project-select';
import { InvoiceEditor, type PrefillLine } from '../../../../components/purchases/invoice-editor';
import { shortageLines } from '../../../../components/purchases/shortage';
import type {
  InvoiceRow,
  Order,
  OrderPart,
  OrderRow,
  ReceiptRow,
} from '../../../../components/purchases/types';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { PurchasePaper } from '../../../../components/purchases/paper';
import { tr } from '../../../../lib/i18n';

type View =
  | { kind: 'list' }
  | {
      kind: 'edit';
      draft: Order | null;
      project?: string;
      need?: { warehouseId: string; lines: PrefillLine[] } | 'failed';
    }
  | { kind: 'need' }
  | { kind: 'show'; id: string };

const PART: Record<OrderPart, { text: string; tone: string }> = {
  none: { text: 'لا', tone: '' },
  partial: { text: 'جزئي', tone: 'is-warn' },
  full: { text: 'كامل', tone: 'is-ok' },
};

function Orders() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const params = useSearchParams();
  const [view, setView] = useState<View>(() => {
    const id = params.get('id');
    const project = params.get('project');
    if (id) return { kind: 'show', id };
    if (project && can(access, 'purchases.orders.create')) {
      return { kind: 'edit', draft: null, project };
    }
    // ?need=1: a new order already holding what the planned production is short of.
    if (params.get('need') && can(access, 'purchases.orders.create')) return { kind: 'need' };
    return { kind: 'list' };
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const search = useDocSearch();
  const fetchRows = (offset = 0) =>
    api<OrderRow[]>(
      search.url(
        `/v1/purchases/orders?limit=200${status ? `&status=${status}` : ''}${offset ? `&offset=${offset}` : ''}`,
      ),
    );
  const list = useLoad(() => fetchRows(), `${status}|${search.key}`);
  const older = useMore(list.data, fetchRows);
  useEffect(() => {
    if (view.kind !== 'need') return;
    let stop = false;
    const warehouseId = params.get('warehouse') ?? '';
    // Read once: coming back or reloading must not fill a second order.
    const done = (need: Extract<View, { kind: 'edit' }>['need']) => {
      if (stop) return;
      window.history.replaceState(null, '', '/purchases/orders');
      setView({ kind: 'edit', draft: null, need });
    };
    shortageLines(warehouseId).then(
      (lines) => done({ warehouseId, lines }),
      () => done('failed'),
    );
    return () => {
      stop = true;
    };
  }, [view.kind]);
  const back = () => {
    setNotice(null);
    setView({ kind: 'list' });
    list.reload();
  };

  if (view.kind === 'need') return <Loading />;
  if (view.kind === 'edit') {
    const need = view.need;
    return (
      <>
        {need === 'failed' ? (
          <Alert tone="warn" title={tr('تعذّر حساب المواد الخام الناقصة. أضف السطور بنفسك.')} />
        ) : need ? (
          <Alert
            tone="warn"
            title={
              need.lines.length
                ? tr('الكميات هي ناقص الإنتاج المخطط بعد خصم المطلوب من الموردين. راجعها.')
                : tr('كل الناقص مطلوب من الموردين بالفعل.')
            }
          />
        ) : null}
        <InvoiceEditor
          kind="order"
          draft={view.draft}
          newProjectId={view.project}
          prefill={need === 'failed' ? undefined : need?.lines}
          prefillWarehouseId={need === 'failed' ? undefined : need?.warehouseId}
          onCancel={back}
          onDone={(id) => {
            setNotice(tr('حُفظت المسودة. أكّد الأمر ليصبح جاهزًا للاستلام.'));
            setView({ kind: 'show', id });
          }}
        />
      </>
    );
  }
  if (view.kind === 'show') {
    return (
      <OrderView
        id={view.id}
        notice={notice}
        setNotice={setNotice}
        onBack={back}
        onEdit={(draft) => {
          setNotice(null);
          setView({ kind: 'edit', draft });
        }}
      />
    );
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('أوامر الشراء')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{value} أمر',
                  { n: older.rows.length, value: older.hasMore ? '+' : '' },
                  older.rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        {can(access, 'purchases.orders.create') ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setView({ kind: 'edit', draft: null })}
            >
              {tr('أمر جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <select
            className="t-select"
            aria-label={tr('تصفية حسب الحالة')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">{tr('كل الحالات')}</option>
            {Object.entries(ORDER_STATUS).map(([value, s]) => (
              <option key={value} value={value}>
                {tr(s.text)}
              </option>
            ))}
          </select>
        </div>
        <DocSearch search={search} />
        {!older.rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد أوامر شراء')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('المورد')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('التسليم المتوقع')}</th>
                  <th className="n">{tr('الإجمالي')}</th>
                  <th>{tr('الحالة')}</th>
                  <th>{tr('الاستلام')}</th>
                  <th>{tr('الفوترة', undefined, 'orders')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => {
                  const live = r.status === 'confirmed' || r.status === 'closed';
                  return (
                    <tr key={r.id}>
                      <td>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          aria-label={tr('عرض أمر {number}', {
                            number:
                              r.number ??
                              tr('مسودة {supplierName}', { supplierName: r.supplierName }),
                          })}
                          onClick={() => {
                            setNotice(null);
                            setView({ kind: 'show', id: r.id });
                          }}
                        >
                          <span className="t-num">{r.number ?? tr('مسودة')}</span>
                        </button>
                      </td>
                      <td>{r.supplierName}</td>
                      <td className="t-num">{formatDate(r.date)}</td>
                      <td className="t-num">{r.expectedDate ? formatDate(r.expectedDate) : ''}</td>
                      <td className="n t-num">{money(r.total, currency)}</td>
                      <td>
                        <StatusBadge status={r.status} of={ORDER_STATUS} />
                      </td>
                      <td>
                        {live && r.received ? <StatusBadge status={r.received} of={PART} /> : null}
                      </td>
                      <td>{live ? <StatusBadge status={r.billed} of={PART} /> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
    </>
  );
}

type Action = 'confirm' | 'cancel' | 'close';

const ASK: Record<Action, { title: string; confirm: string; text: string }> = {
  confirm: {
    title: 'تأكيد أمر الشراء',
    confirm: 'تأكيد الأمر الآن',
    text: 'بعد التأكيد لا يمكن تعديل الأمر، ويصبح جاهزًا للاستلام. لا يتأثر المخزون أو الحسابات.',
  },
  cancel: {
    title: 'إلغاء أمر الشراء',
    confirm: 'نعم، ألغِ الأمر',
    text: 'يُلغى الأمر نهائيًا، ولا يمكن الاستلام عليه.',
  },
  close: {
    title: 'إقفال أمر الشراء',
    confirm: 'نعم، أقفل الأمر',
    text: 'لن يُستلم الباقي من هذا الأمر. ما استُلم بالفعل يمكن فوترته بعد الإقفال.',
  },
};

function OrderView({
  id,
  notice,
  setNotice,
  onBack,
  onEdit,
}: {
  id: string;
  notice: string | null;
  setNotice: (n: string | null) => void;
  onBack: () => void;
  onEdit: (draft: Order) => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const doc = useLoad(() => api<Order>(`/v1/purchases/orders/${id}`), id);
  const seesReceipts = can(access, 'purchases.receipts.view');
  const seesInvoices = can(access, 'purchases.invoices.view');
  const related = useLoad(async () => {
    const [receipts, invoices] = await Promise.all([
      seesReceipts ? api<ReceiptRow[]>(`/v1/purchases/receipts?orderId=${id}&limit=200`) : [],
      seesInvoices ? api<InvoiceRow[]>(`/v1/purchases/invoices?orderId=${id}&limit=200`) : [],
    ]);
    return { receipts, invoices };
  }, id);
  const [asking, setAsking] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = doc.data;
  const goods = d?.lines.filter((l) => l.isStocked) ?? [];
  const toReceive = goods.some((l) => compare(l.qty, l.receivedQty) > 0);
  const toBill = d?.lines.some(
    (l) => compare(l.isStocked ? l.receivedQty : l.qty, l.billedQty) > 0,
  );
  const untouched = d?.lines.every(
    (l) => compare(l.receivedQty, '0') === 0 && compare(l.billedQty, '0') === 0,
  );
  const confirms = can(access, 'purchases.orders.confirm');
  const live = d?.status === 'confirmed' || d?.status === 'closed';

  async function run(action: Action) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ status?: string; number?: string }>(
        `/v1/purchases/orders/${id}/${action}`,
        { method: 'POST' },
      );
      setNotice(
        action === 'cancel'
          ? tr('أُلغي الأمر.')
          : action === 'close'
            ? tr('أُقفل الأمر.')
            : r.status === 'confirmed'
              ? tr('تأكد الأمر برقم {number}.', { number: r.number ?? '' })
              : tr('أُرسل الأمر للموافقة. يتأكد بعد اعتماده.'),
      );
      doc.reload();
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
    setAsking(null);
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{d?.number ? tr('أمر شراء {number}', { number: d.number }) : tr('أمر شراء')}</h1>
          <p className="t-muted">
            {d
              ? `${d.supplierName} · ${formatDate(d.date)}${
                  d.expectedDate
                    ? tr(' · التسليم المتوقع {date}', { date: formatDate(d.expectedDate) })
                    : ''
                }`
              : ' '}
          </p>
        </div>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-ghost" onClick={onBack}>
            {tr('رجوع')}
          </button>
          {d ? (
            <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
              {tr('طباعة', undefined, 'action')}
            </button>
          ) : null}
          {d ? <StatusBadge status={d.status} of={ORDER_STATUS} /> : null}
          {confirms && untouched && (d?.status === 'draft' || d?.status === 'confirmed') ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('cancel')}
            >
              {tr('إلغاء الأمر')}
            </button>
          ) : null}
          {confirms && d?.status === 'confirmed' && !untouched && toReceive ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setAsking('close')}
            >
              {tr('إقفال الأمر')}
            </button>
          ) : null}
          {d?.status === 'draft' && can(access, 'purchases.orders.create') ? (
            <button type="button" className="t-btn t-btn-secondary" onClick={() => onEdit(d)}>
              {tr('تعديل')}
            </button>
          ) : null}
          {d?.status === 'draft' && confirms ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setAsking('confirm')}
            >
              {tr('تأكيد الأمر')}
            </button>
          ) : null}
          {live && toBill && can(access, 'purchases.invoices.create') ? (
            <Link className="t-btn t-btn-secondary" href={`/purchases/invoices?order=${id}`}>
              {tr('إنشاء فاتورة')}
            </Link>
          ) : null}
          {d?.status === 'confirmed' && toReceive && can(access, 'purchases.receipts.create') ? (
            <Link className="t-btn t-btn-primary" href={`/purchases/receipts?order=${id}`}>
              {tr('استلام بضاعة')}
            </Link>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      <ProjectLink project={d?.project} />
      {!d ? (
        <Pending error={doc.error} retry={doc.reload} />
      ) : (
        <section className="t-panel">
          {d.memo ? <div className="t-panel-h">{d.memo}</div> : null}
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{tr('الصنف')}</th>
                  <th className="n">{tr('المطلوب')}</th>
                  <th className="n">{tr('المستلم')}</th>
                  <th className="n">{tr('المتبقي')}</th>
                  <th className="n">{tr('المفوتر')}</th>
                  <th className="n">{tr('سعر الوحدة')}</th>
                  <th className="n">{tr('الصافي')}</th>
                  <th className="n">{tr('الضريبة')}</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="t-num">{l.lineNo}</td>
                    <td>
                      {l.sku} {l.itemName}
                      {l.description ? <span className="t-sub">{l.description}</span> : null}
                      {l.isStocked ? null : (
                        <span className="t-sub">{tr('خدمة، بدون استلام')}</span>
                      )}
                    </td>
                    <td className="n t-num">
                      <PackQty qty={l.qty} pack={l.pack} baseUnit={l.baseUnit} />
                    </td>
                    <td className="n t-num">{l.isStocked ? l.receivedQty : ''}</td>
                    <td className="n t-num">{l.isStocked ? sub(l.qty, l.receivedQty) : ''}</td>
                    <td className="n t-num">{l.billedQty}</td>
                    <td className="n t-num">{l.pack?.unitPrice ?? l.unitPrice}</td>
                    <td className="n t-num">{money(l.net, currency)}</td>
                    <td className="n t-num">{money(l.tax, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="t-panel-f">
            <span>
              {tr('الصافي')} <span className="t-num">{money(d.netTotal, currency)}</span>{' '}
              {tr('· الضريبة')} <span className="t-num">{money(d.taxTotal, currency)}</span>{' '}
              {tr('· الإجمالي')} <b className="t-num">{money(d.total, currency)}</b>
            </span>
          </div>
        </section>
      )}
      {related.error ? <Alert tone="bad" title={related.error} /> : null}
      {related.data && related.data.receipts.length + related.data.invoices.length > 0 ? (
        <section className="t-panel">
          <div className="t-panel-h">{tr('المستندات المرتبطة')}</div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('المستند')}</th>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {related.data.receipts.map((r) => (
                  <tr key={r.id}>
                    <td>{tr('سند استلام')}</td>
                    <td>
                      <Link className="t-num" href={`/purchases/receipts?id=${r.id}`}>
                        {r.number ?? tr('مسودة')}
                      </Link>
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>
                      <StatusBadge status={r.status} of={RECEIPT_STATUS} />
                    </td>
                  </tr>
                ))}
                {related.data.invoices.map((r) => (
                  <tr key={r.id}>
                    <td>{tr('فاتورة شراء')}</td>
                    <td>
                      <Link className="t-num" href={`/purchases/invoices?id=${r.id}`}>
                        {r.number ?? tr('مسودة {supplierRef}', { supplierRef: r.supplierRef })}
                      </Link>
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>
                      <StatusBadge status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {d ? (
        <PurchasePaper
          title="أمر شراء" // i18n-ignore
          number={d.number}
          warning={live ? null : d.status === 'cancelled' ? 'أمر ملغي' : 'أمر غير معتمد'} // i18n-ignore
          supplier={d.supplierName}
          dates={[
            ['التاريخ', d.date], // i18n-ignore
            ['التسليم المتوقع', d.expectedDate], // i18n-ignore
          ]}
          lines={d.lines.map((l) => ({
            ...l,
            name: l.description ?? `${l.sku} ${l.itemName}`,
          }))}
          totals={d}
          notes={[d.memo]}
        />
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={tr(ASK[asking].title)}
          confirm={tr(ASK[asking].confirm)}
          danger={asking === 'cancel'}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void run(asking)}
        >
          {tr(ASK[asking].text)}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

export default function PurchaseOrdersPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Orders />
    </Suspense>
  );
}
