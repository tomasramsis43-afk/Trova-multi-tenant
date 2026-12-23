'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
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
import { InvoiceEditor } from '../../../../components/purchases/invoice-editor';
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

type View =
  | { kind: 'list' }
  | { kind: 'edit'; draft: Order | null; project?: string }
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
  const back = () => {
    setNotice(null);
    setView({ kind: 'list' });
    list.reload();
  };

  if (view.kind === 'edit') {
    return (
      <InvoiceEditor
        kind="order"
        draft={view.draft}
        newProjectId={view.project}
        onCancel={back}
        onDone={(id) => {
          setNotice('حُفظت المسودة. أكّد الأمر ليصبح جاهزًا للاستلام.');
          setView({ kind: 'show', id });
        }}
      />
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
          <h1>أوامر الشراء</h1>
          <p className="t-muted">
            {older.rows ? `${older.rows.length}${older.hasMore ? '+' : ''} أمر` : ' '}
          </p>
        </div>
        {can(access, 'purchases.orders.create') ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setView({ kind: 'edit', draft: null })}
            >
              أمر جديد
            </button>
          </div>
        ) : null}
      </div>
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <select
            className="t-select"
            aria-label="تصفية حسب الحالة"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">كل الحالات</option>
            {Object.entries(ORDER_STATUS).map(([value, s]) => (
              <option key={value} value={value}>
                {s.text}
              </option>
            ))}
          </select>
        </div>
        <DocSearch search={search} />
        {!older.rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : older.rows.length === 0 ? (
          <Empty title="لا توجد أوامر شراء" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>المورد</th>
                  <th>التاريخ</th>
                  <th>التسليم المتوقع</th>
                  <th className="n">الإجمالي</th>
                  <th>الحالة</th>
                  <th>الاستلام</th>
                  <th>الفوترة</th>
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
                          aria-label={`عرض أمر ${r.number ?? `مسودة ${r.supplierName}`}`}
                          onClick={() => {
                            setNotice(null);
                            setView({ kind: 'show', id: r.id });
                          }}
                        >
                          <span className="t-num">{r.number ?? 'مسودة'}</span>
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
          ? 'أُلغي الأمر.'
          : action === 'close'
            ? 'أُقفل الأمر.'
            : r.status === 'confirmed'
              ? `تأكد الأمر برقم ${r.number}.`
              : 'أُرسل الأمر للموافقة. يتأكد بعد اعتماده.',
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
          <h1>{d?.number ? `أمر شراء ${d.number}` : 'أمر شراء'}</h1>
          <p className="t-muted">
            {d
              ? `${d.supplierName} · ${formatDate(d.date)}${
                  d.expectedDate ? ` · التسليم المتوقع ${formatDate(d.expectedDate)}` : ''
                }`
              : ' '}
          </p>
        </div>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-ghost" onClick={onBack}>
            رجوع
          </button>
          {d ? (
            <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
              طباعة
            </button>
          ) : null}
          {d ? <StatusBadge status={d.status} of={ORDER_STATUS} /> : null}
          {confirms && untouched && (d?.status === 'draft' || d?.status === 'confirmed') ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('cancel')}
            >
              إلغاء الأمر
            </button>
          ) : null}
          {confirms && d?.status === 'confirmed' && !untouched && toReceive ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setAsking('close')}
            >
              إقفال الأمر
            </button>
          ) : null}
          {d?.status === 'draft' && can(access, 'purchases.orders.create') ? (
            <button type="button" className="t-btn t-btn-secondary" onClick={() => onEdit(d)}>
              تعديل
            </button>
          ) : null}
          {d?.status === 'draft' && confirms ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setAsking('confirm')}
            >
              تأكيد الأمر
            </button>
          ) : null}
          {live && toBill && can(access, 'purchases.invoices.create') ? (
            <Link className="t-btn t-btn-secondary" href={`/purchases/invoices?order=${id}`}>
              إنشاء فاتورة
            </Link>
          ) : null}
          {d?.status === 'confirmed' && toReceive && can(access, 'purchases.receipts.create') ? (
            <Link className="t-btn t-btn-primary" href={`/purchases/receipts?order=${id}`}>
              استلام بضاعة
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
                  <th>الصنف</th>
                  <th className="n">المطلوب</th>
                  <th className="n">المستلم</th>
                  <th className="n">المتبقي</th>
                  <th className="n">المفوتر</th>
                  <th className="n">سعر الوحدة</th>
                  <th className="n">الصافي</th>
                  <th className="n">الضريبة</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="t-num">{l.lineNo}</td>
                    <td>
                      {l.sku} {l.itemName}
                      {l.description ? <span className="t-sub">{l.description}</span> : null}
                      {l.isStocked ? null : <span className="t-sub">خدمة، بدون استلام</span>}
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
              الصافي <span className="t-num">{money(d.netTotal, currency)}</span> · الضريبة{' '}
              <span className="t-num">{money(d.taxTotal, currency)}</span> · الإجمالي{' '}
              <b className="t-num">{money(d.total, currency)}</b>
            </span>
          </div>
        </section>
      )}
      {related.error ? <Alert tone="bad" title={related.error} /> : null}
      {related.data && related.data.receipts.length + related.data.invoices.length > 0 ? (
        <section className="t-panel">
          <div className="t-panel-h">المستندات المرتبطة</div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>المستند</th>
                  <th>الرقم</th>
                  <th>التاريخ</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {related.data.receipts.map((r) => (
                  <tr key={r.id}>
                    <td>سند استلام</td>
                    <td>
                      <Link className="t-num" href={`/purchases/receipts?id=${r.id}`}>
                        {r.number ?? 'مسودة'}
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
                    <td>فاتورة شراء</td>
                    <td>
                      <Link className="t-num" href={`/purchases/invoices?id=${r.id}`}>
                        {r.number ?? `مسودة ${r.supplierRef}`}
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
          title="أمر شراء"
          number={d.number}
          warning={live ? null : d.status === 'cancelled' ? 'أمر ملغي' : 'أمر غير معتمد'}
          supplier={d.supplierName}
          dates={[
            ['التاريخ', d.date],
            ['التسليم المتوقع', d.expectedDate],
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
          title={ASK[asking].title}
          confirm={ASK[asking].confirm}
          danger={asking === 'cancel'}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void run(asking)}
        >
          {ASK[asking].text}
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
