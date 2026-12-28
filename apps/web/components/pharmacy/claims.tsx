'use client';

import { add } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { toCsv } from '../../lib/export';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { PHARMACY_ERRORS } from '../../lib/messages/pharmacy';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { grid, Pending, StatusBadge, useLoad } from '../purchases/common';
import { Empty, Field, SelectField } from '../ui';
import { PHARM, type Claim, type Insurer } from './data';

const STATUS: Record<Claim['status'], { text: string; tone: string }> = {
  open: { text: 'لم تسدد', tone: 'is-warn' },
  paid: { text: 'مسددة', tone: 'is-ok' },
  cancelled: { text: 'ملغاة', tone: 'is-bad' },
};

/** What was dispensed on insurance in a period, and what each insurer still owes. */
export function Claims({ insurers, version }: { insurers: Insurer[]; version: number }) {
  const { access } = useSession();
  const invoices = canCompany(access, 'sales.invoices.view');
  const [from, setFrom] = useState(`${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today());
  const [insurerId, setInsurerId] = useState('');
  const query = new URLSearchParams({ from, to, ...(insurerId ? { insurerId } : {}) }).toString();
  const claims = useLoad(
    async () => ({ query, rows: await api<Claim[]>(`${PHARM}/claims?${query}`) }),
    `${query} ${version}`,
    PHARMACY_ERRORS,
  );
  const rows = claims.data?.query === query ? claims.data.rows : null;
  const counted = rows?.filter((r) => r.status !== 'cancelled') ?? [];

  function download() {
    const csv = toCsv(
      [
        tr('التاريخ'),
        tr('الشركة'),
        tr('المريض'),
        tr('رقم العضوية'),
        tr('رقم الموافقة'),
        tr('الفاتورة'),
        tr('المبلغ'),
        tr('تحمل المريض'),
        tr('المتبقي'),
        tr('الحالة'),
      ],
      rows!.map((r) => [
        r.date,
        r.insurer,
        r.patient,
        r.memberNo,
        r.approvalNo,
        r.invoice,
        r.amount,
        r.patientShare,
        r.owed,
        tr(STATUS[r.status].text),
      ]),
    );
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `claims-${from}-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="t-panel" aria-labelledby="h-claims">
      <div className="t-panel-h">
        <h2 id="h-claims">{tr('المطالبات')}</h2>
        {rows?.length ? (
          <button type="button" className="t-btn t-btn-ghost t-push" onClick={download}>
            {tr('تنزيل CSV')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b" style={grid}>
        <Field
          label={tr('من')}
          type="date"
          value={from}
          onChange={(e) => e.target.value && setFrom(e.target.value)}
        />
        <Field
          label={tr('إلى')}
          type="date"
          value={to}
          onChange={(e) => e.target.value && setTo(e.target.value)}
        />
        <SelectField
          label={tr('شركة التأمين')}
          value={insurerId}
          onChange={(e) => setInsurerId(e.target.value)}
        >
          <option value="">{tr('كل الشركات')}</option>
          {insurers.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </SelectField>
      </div>
      {!rows ? (
        <Pending error={claims.error} retry={claims.reload} />
      ) : rows.length ? (
        <>
          <p>
            {tr('الإجمالي {total}، والمتبقي على التأمين {owed}', {
              total: formatAmount(add('0', ...counted.map((r) => r.amount))),
              owed: formatAmount(add('0', ...counted.map((r) => r.owed))),
            })}
          </p>
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('المريض')}</th>
                  <th>{tr('شركة التأمين')}</th>
                  <th>{tr('الفاتورة')}</th>
                  <th>{tr('المبلغ')}</th>
                  <th>{tr('تحمل المريض')}</th>
                  <th>{tr('المتبقي')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('التاريخ')}>{formatDate(r.date)}</td>
                    <td data-label={tr('المريض')} className="c-title">
                      {r.patient}
                      {r.memberNo ? <bdi className="t-muted"> {r.memberNo}</bdi> : null}
                    </td>
                    <td data-label={tr('شركة التأمين')}>{r.insurer}</td>
                    <td data-label={tr('الفاتورة')}>
                      {invoices ? (
                        <Link href={`/sales/invoices/${r.invoiceId}`}>{r.invoice}</Link>
                      ) : (
                        r.invoice
                      )}
                    </td>
                    <td data-label={tr('المبلغ')} className="t-num">
                      {formatAmount(r.amount)}
                    </td>
                    <td data-label={tr('تحمل المريض')} className="t-num">
                      {formatAmount(r.patientShare)}
                    </td>
                    <td data-label={tr('المتبقي')} className="t-num">
                      {formatAmount(r.owed)}
                    </td>
                    <td data-label={tr('الحالة')}>
                      <StatusBadge status={r.status} of={STATUS} />
                      {r.refundDue ? (
                        <div className="t-muted">{tr('اعكس سند قبض تحمل المريض')}</div>
                      ) : null}
                      {Number(r.patientDue) > 0 ? (
                        <div className="t-muted">
                          {tr('على المريض {amount}', { amount: formatAmount(r.patientDue) })}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <Empty title={tr('لا توجد مطالبات في هذه الفترة')} icon="info" />
      )}
    </section>
  );
}
