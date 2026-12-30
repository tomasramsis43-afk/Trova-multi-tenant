'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CustomerPick } from '../../../../components/fleet/customer-pick';
import { FLEET, type Contract, type Options } from '../../../../components/fleet/data';
import { isMoney, useSave } from '../../../../components/fleet/dialogs';
import { latin } from '../../../../components/inventory/common';
import {
  DialogButtons,
  grid,
  money,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { CUSTOMERS, type Customer } from '../../../../components/sales/data';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { FLEET_ERRORS } from '../../../../lib/messages/fleet';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

type Open = { kind: 'new' } | { kind: 'edit' | 'bill'; contract: Contract };

export default function ContractsPage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'fleet.trips.manage');
  const bill = writable && can(access, 'fleet.invoice');
  const [open, setOpen] = useState<Open | null>(null);
  const data = useLoad(
    async () => {
      const [contracts, options, customers] = await Promise.all([
        api<Contract[]>(`${FLEET}/contracts`),
        api<Options>(`${FLEET}/options`),
        can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([] as Customer[]),
      ]);
      return { contracts, options, customers };
    },
    '',
    FLEET_ERRORS,
  );
  const done = () => {
    setOpen(null);
    data.reload();
  };
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { contracts, options, customers } = data.data;
  return (
    <>
      <div className="t-ph">
        <h1>{tr('عقود النقل الشهرية')}</h1>
        <div className="t-row t-push">
          <Link href="/fleet" className="t-btn t-btn-ghost">
            {tr('الرحلات')}
          </Link>
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setOpen({ kind: 'new' })}
            >
              {tr('عقد جديد')}
            </button>
          ) : null}
        </div>
      </div>
      {contracts.length === 0 ? (
        <Empty title={tr('لا توجد عقود نقل بعد')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('العقد')}</th>
                <th>{tr('العميل')}</th>
                <th>{tr('المدة')}</th>
                <th>{tr('القيمة الشهرية')}</th>
                <th>{tr('الفواتير')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {contracts.map((c) => (
                <tr key={c.id}>
                  <td data-label={tr('العقد')} className="c-title">
                    {c.description}
                    <div className="t-muted">
                      {c.number} · {tr('رحلات')}: {c.trips}
                    </div>
                  </td>
                  <td data-label={tr('العميل')}>{c.customer}</td>
                  <td data-label={tr('المدة')}>
                    {formatDate(c.startDate)}
                    {c.endDate ? ` ← ${formatDate(c.endDate)}` : ''}
                  </td>
                  <td data-label={tr('القيمة الشهرية')}>
                    {money(c.monthlyPrice, options.currency)}
                  </td>
                  <td data-label={tr('الفواتير')}>
                    {c.due.length ? (
                      <span className="t-badge is-warn">
                        {tr('شهور لم تُفوتر: {n}', { n: c.due.length })}
                      </span>
                    ) : null}
                    {c.billed.map((b) => (
                      <div key={b.month}>
                        <Link href={`/sales/invoices/${b.invoiceId}`}>{b.month}</Link>
                      </div>
                    ))}
                  </td>
                  <td className="c-wide">
                    <span className="t-row">
                      {bill && c.due.length ? (
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          onClick={() => setOpen({ kind: 'bill', contract: c })}
                        >
                          {tr('إصدار فاتورة شهر')}
                        </button>
                      ) : null}
                      {manage ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setOpen({ kind: 'edit', contract: c })}
                        >
                          {tr('تعديل')}
                        </button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open?.kind === 'new' ? (
        <ContractDialog
          options={options}
          customers={customers}
          onClose={() => setOpen(null)}
          onSaved={done}
        />
      ) : null}
      {open?.kind === 'edit' ? (
        <ContractDialog
          contract={open.contract}
          options={options}
          customers={customers}
          onClose={() => setOpen(null)}
          onSaved={done}
        />
      ) : null}
      {open?.kind === 'bill' ? (
        <BillDialog contract={open.contract} onClose={() => setOpen(null)} onSaved={done} />
      ) : null}
    </>
  );
}

function ContractDialog({
  contract,
  options,
  customers,
  onClose,
  onSaved,
}: {
  contract?: Contract;
  options: Options;
  customers: Customer[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [branchId, setBranch] = useState(options.branches[0]?.id ?? '');
  const [customerId, setCustomer] = useState('');
  const [description, setDescription] = useState(contract?.description ?? '');
  const [price, setPrice] = useState(contract?.monthlyPrice ?? '');
  const [taxCodeId, setTax] = useState(
    contract?.taxCodeId ??
      options.saleTaxId ??
      (options.taxCodes.find((t) => Number(t.rate) > 0) ?? options.taxCodes[0])?.id ??
      '',
  );
  const [startDate, setStart] = useState(today());
  const [endDate, setEnd] = useState(contract?.endDate ?? '');
  const { busy, error, save } = useSave(onSaved);
  const value = latin(price);
  const valid =
    description.trim() && isMoney(value) && Number(value) > 0 && (contract || customerId);
  const shared = { description: description.trim(), monthlyPrice: value, endDate: endDate || null };
  return (
    <Dialog
      title={contract ? tr('تعديل العقد') : tr('عقد جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              contract
                ? api(`${FLEET}/contracts/${contract.id}`, {
                    method: 'PATCH',
                    body: { ...shared, taxCodeId },
                  })
                : api(`${FLEET}/contracts`, {
                    method: 'POST',
                    body: { ...shared, branchId, customerId, taxCodeId, startDate },
                  }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {contract ? (
        <p>
          {tr('العميل')}: {contract.customer}
        </p>
      ) : (
        <CustomerPick customers={customers} value={customerId} onChange={setCustomer} />
      )}
      <Field
        label={tr('وصف الخدمة')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div style={grid}>
        {!contract && options.branches.length > 1 ? (
          <SelectField
            label={tr('الفرع')}
            value={branchId}
            onChange={(e) => setBranch(e.target.value)}
          >
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Field
          label={tr('القيمة الشهرية قبل الضريبة')}
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
        <SelectField
          label={tr('الضريبة')}
          value={taxCodeId}
          onChange={(e) => setTax(e.target.value)}
        >
          {options.taxCodes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.nameAr}
            </option>
          ))}
        </SelectField>
        {contract ? null : (
          <Field
            label={tr('تاريخ البداية')}
            type="date"
            value={startDate}
            onChange={(e) => setStart(e.target.value)}
          />
        )}
        <Field
          label={tr('تاريخ النهاية (اختياري)')}
          type="date"
          value={endDate}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      {contract ? <p className="t-muted">{tr('السعر الجديد للشهور التي لم تُفوتر.')}</p> : null}
    </Dialog>
  );
}

function BillDialog({
  contract,
  onClose,
  onSaved,
}: {
  contract: Contract;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [month, setMonth] = useState(contract.due[0]!);
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('فاتورة شهر للعقد {number}', { number: contract.number })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('إصدار الفاتورة')}
          disabled={busy}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/contracts/${contract.id}/invoice`, { method: 'POST', body: { month } }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField label={tr('الشهر')} value={month} onChange={(e) => setMonth(e.target.value)}>
        {contract.due.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </SelectField>
      <p className="t-muted">
        {tr('الفاتورة بالقيمة الشهرية كاملة، ولا تُحسب نسبة على جزء من الشهر.')}
      </p>
    </Dialog>
  );
}
