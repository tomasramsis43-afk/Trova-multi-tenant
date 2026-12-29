'use client';

import Link from 'next/link';
import { add } from '@trova/money';
import { useState } from 'react';
import {
  SCHOOL,
  words,
  type DueRow,
  type FeeReportRow,
  type Options,
} from '../../../../components/school/data';
import { CollectDialog } from '../../../../components/school/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../lib/messages/school';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const WINDOWS = [0, 30, 90];

export default function FeesDuePage() {
  const { access } = useSession();
  const w = words(access.company.sector);
  const collect = access.subscription.writable && can(access, 'school.collect');
  const [days, setDays] = useState(30);
  const [open, setOpen] = useState<DueRow | null>(null);
  const list = useLoad(
    async () => ({
      rows: await api<DueRow[]>(`${SCHOOL}/due?days=${days}`),
      report: await api<FeeReportRow[]>(`${SCHOOL}/report`),
      options: collect ? await api<Options>(`${SCHOOL}/options`) : null,
    }),
    String(days),
    SCHOOL_ERRORS,
  );
  const late = list.data?.rows.filter((r) => r.overdue) ?? [];

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الأقساط المستحقة')}</h1>
        <div className="t-row t-push">
          <Link href="/school" className="t-btn t-btn-ghost">
            {tr(w.groups)}
          </Link>
        </div>
      </div>
      <div className="t-row" role="group" aria-label={tr('المدة')}>
        {WINDOWS.map((d) => (
          <button
            type="button"
            key={d}
            className={`t-btn t-btn-sm ${days === d ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-pressed={days === d}
            onClick={() => setDays(d)}
          >
            {d === 0 ? tr('المستحق الآن') : tr('خلال {n} يوم', { n: d })}
          </button>
        ))}
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <>
          {list.data.rows.length === 0 ? (
            <Empty title={tr('لا توجد أقساط مستحقة')} icon="check" />
          ) : (
            <section className="t-panel t-panel-b">
              {late.length ? (
                <p>
                  {tr('متأخر: {n} قسط بمبلغ {amount}', {
                    n: late.length,
                    amount: formatAmount(add('0', ...late.map((r) => r.open))),
                  })}
                </p>
              ) : null}
              <div className="t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      <th>{tr(w.student)}</th>
                      <th>{tr(w.group)}</th>
                      <th>{tr('الاستحقاق')}</th>
                      <th>{tr('المتبقي')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {list.data.rows.map((r) => (
                      <tr key={r.id}>
                        <td data-label={tr(w.student)} className="c-title">
                          <Link href={`/school/enrollments/${r.enrollmentId}`}>{r.student}</Link>{' '}
                          {r.phone ? (
                            <a href={`tel:${r.phone}`} dir="ltr">
                              {r.phone}
                            </a>
                          ) : null}
                        </td>
                        <td data-label={tr(w.group)}>{r.group}</td>
                        <td data-label={tr('الاستحقاق')}>
                          <span className="t-num">{formatDate(r.dueDate)}</span>{' '}
                          {r.overdue ? <span className="t-badge is-bad">{tr('متأخر')}</span> : null}
                        </td>
                        <td data-label={tr('المتبقي')} className="t-num">
                          {formatAmount(r.open)}
                        </td>
                        <td>
                          {collect ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary t-btn-sm"
                              onClick={() => setOpen(r)}
                            >
                              {tr('تحصيل')}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {list.data.report.some((r) => Number(r.agreed) > 0) ? (
            <section className="t-panel">
              <div className="t-panel-h">
                <h2>{tr('الرسوم والتحصيل')}</h2>
              </div>
              <div className="t-panel-b t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      <th>{tr(w.group)}</th>
                      <th>{tr('المطلوب')}</th>
                      <th>{tr('المحصل')}</th>
                      <th>{tr('المتبقي')}</th>
                      <th>{tr('المتأخر')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.data.report
                      .filter((r) => Number(r.agreed) > 0)
                      .map((r) => (
                        <tr key={r.id}>
                          <td data-label={tr(w.group)} className="c-title">
                            {r.name}
                          </td>
                          <td data-label={tr('المطلوب')} className="t-num">
                            {formatAmount(r.agreed)}
                          </td>
                          <td data-label={tr('المحصل')} className="t-num">
                            {formatAmount(r.collected)}
                          </td>
                          <td data-label={tr('المتبقي')} className="t-num">
                            {formatAmount(r.open)}
                          </td>
                          <td data-label={tr('المتأخر')} className="t-num">
                            {formatAmount(r.overdue)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </>
      )}
      {open && list.data?.options ? (
        <CollectDialog
          title={tr('تحصيل من {name}', { name: open.payer })}
          installmentId={open.id}
          branchId={open.branchId}
          options={list.data.options}
          open={open.open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
