'use client';

import Link from 'next/link';
import { use, useRef, useState } from 'react';
import {
  SCHOOL,
  type Enrollment,
  type Installment,
  type Options,
} from '../../../../../components/school/data';
import { CollectDialog, useSave } from '../../../../../components/school/dialogs';
import { DialogButtons, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert, Dialog, Field } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { today } from '../../../../../lib/ledger';
import { SCHOOL_ERRORS } from '../../../../../lib/messages/school';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

function WithdrawDialog({
  id,
  onClose,
  onSaved,
}: {
  id: string;
  onClose: () => void;
  onSaved: (ahead: number) => void;
}) {
  const [date, setDate] = useState(today());
  // Set by the request, read once it has succeeded.
  const ahead = useRef(0);
  const { busy, error, save } = useSave(() => onSaved(ahead.current));
  return (
    <Dialog
      title={tr('تسجيل انسحاب')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تسجيل انسحاب')}
          disabled={busy || !date}
          onSave={() =>
            void save(async () => {
              const r = await api<{ ahead: number }>(`${SCHOOL}/enrollments/${id}/withdraw`, {
                method: 'POST',
                body: { date },
              });
              ahead.current = r.ahead;
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{tr('ستُلغى الأقساط التي لم يحن موعدها وليست لها فاتورة.')}</p>
      <Field
        label={tr('تاريخ الانسحاب')}
        type="date"
        max={today()}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
    </Dialog>
  );
}

export default function EnrollmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { access } = useSession();
  const writable = access.subscription.writable;
  const collect = writable && can(access, 'school.collect');
  const [row, setRow] = useState<Installment | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [ahead, setAhead] = useState(0);
  const data = useLoad(
    async () => ({
      e: await api<Enrollment>(`${SCHOOL}/enrollments/${id}`),
      options: collect ? await api<Options>(`${SCHOOL}/options`) : null,
    }),
    id,
    SCHOOL_ERRORS,
  );
  const saved = () => {
    setRow(null);
    setLeaving(false);
    data.reload();
  };
  const { error, save } = useSave(() => data.reload());
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { e, options } = data.data;
  const issue = (r: Installment) =>
    void save(() => api(`${SCHOOL}/installments/${r.id}/invoice`, { method: 'POST' }));

  return (
    <>
      <div className="t-ph">
        <h1>
          {e.student}: {e.group}
        </h1>
        <div className="t-row t-push">
          <Link href={`/school/groups/${e.groupId}`} className="t-btn t-btn-ghost">
            {e.group}
          </Link>
          {writable && e.status === 'active' && can(access, 'school.enroll') ? (
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setLeaving(true)}>
              {tr('تسجيل انسحاب')}
            </button>
          ) : null}
        </div>
      </div>
      <p>
        {e.number} · <Link href={`/school/guardians/${e.customerId}`}>{e.payer}</Link>{' '}
        {e.phone ? (
          <a href={`tel:${e.phone}`} dir="ltr">
            {e.phone}
          </a>
        ) : null}{' '}
        · {tr('الرسوم')} {formatAmount(e.total)}
        {Number(e.discount) > 0 ? ` · ${tr('الخصم')} ${formatAmount(e.discount)}` : ''}
        {e.withdrawnOn ? ` · ${tr('انسحب يوم {date}', { date: formatDate(e.withdrawnOn) })}` : ''}
      </p>
      {error ? <Alert tone="bad" title={error} /> : null}
      {ahead ? (
        <Alert
          tone="warn"
          title={tr(
            '{n} قسط مفوتر أو مدفوع لمدة لاحقة. أصدر إشعارًا دائنًا من المبيعات إذا لم يكن مستحقًا.',
            {
              n: ahead,
            },
          )}
        />
      ) : null}
      <section className="t-panel t-panel-b">
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('القسط')}</th>
                <th>{tr('الاستحقاق')}</th>
                <th>{tr('المبلغ')}</th>
                <th>{tr('المحصل')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {e.installments.map((r) => (
                <tr key={r.id}>
                  <td data-label={tr('القسط')} className="c-title t-num">
                    {r.seq}
                  </td>
                  <td data-label={tr('الاستحقاق')} className="t-num">
                    {formatDate(r.dueDate)}
                  </td>
                  <td data-label={tr('المبلغ')} className="t-num">
                    {formatAmount(r.amount)}
                  </td>
                  <td data-label={tr('المحصل')} className="t-num">
                    {formatAmount(r.paid)}
                  </td>
                  <td>
                    {r.cancelled ? (
                      <span className="t-badge">{tr('ملغي')}</span>
                    ) : (
                      <>
                        {!r.invoiceId && collect && Number(r.open) > 0 ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => issue(r)}
                          >
                            {tr('أصدر الفاتورة')}
                          </button>
                        ) : null}
                        {r.invoiceId && can(access, 'sales.invoices.view') ? (
                          <Link
                            className="t-btn t-btn-ghost t-btn-sm"
                            href={`/sales/invoices/${r.invoiceId}`}
                          >
                            {tr('الفاتورة')}
                          </Link>
                        ) : null}
                        {collect && Number(r.open) > 0 ? (
                          <button
                            type="button"
                            className="t-btn t-btn-secondary t-btn-sm"
                            onClick={() => setRow(r)}
                          >
                            {tr('تحصيل')}
                          </button>
                        ) : null}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {row && options ? (
        <CollectDialog
          title={tr('تحصيل من {name}', { name: e.payer })}
          installmentId={row.id}
          branchId={e.branchId}
          options={options}
          open={row.open}
          onClose={() => setRow(null)}
          onSaved={saved}
        />
      ) : null}
      {leaving ? (
        <WithdrawDialog
          id={e.id}
          onClose={() => setLeaving(false)}
          onSaved={(n) => {
            setAhead(n);
            saved();
          }}
        />
      ) : null}
    </>
  );
}
