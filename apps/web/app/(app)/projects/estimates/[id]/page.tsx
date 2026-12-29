'use client';

import { mul, roundToCurrency } from '@trova/money';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { EstimatePaper } from '../../../../../components/print/estimate-paper';
import { ESTIMATES, type EstimateDetail } from '../../../../../components/projects/estimate-data';
import { EstimateDialog } from '../../../../../components/projects/estimate-dialog';
import { estimateState } from '../../../../../components/projects/estimate-state';
import {
  ConfirmDialog,
  latin,
  Messages,
  qtyText,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import { Dialog, Field, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

/** One estimate: its items, what the client sees on paper, and turning it into a contract. */
export default function EstimatePage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const { money, currency } = useMoney();
  const router = useRouter();
  const data = useLoad(() => api<EstimateDetail>(`${ESTIMATES}/${id}`), id);
  const { busy, error, run } = useAction();
  const [dialog, setDialog] = useState<'edit' | 'convert' | 'delete' | null>(null);
  const e = data.data;
  if (!e) return data.error ? <Messages error={data.error} /> : <Loading />;
  const manage = can(access, 'projects.projects.manage');
  const open = e.status === 'open';
  const state = estimateState(e.status);
  const value = (qty: string, price: string) => roundToCurrency(mul(qty, price), currency);

  const setStatus = async (status: 'open' | 'rejected') => {
    if (
      await run(async () => {
        await api(`${ESTIMATES}/${id}/status`, { method: 'POST', body: { status } });
      })
    ) {
      data.reload();
    }
  };

  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('مقايسة {n}', { n: e.number })}: {e.title}
        </h1>
        <span className={`t-badge ${state.tone}`}>{state.text}</span>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
          {manage && open ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setDialog('edit')}
              >
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setDialog('convert')}
              >
                {tr('تحويل إلى مشروع وعقد')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() => void setStatus('rejected')}
              >
                {tr('رفضها العميل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={() => setDialog('delete')}
              >
                {tr('حذف')}
              </button>
            </>
          ) : null}
          {manage && e.status === 'rejected' ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() => void setStatus('open')}
            >
              {tr('إعادة فتحها')}
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={error ?? data.error} />
      {e.projectId ? (
        <p>
          <Link href={`/projects/${e.projectId}?tab=billing`}>{tr('فتح المشروع وعقده')}</Link>
        </p>
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b t-stack">
          <p>
            {e.customerName} · <span className="t-num">{formatDate(e.date)}</span>
            {e.validUntil ? (
              <>
                {' · '}
                {tr('سارية حتى')} <span className="t-num">{formatDate(e.validUntil)}</span>
              </>
            ) : null}
          </p>
          <ul className="t-rows">
            {e.lines.map((l, i) => (
              <li key={i}>
                <span className="t-grow">
                  {l.description}{' '}
                  <span className="t-muted t-num">
                    {qtyText(l.qty)} {l.unit} × {money(l.unitPrice)}
                  </span>
                </span>
                <span className="t-num">{money(value(l.qty, l.unitPrice))}</span>
              </li>
            ))}
          </ul>
          <p>
            {tr('قيمة العرض')} <b className="t-num">{money(e.price)}</b>
            {' · '}
            {tr('التكلفة التقديرية')} <b className="t-num">{money(e.cost)}</b>
          </p>
          {e.notes ? <p className="t-muted">{e.notes}</p> : null}
        </div>
      </section>

      <EstimatePaper estimate={e} />

      {dialog === 'edit' ? (
        <EstimateDialog
          estimate={e}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            data.reload();
          }}
        />
      ) : null}
      {dialog === 'convert' ? (
        <ConvertDialog
          estimate={e}
          onClose={() => setDialog(null)}
          onDone={(projectId) => router.push(`/projects/${projectId}?tab=billing`)}
        />
      ) : null}
      {dialog === 'delete' ? (
        <ConfirmDialog
          title={tr('حذف المقايسة')}
          confirm={tr('نعم، احذفها')}
          danger
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            if (
              await run(async () => {
                await api(`${ESTIMATES}/${id}`, { method: 'DELETE' });
              })
            ) {
              router.push('/projects/estimates');
            }
          }}
        >
          {tr('تُحذف المقايسة وبنودها نهائيًا.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function ConvertDialog({
  estimate,
  onClose,
  onDone,
}: {
  estimate: EstimateDetail;
  onClose: () => void;
  onDone: (projectId: string) => void;
}) {
  const [name, setName] = useState(estimate.title);
  const [start, setStart] = useState('');
  const [retention, setRetention] = useState('');
  const { busy, error, run } = useAction();
  const retentionOk =
    !retention || (/^\d{1,3}(\.\d{1,2})?$/.test(retention) && Number(retention) <= 100);
  return (
    <Dialog
      title={tr('تحويل إلى مشروع وعقد')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !name.trim() || !retentionOk}
            onClick={() =>
              void run(async () => {
                const r = await api<{ projectId: string }>(`${ESTIMATES}/${estimate.id}/convert`, {
                  method: 'POST',
                  body: {
                    name: name.trim(),
                    startDate: start || null,
                    retentionPercent: retention || null,
                  },
                });
                onDone(r.projectId);
              })
            }
          >
            {tr('إنشاء المشروع')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <p>
        {tr(
          'يصبح المشروع للعميل نفسه، وعقده بنود المقايسة بأسعار البيع، وموازنته التكلفة التقديرية.',
        )}
      </p>
      <Field
        label={tr('اسم المشروع')}
        maxLength={200}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('تاريخ البداية')}
        type="date"
        value={start}
        onChange={(e) => setStart(e.target.value)}
      />
      <Field
        label={tr('نسبة المحتجز %')}
        inputMode="decimal"
        dir="ltr"
        value={retention}
        error={retentionOk ? null : tr('نسبة غير صحيحة')}
        onChange={(e) => setRetention(latin(e.target.value))}
      />
    </Dialog>
  );
}
