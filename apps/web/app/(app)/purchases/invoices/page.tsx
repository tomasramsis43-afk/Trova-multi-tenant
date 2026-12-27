'use client';

import { Attachments } from '../../../../components/attachments/attachments';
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
import { can, canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { PurchasePaper } from '../../../../components/purchases/paper';
import { tr } from '../../../../lib/i18n';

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
    if (params.get('new') === '1' && can(access, 'purchases.invoices.create')) {
      return { kind: 'edit', draft: null };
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
    setNotice(tr('حُفظت المسودة. رحّلها لإثباتها في الحسابات.'));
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
          <h1>{tr('فواتير الشراء')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{value} فاتورة',
                  { n: older.rows.length, value: older.hasMore ? '+' : '' },
                  older.rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        <div className="t-row t-push">
          {canCompany(access, 'purchases.settings.manage') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setSettings(true)}
            >
              {tr('إعدادات المشتريات')}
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
              {tr('فاتورة جديدة')}
            </button>
          ) : null}
        </div>
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label={tr('الحالة')}>
            {[['', tr('الكل')], ...Object.entries(DOC_STATUS).map(([k, v]) => [k, tr(v.text)])].map(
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
              aria-label={tr('تصفية حسب المورد')}
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">{tr('كل الموردين')}</option>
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
          <Empty title={tr('لا توجد فواتير شراء')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('فاتورة المورد')}</th>
                  <th>{tr('المورد')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('الاستحقاق')}</th>
                  <th className="n">{tr('الإجمالي')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('الرقم')}>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('عرض فاتورة {supplierRef}', { supplierRef: r.supplierRef })}
                        onClick={() => {
                          setNotice(null);
                          setView({ kind: 'show', id: r.id });
                        }}
                      >
                        <span className="t-num">{r.number ?? tr('مسودة')}</span>
                      </button>
                    </td>
                    <td data-label={tr('فاتورة المورد')}>{r.supplierRef}</td>
                    <td data-label={tr('المورد')} className="c-wide c-title">
                      {names.get(r.supplierId) ?? ''}
                    </td>
                    <td data-label={tr('التاريخ')} className="t-num">
                      {formatDate(r.date)}
                    </td>
                    <td data-label={tr('الاستحقاق')} className="t-num">
                      {formatDate(r.dueDate)}
                    </td>
                    <td data-label={tr('الإجمالي')} className="n t-num">
                      {money(r.total, currency)}
                      {r.currency ? (
                        <span className="t-sub">
                          {money(r.fxTotal!, r.currency)} {r.currency}
                        </span>
                      ) : null}
                    </td>
                    <td data-label={tr('الحالة')}>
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
            setNotice(tr('حُفظت إعدادات المشتريات.'));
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
        <Empty title={tr('لا يوجد ما يُفوتر في هذا الأمر. استلم البضاعة أولًا.')} icon="info" />
        <button type="button" className="t-btn t-btn-secondary" onClick={onCancel}>
          {tr('رجوع')}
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
      title={tr('إعدادات المشتريات')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !value} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!loaded.data ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <SelectField
          label={tr('حساب مصروف المشتريات')}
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
  // «ادفع» only while something is still owed: paying a settled invoice would be an advance.
  const unpaidSupplier =
    doc.data?.status === 'posted' && can(access, 'purchases.payments.create')
      ? doc.data.supplierId
      : null;
  const owed = useLoad(
    () =>
      unpaidSupplier
        ? api<{ id: string }[]>(
            `/v1/purchases/payments/open-invoices?supplierId=${unpaidSupplier}`,
          ).catch(() => [] as { id: string }[])
        : Promise.resolve([] as { id: string }[]),
    `${unpaidSupplier}`,
  );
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
  const rateNote = fx
    ? tr('سعر الصرف: 1 {fx} = {fxRate} {currency}', { fx, fxRate: d!.fxRate ?? '', currency })
    : null;
  const baseNote = fx
    ? tr('بعملة الشركة ({currency}): الصافي {amount} · الضريبة {amount2} · الإجمالي {amount3}', {
        currency,
        amount: money(d!.netTotal, currency),
        amount2: money(d!.taxTotal, currency),
        amount3: money(d!.total, currency),
      })
    : null;
  // The paper stays Arabic.
  const paperRateNote = fx ? `سعر الصرف: 1 ${fx} = ${d!.fxRate} ${currency}` : null; // i18n-ignore
  const paperBaseNote = fx
    ? `بعملة الشركة (${currency}): الصافي ${money(d!.netTotal, currency)} · الضريبة ${money(d!.taxTotal, currency)} · الإجمالي ${money(d!.total, currency)}` // i18n-ignore
    : null;
  const itemName = new Map(items.data?.map((i) => [i.id, `${i.sku} ${i.nameAr}`]));
  const baseUnit = new Map(items.data?.map((i) => [i.id, i.baseUnit]));

  async function run(action: 'post' | 'delete') {
    setBusy(true);
    setError(null);
    try {
      if (action === 'delete') {
        await api(`/v1/purchases/invoices/${id}`, { method: 'DELETE' });
        setNotice(tr('حُذفت المسودة.'));
        onBack();
        return;
      }
      const r = await api<PostResult>(`/v1/purchases/invoices/${id}/post`, { method: 'POST' });
      setNotice(
        r.status === 'posted'
          ? tr('رُحّلت الفاتورة برقم {number}.', { number: r.number })
          : tr('أُرسلت الفاتورة للموافقة. تُرحَّل بعد اعتمادها.'),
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
          <h1>{d?.number ? tr('فاتورة {number}', { number: d.number }) : tr('فاتورة شراء')}</h1>
          <p className="t-muted">
            {d
              ? `${names.get(d.supplierId) ?? ''} · ${d.supplierRef} · ${formatDate(d.date)}`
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
          {d ? <StatusBadge status={d.status} /> : null}
          {d?.status === 'draft' && can(access, 'purchases.invoices.create') ? (
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={() => onEdit(d)}>
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={() => setAsking('delete')}
              >
                {tr('حذف')}
              </button>
            </>
          ) : null}
          {d?.status === 'draft' && can(access, 'purchases.invoices.post') ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAsking('post')}>
              {tr('ترحيل', undefined, 'post')}
            </button>
          ) : null}
          {d && owed.data?.some((i) => i.id === d.id) ? (
            <Link
              className="t-btn t-btn-primary"
              href={`/purchases/payments?new=1&invoice=${d.id}`}
            >
              {tr('ادفع')}
            </Link>
          ) : null}
          {d?.status === 'posted' && can(access, 'purchases.invoices.create') ? (
            <Link className="t-btn t-btn-secondary" href={`/purchases/returns?invoice=${d.id}`}>
              {tr('إرجاع أصناف')}
            </Link>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {fx ? (
        <Alert
          tone="info"
          title={tr('فاتورة بعملة {fx}. {rateNote}', { fx, rateNote: rateNote ?? '' })}
        />
      ) : null}
      <ProjectLink project={d?.project} />
      {!d ? (
        <Pending error={doc.error} retry={doc.reload} />
      ) : (
        <section className="t-panel">
          <div className="t-panel-h">
            {tr('الاستحقاق')} {formatDate(d.dueDate)}
            {d.memo ? ` · ${d.memo}` : ''}
            {d.orderId && can(access, 'purchases.orders.view') ? (
              <Link
                className="t-btn t-btn-ghost t-btn-sm t-push"
                href={`/purchases/orders?id=${d.orderId}`}
              >
                {tr('أمر الشراء')}
              </Link>
            ) : null}
          </div>
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{tr('الصنف')}</th>
                  <th className="n">{tr('الكمية')}</th>
                  <th className="n">{tr('سعر الوحدة')}</th>
                  <th className="n">{tr('الخصم')}</th>
                  <th className="n">{tr('الصافي')}</th>
                  <th className="n">{tr('الضريبة')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.lineNo}>
                    <td className="c-no t-num">{l.lineNo}</td>
                    <td className="c-wide">
                      {itemName.get(l.itemId) ?? l.itemId}
                      {l.description ? <span className="t-sub">{l.description}</span> : null}
                      {l.lotCode ? <span className="t-sub t-num">{l.lotCode}</span> : null}
                    </td>
                    <td data-label={tr('الكمية')} className="n t-num">
                      <PackQty qty={l.qty} pack={l.pack} baseUnit={baseUnit.get(l.itemId)} />
                    </td>
                    <td data-label={tr('سعر الوحدة')} className="n t-num">
                      {l.pack?.unitPrice ?? l.unitPrice}
                    </td>
                    <td data-label={tr('الخصم')} className="n t-num">
                      {money(l.discount, written)}
                    </td>
                    <td data-label={tr('الصافي')} className="n t-num">
                      {money(l.net, written)}
                    </td>
                    <td data-label={tr('الضريبة')} className="n t-num">
                      {money(l.tax, written)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="t-panel-f">
            <span>
              {tr('الصافي')} <span className="t-num">{money(totals!.netTotal, written)}</span>{' '}
              {tr('· الضريبة')} <span className="t-num">{money(totals!.taxTotal, written)}</span>{' '}
              {tr('· الإجمالي')} <b className="t-num">{money(totals!.total, written)}</b>
              {fx ? ` ${fx}` : ''}
              {baseNote ? <span className="t-sub">{baseNote}</span> : null}
            </span>
          </div>
        </section>
      )}
      {d ? (
        <Attachments
          kind="purchase-invoices"
          id={d.id}
          canWrite={can(access, 'purchases.invoices.create')}
        />
      ) : null}
      {d ? (
        <PurchasePaper
          title="فاتورة شراء" // i18n-ignore
          number={d.number}
          warning={d.status === 'posted' ? null : 'فاتورة غير مرحّلة'} // i18n-ignore
          supplier={names.get(d.supplierId) ?? ''}
          dates={[
            ['التاريخ', d.date], // i18n-ignore
            ['الاستحقاق', d.dueDate], // i18n-ignore
          ]}
          currency={fx ?? undefined}
          lines={shown.map((l) => ({
            ...l,
            name: l.description ?? itemName.get(l.itemId) ?? l.itemId,
            baseUnit: baseUnit.get(l.itemId),
          }))}
          totals={totals!}
          notes={[`رقم فاتورة المورد: ${d.supplierRef}`, paperRateNote, paperBaseNote, d.memo]} // i18n-ignore
        />
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={asking === 'post' ? tr('ترحيل الفاتورة') : tr('حذف المسودة')}
          confirm={asking === 'post' ? tr('تأكيد الترحيل') : tr('تأكيد الحذف')}
          danger={asking === 'delete'}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void run(asking)}
        >
          {asking === 'post'
            ? d?.orderId
              ? tr(
                  'الترحيل يثبت المستحق للمورد ويقفل البضاعة المستلمة غير المفوترة، ولا يمكن تعديل الفاتورة بعده.',
                )
              : tr('الترحيل يستلم المخزون ويثبت القيد، ولا يمكن تعديل الفاتورة بعده.')
            : tr('تُحذف المسودة نهائيًا.')}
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
