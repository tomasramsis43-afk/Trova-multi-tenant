'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { BILL_KINDS, RE, type Options, type Property } from './data';
import { money, useSave } from './dialogs';

interface Share {
  unit: string;
  tenant: string | null;
  amount: string;
}

export function BillDialog({
  properties,
  options,
  expenseAccounts,
  onClose,
  onSaved,
}: {
  properties: Property[];
  options: Options;
  expenseAccounts: { id: string; code: string; nameAr: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const [requestId] = useState(() => crypto.randomUUID());
  const [propertyId, setProperty] = useState('');
  const [unitId, setUnit] = useState('');
  const [kind, setKind] = useState<keyof typeof BILL_KINDS>('electricity');
  const [method, setMethod] = useState<'equal' | 'area'>('equal');
  const [occupiedOnly, setOccupied] = useState(false);
  const [total, setTotal] = useState('');
  const [date, setDate] = useState(today());
  const [dueDate, setDue] = useState(today());
  const [note, setNote] = useState('');
  const [accountId, setAccount] = useState('');
  const [expenseId, setExpense] = useState('');
  const [taxId, setTax] = useState('');
  const [shares, setShares] = useState<Share[] | null>(null);
  const { busy, error, save } = useSave(onSaved);
  const look = useSave(() => undefined);

  const property = properties.find((p) => p.id === propertyId);
  const managed = !!property?.ownerId;
  // The server checks again: these only hide what would be refused.
  const mayPay = managed
    ? can(access, 'realestate.payouts')
    : canCompany(access, 'accounting.journal.post') &&
      canCompany(access, 'accounting.journal.create');
  const accounts = options.branches.find((b) => b.id === property?.branchId)?.accounts ?? [];
  const amount = latin(total);
  const split = {
    propertyId,
    date,
    total: amount,
    ...(unitId ? { unitId } : { method, occupiedOnly }),
  };
  const ready = !!propertyId && !!date && money(amount) && Number(amount) > 0;
  const valid = ready && !!dueDate && dueDate >= date && (!accountId || managed || !!expenseId);

  // What was shown no longer holds once a field changes.
  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setShares(null);
    };

  return (
    <Dialog
      title={tr('فاتورة مرافق جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${RE}/bills`, {
                method: 'POST',
                body: {
                  ...split,
                  requestId,
                  kind,
                  dueDate,
                  note: note.trim() || null,
                  ...(accountId
                    ? {
                        accountId,
                        ...(managed
                          ? {}
                          : {
                              expenseAccountId: expenseId,
                              ...(taxId ? { taxCodeId: taxId } : {}),
                            }),
                      }
                    : {}),
                },
              }),
            )
          }
        />
      }
    >
      {(error ?? look.error) ? <Alert tone="bad" title={(error ?? look.error)!} /> : null}
      <SelectField
        label={tr('العقار')}
        value={propertyId}
        onChange={(e) => {
          change(setProperty)(e.target.value);
          setUnit('');
          setAccount('');
        }}
      >
        <option value="">{tr('اختر')}</option>
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={tr('نوع الفاتورة')}
        value={kind}
        onChange={(e) => setKind(e.target.value as keyof typeof BILL_KINDS)}
      >
        {(Object.keys(BILL_KINDS) as (keyof typeof BILL_KINDS)[]).map((k) => (
          <option key={k} value={k}>
            {tr(BILL_KINDS[k])}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('المبلغ شامل الضريبة')}
        inputMode="decimal"
        value={total}
        onChange={(e) => change(setTotal)(e.target.value)}
      />
      <SelectField
        label={tr('تخص')}
        value={unitId}
        onChange={(e) => change(setUnit)(e.target.value)}
      >
        <option value="">{tr('كل وحدات العقار')}</option>
        {property?.units
          .filter((u) => u.status !== 'sold')
          .map((u) => (
            <option key={u.id} value={u.id}>
              {u.code}
            </option>
          ))}
      </SelectField>
      {unitId ? null : (
        <>
          <SelectField
            label={tr('طريقة التوزيع')}
            value={method}
            onChange={(e) => change(setMethod)(e.target.value as 'equal' | 'area')}
          >
            <option value="equal">{tr('بالتساوي')}</option>
            <option value="area">{tr('حسب مساحة الوحدة')}</option>
          </SelectField>
          <label className="t-row">
            <input
              type="checkbox"
              checked={occupiedOnly}
              onChange={(e) => change(setOccupied)(e.target.checked)}
            />
            {tr('وزّعها على الوحدات المؤجرة فقط')}
          </label>
        </>
      )}
      <Field
        label={tr('تاريخ الفاتورة')}
        type="date"
        value={date}
        onChange={(e) => change(setDate)(e.target.value)}
      />
      <Field
        label={tr('تاريخ الاستحقاق')}
        type="date"
        value={dueDate}
        onChange={(e) => setDue(e.target.value)}
      />
      <Field
        label={tr('ملاحظة (اختياري)')}
        value={note}
        maxLength={100}
        onChange={(e) => setNote(e.target.value)}
      />
      {mayPay && property ? (
        <>
          <SelectField
            label={tr('دُفعت الآن من (اختياري)')}
            value={accountId}
            onChange={(e) => setAccount(e.target.value)}
          >
            <option value="">{tr('لم تُدفع بعد')}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.nameAr}
              </option>
            ))}
          </SelectField>
          {accountId ? (
            <p>{managed ? tr('تُخصم من رصيد مالك العقار.') : tr('تُسجل مصروفًا على الشركة.')}</p>
          ) : null}
          {accountId && !managed ? (
            <>
              <SelectField
                label={tr('حساب المصروف')}
                value={expenseId}
                onChange={(e) => setExpense(e.target.value)}
              >
                <option value="">{tr('اختر')}</option>
                {expenseAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.nameAr}
                  </option>
                ))}
              </SelectField>
              <SelectField
                label={tr('الضريبة')}
                value={taxId}
                onChange={(e) => setTax(e.target.value)}
              >
                <option value="">{tr('بدون ضريبة')}</option>
                {options.taxCodes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nameAr}
                  </option>
                ))}
              </SelectField>
            </>
          ) : null}
        </>
      ) : null}
      <div>
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          disabled={!ready || look.busy}
          onClick={() =>
            void look.save(async () => {
              setShares(await api<Share[]>(`${RE}/bills/preview`, { method: 'POST', body: split }));
            })
          }
        >
          {tr('عرض التوزيع')}
        </button>
      </div>
      {shares ? (
        <ul>
          {shares.map((s) => (
            <li key={s.unit}>
              {s.unit} — {s.tenant ?? tr('لا تُحمَّل على أحد')}:{' '}
              <span className="t-num">{formatAmount(s.amount)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  );
}
