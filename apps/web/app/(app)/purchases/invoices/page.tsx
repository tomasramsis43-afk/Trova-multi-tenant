'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  AccountOptions,
  ConfirmDialog,
  DOC_STATUS,
  DialogButtons,
  Pending,
  StatusBadge,
  errorText,
  loadAccounts,
  money,
  PackQty,
  useLoad,
} from '../../../../components/purchases/common';
import { ProjectLink } from '../../../../components/projects/project-select';
import { InvoiceEditor } from '../../../../components/purchases/invoice-editor';
import type {
  Billable,
  Invoice,
  InvoiceRow,
  Item,
  PostResult,
  Supplier,
} from '../../../../components/purchases/types';
import { Alert, Dialog, Empty, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { PurchasePaper } from '../../../../components/purchases/paper';

type View =
  | { kind: 'list' }
  | { kind: 'bill'; orderId: string }
  | { kind: 'edit'; draft: Invoice | null; project?: string }
  | { kind: 'show'; id: string };

function Invoices() {
  const { access } = useSession();
  const params = useSearchParams();
  const [view, setView] = useState<View>(() => {
    const id = params.get('id');
    const orderId = params.get('order');
    if (id) return { kind: 'show', id };
    if (orderId && can(access, 'purchases.invoices.create')) return { kind: 'bill', orderId };
    const project = params.get('project');
    if (project && can(access, 'purchases.invoices.create')) {
      return { kind: 'edit', draft: null, project };
    }
    return { kind: 'list' };
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [settings, setSettings] = useState(false);
  const currency = access.company.baseCurrency;
  const suppliers = useLoad(() => api<Supplier[]>('/v1/purchases/suppliers?limit=200'));
  const search = useDocSearch();
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (status) p.set('status', status);
    if (supplierId) p.set('supplierId', supplierId);
    if (offset) p.set('offset', String(offset));
    return api<InvoiceRow[]>(search.url(`/v1/purchases/invoices?${p}`));
  };
  const list = useLoad(() => fetchRows(), `${status}|${supplierId}|${search.key}`);
  const older = useMore(list.data, fetchRows);
  const names = new Map(suppliers.data?.map((s) => [s.id, s.nameAr]));
  const back = () => {
    setView({ kind: 'list' });
    list.reload();
  };

  const saved = (id: string) => {
    setNotice('حُفظت المسودة. رحّلها لإثباتها في الحسابات.');
    setView({ kind: 'show', id });
    list.reload();
  };

  if (view.kind === 'bill') {
    return <BillOrder orderId={view.orderId} onCancel={back} onDone={saved} />;
  }
  if (view.kind === 'edit') {
    return (
      <InvoiceEditor
        draft={view.draft}
        newProjectId={view.project}
        onCancel={back}
        onDone={saved}
      />
    );
  }
  if (view.kind === 'show') {
    return (
      <InvoiceView
        id={view.id}
        names={names}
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
          <h1>فواتير الشراء</h1>
          <p className="t-muted">
            {older.rows ? `${older.rows.length}${older.hasMore ? '+' : ''} فاتورة` : ' '}
          </p>
        </div>
        <div className="t-row t-push">
          {can(access, 'purchases.settings.manage') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setSettings(true)}
            >
              إعدادات المشتريات
            </button>
          ) : null}
          {can(access, 'purchases.invoices.create') ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setNotice(null);
                setView({ kind: 'edit', draft: null });
              }}
            >
              فاتورة جديدة
            </button>
          ) : null}
        </div>
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label="الحالة">
            {[['', 'الكل'], ...Object.entries(DOC_STATUS).map(([k, v]) => [k, v.text])].map(
              ([value, text]) => (
                <button
                  key={value || 'all'}
                  type="button"
                  aria-pressed={status === value}
                  onClick={() => setStatus(value!)}
                >
                  {text}
                </button>
              ),
            )}
          </div>
          <div className="t-row t-push">
            <select
              className="t-select"
              aria-label="تصفية حسب المورد"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">كل الموردين</option>
              {suppliers.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nameAr}
                </option>
              ))}
            </select>
          </div>
        </div>
        <DocSearch search={search} />
        {!older.rows ? (
          list.error ? (
            <Pending error={list.error} retry={list.reload} />
          ) : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title="لا توجد فواتير شراء" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>فاتورة المورد</th>
                  <th>المورد</th>
                  <th>التاريخ</th>
                  <th>الاستحقاق</th>
                  <th className="n">الإجمالي</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={`عرض فاتورة ${r.supplierRef}`}
                        onClick={() => {
                          setNotice(null);
                          setView({ kind: 'show', id: r.id });
                        }}
                      >
                        <span className="t-num">{r.number ?? 'مسودة'}</span>
                      </button>
                    </td>
                    <td>{r.supplierRef}</td>
                    <td>{names.get(r.supplierId) ?? ''}</td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td className="t-num">{formatDate(r.dueDate)}</td>
                    <td className="n t-num">
                      {money(r.total, currency)}
                      {r.currency ? (
                        <span className="t-sub">
                          {money(r.fxTotal!, r.currency)} {r.currency}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <StatusBadge status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
      {settings ? (
        <SettingsDialog
          onClose={() => setSettings(false)}
          onSaved={() => {
            setSettings(false);
            setNotice('حُفظت إعدادات المشتريات.');
          }}
        />
      ) : null}
    </>
  );
}

/** A new invoice for what an order received and nobody billed yet. */
function BillOrder({
  orderId,
  onCancel,
  onDone,
}: {
  orderId: string;
  onCancel: () => void;
  onDone: (id: string) => void;
}) {
  const billable = useLoad(
    () => api<Billable>(`/v1/purchases/orders/${orderId}/billable`),
    orderId,
  );
  if (!billable.data) return <Pending error={billable.error} retry={billable.reload} />;
  if (billable.data.lines.length === 0) {
    return (
      <>
        <Empty title="لا يوجد ما يُفوتر في هذا الأمر. استلم البضاعة أولًا." icon="info" />
        <button type="button" className="t-btn t-btn-secondary" onClick={onCancel}>
          رجوع
        </button>
      </>
    );
  }
  return <InvoiceEditor draft={null} billing={billable.data} onCancel={onCancel} onDone={onDone} />;
}

function SettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const loaded = useLoad(async () => {
    const [settings, accounts] = await Promise.all([
      api<{ expenseAccountId: string | null }>('/v1/purchases/settings'),
      loadAccounts(),
    ]);
    return { settings, accounts };
  });
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = picked ?? loaded.data?.settings.expenseAccountId ?? '';

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api('/v1/purchases/settings', { method: 'PUT', body: { expenseAccountId: value } });
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="إعدادات المشتريات"
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !value} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!loaded.data ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <SelectField
          label="حساب مصروف المشتريات"
          value={value}
          onChange={(e) => setPicked(e.target.value)}
        >
          <AccountOptions accounts={loaded.data.accounts} types={['expense']} />
        </SelectField>
      )}
    </Dialog>
  );
}

