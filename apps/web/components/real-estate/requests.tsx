'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { tr } from '../../lib/i18n';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { RE, type Options, type Property, type UnitRequest } from './data';
import { money, useSave } from './dialogs';

export function RequestDialog({
  properties,
  onClose,
  onSaved,
}: {
  properties: Property[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const units = properties.flatMap((p) =>
    p.units.map((u) => ({ id: u.id, label: `${p.name} - ${u.code}` })),
  );
  const [unitId, setUnit] = useState('');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [date, setDate] = useState(today());
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('طلب صيانة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !unitId || !title.trim() || !date}
          onSave={() =>
            void save(() =>
              api(`${RE}/requests`, {
                method: 'POST',
                body: { unitId, title: title.trim(), details: details.trim() || null, date },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField label={tr('الوحدة')} value={unitId} onChange={(e) => setUnit(e.target.value)}>
        <option value="">{tr('اختر')}</option>
        {units.map((u) => (
          <option key={u.id} value={u.id}>
            {u.label}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('المشكلة')}
        value={title}
        maxLength={160}
        onChange={(e) => setTitle(e.target.value)}
      />
      <Field
        label={tr('تفاصيل (اختياري)')}
        value={details}
        maxLength={1000}
        onChange={(e) => setDetails(e.target.value)}
      />
      <Field
        label={tr('تاريخ البلاغ')}
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
    </Dialog>
  );
}

export function CloseRequestDialog({
  request,
  options,
  expenseAccounts,
  onClose,
  onSaved,
}: {
  request: UnitRequest;
  options: Options;
  expenseAccounts: { id: string; code: string; nameAr: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  // The server checks again: these only hide what would be refused.
  const mayPay = request.managed
    ? can(access, 'realestate.payouts')
    : canCompany(access, 'accounting.journal.post') &&
      canCompany(access, 'accounting.journal.create');
  const accounts = options.branches.find((b) => b.id === request.branchId)?.accounts ?? [];
  const [requestId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today());
  const [cost, setCost] = useState('');
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const [expenseId, setExpense] = useState('');
  const [taxId, setTax] = useState('');
  const [recharge, setRecharge] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const paid = latin(cost);
  const asked = latin(recharge);
  const spends = Number(paid) > 0;
  const valid =
    !!date &&
    money(paid) &&
    money(asked) &&
    (!spends || (!!accountId && (request.managed || !!expenseId)));
  return (
    <Dialog
      title={tr('إنجاز: {title}', { title: request.title })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${RE}/requests/${request.id}/done`, {
                method: 'POST',
                body: {
                  requestId,
                  date,
                  ...(spends
                    ? {
                        cost: paid,
                        accountId,
                        ...(request.managed
                          ? {}
                          : {
                              expenseAccountId: expenseId,
                              ...(taxId ? { taxCodeId: taxId } : {}),
                            }),
                      }
                    : {}),
                  ...(Number(asked) > 0 ? { recharge: asked } : {}),
                },
              }),
            )
          }
          label={tr('إنجاز')}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('تاريخ الإنجاز')}
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      {mayPay ? (
        <>
          <Field
            label={tr('تكلفة الإصلاح شاملة الضريبة (اختياري)')}
            inputMode="decimal"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
          />
          {spends ? (
            <>
              <p>
                {request.managed ? tr('تُخصم من رصيد مالك العقار.') : tr('تُسجل مصروفًا على الشركة.')}
              </p>
              <SelectField
                label={tr('دُفعت من')}
                value={accountId}
                onChange={(e) => setAccount(e.target.value)}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.nameAr}
                  </option>
                ))}
              </SelectField>
              {request.managed ? null : (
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
              )}
            </>
          ) : null}
        </>
      ) : null}
      {request.chargeable ? (
        <Field
          label={tr('يُحمَّل على المستأجر {name} (اختياري)', { name: request.tenant ?? '' })}
          inputMode="decimal"
          value={recharge}
          onChange={(e) => setRecharge(e.target.value)}
        />
      ) : null}
    </Dialog>
  );
}
