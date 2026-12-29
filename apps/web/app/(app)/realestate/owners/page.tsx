'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  LINE_KINDS,
  RE,
  type Options,
  type Owner,
  type Statement,
} from '../../../../components/real-estate/data';
import { OwnerDialog, type OwnerAction } from '../../../../components/real-estate/owner-dialog';
import { useSave } from '../../../../components/real-estate/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../lib/messages/real-estate';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function OwnersPage() {
  const { access } = useSession();
  const pay = access.subscription.writable && can(access, 'realestate.payouts');
  const [chosenOwner, setOwner] = useState('');
  const [chosenBranch, setBranch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [action, setAction] = useState<OwnerAction | null>(null);
  const base = useLoad(
    async () => ({
      owners: await api<Owner[]>(`${RE}/owners`),
      options: await api<Options>(`${RE}/options`),
    }),
    'owners',
    REAL_ESTATE_ERRORS,
  );
  const ownerId = chosenOwner || base.data?.owners[0]?.id || '';
  const branchId = chosenBranch || base.data?.options.branches[0]?.id || '';
  const query = new URLSearchParams({
    branchId,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }).toString();
  const statement = useLoad(
    async () =>
      ownerId && branchId
        ? {
            query: `${ownerId}?${query}`,
            statement: await api<Statement>(`${RE}/owners/${ownerId}/statement?${query}`),
          }
        : null,
    `${ownerId}?${query}`,
    REAL_ESTATE_ERRORS,
  );
  const undo = useSave(statement.reload);
  // A slow or failed answer must not leave one owner's figures under another's name.
  const s = statement.data?.query === `${ownerId}?${query}` ? statement.data.statement : null;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('أرصدة الملاك')}</h1>
        <div className="t-row t-push">
          <Link href="/realestate" className="t-btn t-btn-ghost">
            {tr('العقارات')}
          </Link>
          {s ? (
            <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
              {tr('طباعة')}
            </button>
          ) : null}
        </div>
      </div>
      {!base.data ? (
        <Pending error={base.error} retry={base.reload} />
      ) : base.data.owners.length === 0 ? (
        <Empty title={tr('لا يوجد ملاك بعد')} icon="info" />
      ) : (
        <>
          <div className="t-row">
            <SelectField
              label={tr('المالك')}
              value={ownerId}
              onChange={(e) => setOwner(e.target.value)}
            >
              {base.data.owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </SelectField>
            {base.data.options.branches.length > 1 ? (
              <SelectField
                label={tr('الفرع')}
                value={branchId}
                onChange={(e) => setBranch(e.target.value)}
              >
                {base.data.options.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameAr}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <Field
              label={tr('من')}
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label={tr('إلى')}
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          {undo.error ? <Alert tone="bad" title={undo.error} /> : null}
          {!s ? (
            <Pending error={statement.error} retry={statement.reload} />
          ) : (
            <section className="t-panel t-panel-b">
              <p>
                {tr('المتاح للمالك: {amount}', { amount: formatAmount(s.available) })}
                {Number(s.feeDue) !== 0
                  ? ` · ${tr('أتعاب لم تُخصم: {amount}', { amount: formatAmount(s.feeDue) })}`
                  : ''}
              </p>
              {pay ? (
                <div className="t-row">
                  <button
                    type="button"
                    className="t-btn t-btn-secondary"
                    disabled={Number(s.available) <= 0}
                    onClick={() => setAction('payout')}
                  >
                    {tr('سداد مستحقات المالك')}
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost"
                    onClick={() => setAction('expense')}
                  >
                    {tr('مصروف على المالك')}
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost"
                    disabled={Number(s.feeDue) <= 0}
                    onClick={() => setAction('fee')}
                  >
                    {tr('خصم أتعاب الإدارة')}
                  </button>
                </div>
              ) : null}
              <p>{tr('رصيد أول المدة: {amount}', { amount: formatAmount(s.opening) })}</p>
              {s.lines.length === 0 ? (
                <Empty title={tr('لا توجد حركة في هذه المدة')} icon="check" />
              ) : (
                <div className="t-tablewrap">
                  <table className="t-table t-cardlist">
                    <thead>
                      <tr>
                        <th>{tr('التاريخ')}</th>
                        <th>{tr('البيان')}</th>
                        <th>{tr('المبلغ')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {s.lines.map((l, i) => (
                        <tr key={i}>
                          <td data-label={tr('التاريخ')} className="t-num">
                            {formatDate(l.date)}
                          </td>
                          <td data-label={tr('البيان')} className="c-title">
                            {tr(LINE_KINDS[l.kind])} {l.text}{' '}
                            {l.reversed ? (
                              <span className="t-badge is-bad">{tr('إلغاء')}</span>
                            ) : null}
                          </td>
                          <td data-label={tr('المبلغ')} className="t-num">
                            {formatAmount(l.amount)}
                          </td>
                          <td>
                            {pay && l.moveId ? (
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                disabled={undo.busy}
                                onClick={() =>
                                  window.confirm(tr('هل تريد إلغاء هذه العملية؟')) &&
                                  void undo.save(() =>
                                    api(`${RE}/owner-moves/${l.moveId}/reverse`, {
                                      method: 'POST',
                                    }),
                                  )
                                }
                              >
                                {tr('إلغاء العملية')}
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p>{tr('رصيد آخر المدة: {amount}', { amount: formatAmount(s.closing) })}</p>
            </section>
          )}
        </>
      )}
      {action && s && base.data ? (
        <OwnerDialog
          action={action}
          ownerId={ownerId}
          branchId={branchId}
          options={base.data.options}
          available={s.available}
          feeDue={s.feeDue}
          onClose={() => setAction(null)}
          onSaved={() => {
            setAction(null);
            statement.reload();
          }}
        />
      ) : null}
    </>
  );
}