function InvoiceView({
  id,
  names,
  notice,
  setNotice,
  onBack,
  onEdit,
}: {
  id: string;
  names: Map<string, string>;
  notice: string | null;
  setNotice: (n: string | null) => void;
  onBack: () => void;
  onEdit: (draft: Invoice) => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const doc = useLoad(() => api<Invoice>(`/v1/purchases/invoices/${id}`), id);
  const items = useLoad(() =>
    api<Item[]>('/v1/inventory/items?limit=200').catch(() => [] as Item[]),
  );
  const [asking, setAsking] = useState<'post' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = doc.data;
  // The amounts the supplier wrote: the foreign ones on a foreign invoice.
  const fx = d?.currency ?? null;
  const written = fx ?? currency;
  const shown =
    d?.lines.map((l) =>
      fx
        ? { ...l, unitPrice: l.fxUnitPrice!, discount: l.fxDiscount!, net: l.fxNet!, tax: l.fxTax! }
        : l,
    ) ?? [];
  const totals =
    d && fx ? { netTotal: d.fxNetTotal!, taxTotal: d.fxTaxTotal!, total: d.fxTotal! } : d;
  const rateNote = fx ? `سعر الصرف: 1 ${fx} = ${d!.fxRate} ${currency}` : null;
  const baseNote = fx
    ? `بعملة الشركة (${currency}): الصافي ${money(d!.netTotal, currency)} · الضريبة ${money(d!.taxTotal, currency)} · الإجمالي ${money(d!.total, currency)}`
    : null;
  const itemName = new Map(items.data?.map((i) => [i.id, `${i.sku} ${i.nameAr}`]));
  const baseUnit = new Map(items.data?.map((i) => [i.id, i.baseUnit]));

  async function run(action: 'post' | 'delete') {
    setBusy(true);
    setError(null);
    try {
      if (action === 'delete') {
        await api(`/v1/purchases/invoices/${id}`, { method: 'DELETE' });
        setNotice('حُذفت المسودة.');
        onBack();
        return;
      }
      const r = await api<PostResult>(`/v1/purchases/invoices/${id}/post`, { method: 'POST' });
      setNotice(
        r.status === 'posted'
          ? `رُحّلت الفاتورة برقم ${r.number}.`
          : 'أُرسلت الفاتورة للموافقة. تُرحَّل بعد اعتمادها.',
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
          <h1>{d?.number ? `فاتورة ${d.number}` : 'فاتورة شراء'}</h1>
          <p className="t-muted">
            {d
              ? `${names.get(d.supplierId) ?? ''} · ${d.supplierRef} · ${formatDate(d.date)}`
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
          {d ? <StatusBadge status={d.status} /> : null}
          {d?.status === 'draft' && can(access, 'purchases.invoices.create') ? (
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={() => onEdit(d)}>
                تعديل
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={() => setAsking('delete')}
              >
                حذف
              </button>
            </>
          ) : null}
          {d?.status === 'draft' && can(access, 'purchases.invoices.post') ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAsking('post')}>
              ترحيل
            </button>
          ) : null}
          {d?.status === 'posted' && can(access, 'purchases.invoices.create') ? (
            <Link className="t-btn t-btn-secondary" href={`/purchases/returns?invoice=${d.id}`}>
              إرجاع أصناف
            </Link>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {fx ? <Alert tone="info" title={`فاتورة بعملة ${fx}. ${rateNote}`} /> : null}
      <ProjectLink project={d?.project} />
      {!d ? (
        <Pending error={doc.error} retry={doc.reload} />
      ) : (
        <section className="t-panel">
          <div className="t-panel-h">
            الاستحقاق {formatDate(d.dueDate)}
            {d.memo ? ` · ${d.memo}` : ''}
            {d.orderId && can(access, 'purchases.orders.view') ? (
              <Link
                className="t-btn t-btn-ghost t-btn-sm t-push"
                href={`/purchases/orders?id=${d.orderId}`}
              >
                أمر الشراء
              </Link>
            ) : null}
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>الصنف</th>
                  <th className="n">الكمية</th>
                  <th className="n">سعر الوحدة</th>
                  <th className="n">الخصم</th>
                  <th className="n">الصافي</th>
                  <th className="n">الضريبة</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.lineNo}>
                    <td className="t-num">{l.lineNo}</td>
                    <td>
                      {itemName.get(l.itemId) ?? l.itemId}
                      {l.description ? <span className="t-sub">{l.description}</span> : null}
                      {l.lotCode ? <span className="t-sub t-num">{l.lotCode}</span> : null}
                    </td>
                    <td className="n t-num">
                      <PackQty qty={l.qty} pack={l.pack} baseUnit={baseUnit.get(l.itemId)} />
                    </td>
                    <td className="n t-num">{l.pack?.unitPrice ?? l.unitPrice}</td>
                    <td className="n t-num">{money(l.discount, written)}</td>
                    <td className="n t-num">{money(l.net, written)}</td>
                    <td className="n t-num">{money(l.tax, written)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="t-panel-f">
            <span>
              الصافي <span className="t-num">{money(totals!.netTotal, written)}</span> · الضريبة{' '}
              <span className="t-num">{money(totals!.taxTotal, written)}</span> · الإجمالي{' '}
              <b className="t-num">{money(totals!.total, written)}</b>
              {fx ? ` ${fx}` : ''}
              {baseNote ? <span className="t-sub">{baseNote}</span> : null}
            </span>
          </div>
        </section>
      )}
      {d ? (
        <PurchasePaper
          title="فاتورة شراء"
          number={d.number}
          warning={d.status === 'posted' ? null : 'فاتورة غير مرحّلة'}
          supplier={names.get(d.supplierId) ?? ''}
          dates={[
            ['التاريخ', d.date],
            ['الاستحقاق', d.dueDate],
          ]}
          currency={fx ?? undefined}
          lines={shown.map((l) => ({
            ...l,
            name: l.description ?? itemName.get(l.itemId) ?? l.itemId,
            baseUnit: baseUnit.get(l.itemId),
          }))}
          totals={totals!}
          notes={[`رقم فاتورة المورد: ${d.supplierRef}`, rateNote, baseNote, d.memo]}
        />
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={asking === 'post' ? 'ترحيل الفاتورة' : 'حذف المسودة'}
          confirm={asking === 'post' ? 'تأكيد الترحيل' : 'تأكيد الحذف'}
          danger={asking === 'delete'}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void run(asking)}
        >
          {asking === 'post'
            ? d?.orderId
              ? 'الترحيل يثبت المستحق للمورد ويقفل البضاعة المستلمة غير المفوترة، ولا يمكن تعديل الفاتورة بعده.'
              : 'الترحيل يستلم المخزون ويثبت القيد، ولا يمكن تعديل الفاتورة بعده.'
            : 'تُحذف المسودة نهائيًا.'}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

export default function PurchaseInvoicesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Invoices />
    </Suspense>
  );
}
